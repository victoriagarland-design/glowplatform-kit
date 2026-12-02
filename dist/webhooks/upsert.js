import { q } from "../compat/sql.js";
import { encodeValue } from "../compat/values.js";
export class UpsertError extends Error {
    retryable;
    code;
    constraint;
    noShop;
    constructor(message, opts = {}) {
        super(`upsert: ${message}`);
        this.name = "UpsertError";
        this.retryable = opts.retryable ?? false;
        this.noShop = opts.noShop ?? false;
        this.code = opts.code;
        this.constraint = opts.constraint;
    }
}
export const FINAL_SQLSTATES = new Set(["23505", "23514", "23502", "23P01", "42P10", "42601"]);
export function isFinalSqlState(code) {
    return typeof code === "string" && (FINAL_SQLSTATES.has(code) || /^22[0-9A-Z]{3}$/.test(code));
}
function encode(model, c, raw) {
    try {
        return encodeValue(c, raw);
    }
    catch {
        throw new UpsertError(`${model.name}.${c.key}: the value is not a valid ${c.gadgetType}; a retry would encode the same payload, so it is not retried`);
    }
}
export const SQLSTATE_NAMES = {
    "23502": "not_null_violation",
    "23503": "foreign_key_violation",
    "23505": "unique_violation",
    "23514": "check_violation",
    "23P01": "exclusion_violation",
    "42P10": "invalid_column_reference",
    "42601": "syntax_error",
    "22001": "string_data_right_truncation",
    "22003": "numeric_value_out_of_range",
    "22007": "invalid_datetime_format",
    "22008": "datetime_field_overflow",
    "22P02": "invalid_text_representation",
    "22P05": "untranslatable_character",
    "22021": "character_not_in_repertoire",
    "22023": "invalid_parameter_value",
    "22009": "invalid_time_zone_displacement_value",
    "22015": "interval_field_overflow",
    "22004": "null_value_not_allowed",
};
const FUNCTION_CONTEXT = /^(?:PL\/\w+ function |SQL function "|SQL statement ")/;
export function raisedByTrigger(_table, error) {
    if (typeof error.where !== "string" || !error.where)
        return false;
    return error.where.split("\n").some((line) => FUNCTION_CONTEXT.test(line));
}
function describe(error, withTable) {
    const name = SQLSTATE_NAMES[error.code] ?? (error.code.startsWith("22") ? "data_exception" : error.code.startsWith("23") ? "integrity_constraint_violation" : "syntax_error_or_access_rule_violation");
    const constraint = typeof error.constraint === "string" && error.constraint ? error.constraint : undefined;
    const column = typeof error.column === "string" && error.column ? error.column : undefined;
    const table = withTable && typeof error.table === "string" && error.table ? error.table : undefined;
    const on = [constraint && `constraint ${constraint}`, column && `column ${column}`, table && `table ${table}`].filter(Boolean).join(", ");
    return { text: `SQLSTATE ${error.code} (${name})${on ? ` on ${on}` : ""}`, constraint };
}
function triggerRefused(model, error) {
    const { text, constraint } = describe(error, true);
    return new UpsertError(`${model.name}: a trigger the write fired refused it, ${text}; a trigger reads other rows, so it is retried`, {
        retryable: true,
        code: error.code,
        constraint,
    });
}
function refusedBy(model, onKey, error) {
    const { text, constraint } = describe(error, false);
    const why = error.code === "42P10"
        ? `; on: ${JSON.stringify(onKey)} needs a unique index on that column alone, with no WHERE (a composite or partial one cannot be the ON CONFLICT target)`
        : error.code === "23505"
            ? `; a unique index other than the on: ${JSON.stringify(onKey)} target matched another row`
            : "";
    return new UpsertError(`${model.name}: the database refused the write, ${text}${why}; a retry would run the same statement, so it is not retried`, {
        code: error.code,
        constraint,
    });
}
export const NO_SHOP_YET = "this webhook's Shop has no shopifyShop row yet";
const AUTO = new Set(["createdAt", "updatedAt"]);
function columnOf(model, name) {
    const ref = model.fields.get(name);
    if (!ref || (ref.kind !== "column" && ref.kind !== "belongsTo"))
        throw new UpsertError(`${model.name} has no field ${JSON.stringify(name)}`);
    return ref.column;
}
export function monotonicWhere(version, owner) {
    return `(t.${version} is null or t.${version} <= excluded.${version})${owner ? ` and t.${owner} is not distinct from excluded.${owner}` : ""}`;
}
export function createUpsert(deps, shopId) {
    return async (modelName, record, options = {}) => {
        const model = deps.schema.model(modelName);
        if (!model)
            throw new UpsertError(`unknown model ${JSON.stringify(modelName)}`);
        if (!record || typeof record !== "object" || Array.isArray(record))
            throw new UpsertError("the record must be an object");
        if (deps.signal?.aborted)
            throw new UpsertError("this attempt passed its timeoutMs; its writes are refused (the retry will make them)", { retryable: true });
        const versionName = options.version ?? "shopifyUpdatedAt";
        if (AUTO.has(versionName)) {
            throw new UpsertError(`${versionName} cannot be the version: the Kit sets it to the time of each write, so it cannot order Shopify's versions (use shopifyUpdatedAt or another field the payload carries)`);
        }
        const versionCol = columnOf(model, versionName);
        const onCol = columnOf(model, options.on ?? "id");
        const values = new Map();
        const cols = new Map();
        for (const [name, raw] of Object.entries(record)) {
            if (raw === undefined)
                continue;
            const c = columnOf(model, name);
            if (AUTO.has(c.key))
                continue;
            values.set(c.key, encode(model, c, raw));
            cols.set(c.key, c);
        }
        if (values.get(versionCol.key) === null || values.get(versionCol.key) === undefined) {
            throw new UpsertError(`${model.name}.${versionCol.key} (the version) must be set: without it the write cannot be ordered`);
        }
        if (values.get(onCol.key) === null || values.get(onCol.key) === undefined)
            throw new UpsertError(`${model.name}.${onCol.key} must be set`);
        if (onCol.key === "id" && !model.externalId)
            throw new UpsertError(`${model.name} ids are generated, so it cannot be upserted on id`);
        const scope = model.scope;
        let ownerCol;
        if (scope.scope === "shop") {
            if (shopId === null)
                throw new UpsertError(`${model.name} belongs to a Shop, and ${NO_SHOP_YET}`, { retryable: true, noShop: true });
            const shopCol = model.columns.get(scope.column);
            if (!shopCol)
                throw new UpsertError(`${model.name}: scope column ${scope.column} is not in the manifest`);
            const given = values.get(shopCol.key);
            if (given !== undefined && given !== null && String(given) !== shopId) {
                throw new UpsertError(`${model.name}: the record names Shop ${String(given)}, not this webhook's Shop`);
            }
            values.set(shopCol.key, shopId);
            cols.set(shopCol.key, shopCol);
            ownerCol = shopCol;
        }
        else if (scope.scope === "root") {
            if (shopId === null)
                throw new UpsertError(`${model.name}: ${NO_SHOP_YET}`, { retryable: true, noShop: true });
            if (String(values.get("id")) !== shopId)
                throw new UpsertError(`${model.name}: only this webhook's own Shop can be written`);
            ownerCol = model.columns.get("id");
        }
        else if (scope.scope === "via") {
            throw new UpsertError(`${model.name} belongs to a Shop through ${scope.path.map((s) => s.model).join(" > ")}, which upsert cannot check; write it through api as INTERNAL instead`);
        }
        const now = new Date(deps.now()).toISOString();
        const updateKeys = [...values.keys()].filter((k) => k !== onCol.key && k !== "id");
        const insert = new Map(values);
        if (model.columns.has("updatedAt")) {
            insert.set("updatedAt", now);
            updateKeys.push("updatedAt");
        }
        if (model.columns.has("createdAt"))
            insert.set("createdAt", now);
        for (const c of model.columns.values()) {
            if (insert.has(c.key) || c.default === undefined || c.default === "now")
                continue;
            insert.set(c.key, encode(model, c, c.default));
        }
        const params = [];
        const p = (v) => (params.push(v), `$${params.length}`);
        const table = q(model.table);
        const ver = q(versionCol.column);
        const owner = ownerCol ? q(ownerCol.column) : undefined;
        let sql;
        if (scope.scope === "root") {
            const set = updateKeys.map((k) => `${q(model.columns.get(k).column)} = ${p(insert.get(k))}`);
            sql =
                `update ${table} as t set ${set.length ? set.join(", ") : `${ver} = t.${ver}`} ` +
                    `where t.${q(onCol.column)} = ${p(values.get(onCol.key))} and t.${owner} = ${p(shopId)} and (t.${ver} is null or t.${ver} <= ${p(values.get(versionCol.key))}) ` +
                    `returning t."id"::text as id`;
        }
        else {
            const insertCols = [...insert.keys()].map((k) => model.columns.get(k));
            const placeholders = [...insert.values()].map(p);
            const set = updateKeys.map((k) => `${q(model.columns.get(k).column)} = excluded.${q(model.columns.get(k).column)}`);
            sql =
                `insert into ${table} as t (${insertCols.map((c) => q(c.column)).join(", ")}) values (${placeholders.join(", ")}) ` +
                    `on conflict (${q(onCol.column)}) do update set ${set.length ? set.join(", ") : `${ver} = t.${ver}`} ` +
                    `where ${monotonicWhere(ver, owner)} ` +
                    `returning t."id"::text as id`;
        }
        let written;
        try {
            written = await deps.runner.query(sql, params);
        }
        catch (error) {
            const code = error?.code;
            if (typeof code === "string" && isFinalSqlState(code)) {
                const refusal = error;
                throw raisedByTrigger(model.table, refusal) ? triggerRefused(model, refusal) : refusedBy(model, onCol.key, refusal);
            }
            throw error;
        }
        if (written.rows[0])
            return { written: true, id: written.rows[0].id };
        const existing = await deps.runner.query(`select "id"::text as id, ${owner ? `t.${owner} is not distinct from $2` : "true"} as ours from ${table} as t where t.${q(onCol.column)} = $1 order by ours desc limit 1`, owner ? [values.get(onCol.key), values.get(ownerCol.key)] : [values.get(onCol.key)]);
        const row = existing.rows[0];
        if (!row && scope.scope === "root") {
            throw new UpsertError(`${model.name}.${onCol.key} ${JSON.stringify(String(values.get(onCol.key)))} is not this Shop's row (no row has it); nothing was written`);
        }
        if (row && !row.ours) {
            throw new UpsertError(`${model.name}.${onCol.key} ${JSON.stringify(String(values.get(onCol.key)))} is not this Shop's row (another Shop's, or no Shop's); nothing was written`);
        }
        return { written: false, id: row?.id ?? String(values.get(onCol.key)) };
    };
}
export const noUpsert = async () => {
    throw new UpsertError("needs the App's compat options (a manifest), which this App does not declare");
};
