import { scopeCondition } from "../tenancy/index.js";
import { FIELD_ARGS_KEY } from "./client/wire.js";
import { errors, stringifyQuoting } from "./errors.js";
import { SHOP_SESSION_ROLE } from "./permissions.js";
import { TEXT_TYPES } from "./schema.js";
import { q, Sql } from "./sql.js";
import { decodeValue, encodeValue, parseId, selectExpr, stateString } from "./values.js";
export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 250;
export const MAX_SELECT_DEPTH = 5;
export const MAX_SELECT_NODES = 25_000;
export const MAX_FILTER_DEPTH = 32;
export const MAX_IN_LIST = 10_000;
export const MAX_SEARCH_WORDS = 64;
export const MAX_SQL_PARAMS = 30_000;
const OBJECT_TYPES = new Set(["richText", "file", "roleList"]);
export function planSelect(schema, model, select, root, depth = 0) {
    if (depth > MAX_SELECT_DEPTH)
        throw errors.badRequest(`select nests relations more than ${MAX_SELECT_DEPTH} deep; split the read`);
    if (select === undefined || select === null)
        return defaultPlan(model, root);
    if (typeof select !== "object" || Array.isArray(select))
        throw errors.selectNotObject(select);
    const plan = { model, scalars: [], relations: [], typename: root };
    for (const [out, value] of Object.entries(select)) {
        if (!value || out === FIELD_ARGS_KEY)
            continue;
        if (out === "__typename") {
            plan.typename = true;
            continue;
        }
        const ref = model.fields.get(out);
        if (!ref)
            throw errors.unknownSelectField(out, model.typename);
        if (ref.kind === "column") {
            if (typeof value === "object" && !OBJECT_TYPES.has(ref.column.gadgetType)) {
                throw errors.badRequest(`Field "${out}" must not have a selection since type "${scalarTypeName(ref.column)}" has no subfields.`);
            }
            plan.scalars.push({ out, column: ref.column, sub: value });
            continue;
        }
        const target = schema.model(ref.relation.model);
        if (!target)
            throw errors.unknownSelectField(out, model.typename);
        if (typeof value !== "object") {
            throw errors.badRequest(`Field "${out}" of type "${target.typename}" must have a selection of subfields. Did you mean "${out} { ... }"?`);
        }
        const v = value;
        if (ref.kind === "hasMany" || ref.kind === "hasManyThrough") {
            const edges = v.edges;
            const node = edges && typeof edges === "object" ? edges.node : undefined;
            plan.relations.push({
                out,
                ref,
                plan: planSelect(schema, target, node && typeof node === "object" ? node : { id: true }, false, depth + 1),
                connection: {
                    args: v[FIELD_ARGS_KEY] ?? {},
                    edges: edges ? { node: Boolean(node), cursor: Boolean(edges && typeof edges === "object" && edges.cursor) } : null,
                    pageInfo: v.pageInfo && typeof v.pageInfo === "object" ? v.pageInfo : null,
                },
            });
        }
        else {
            plan.relations.push({ out, ref, plan: planSelect(schema, target, v, false, depth + 1) });
        }
    }
    return plan;
}
function requireRead(ctx, model) {
    if (ctx.canRead && !ctx.canRead(model.name))
        throw errors.permissionDenied(SHOP_SESSION_ROLE, "read", model.name);
}
function checkSelectGrants(ctx, plan) {
    if (!ctx.canRead)
        return;
    for (const rel of plan.relations) {
        requireRead(ctx, rel.plan.model);
        checkSelectGrants(ctx, rel.plan);
    }
}
export function checkSelect(ctx, model, select) {
    checkSelectGrants(ctx, planSelect(ctx.schema, model, select, true));
}
export function checkSelectCost(plan, rows) {
    const cost = (p, n) => {
        let total = n;
        for (const rel of p.relations) {
            const per = rel.connection && rel.ref.kind !== "hasOne" ? (pageSize(rel.connection.args.first, "first") ?? DEFAULT_PAGE_SIZE) : 1;
            total += cost(rel.plan, n * per);
            if (total > MAX_SELECT_NODES)
                break;
        }
        return total;
    };
    const total = cost(plan, rows);
    if (total > MAX_SELECT_NODES) {
        throw errors.badRequest(`this select could return ${total > 1e9 ? "over a billion" : total} rows with its nested pages; the Kit allows ${MAX_SELECT_NODES} per read. Ask for smaller nested pages (first) or fewer levels.`);
    }
}
function checkParams(c) {
    if (c.sql.params.length > MAX_SQL_PARAMS)
        throw errors.badRequest(`this filter has ${c.sql.params.length} values; the Kit allows ${MAX_SQL_PARAMS} per read`);
}
function defaultPlan(model, root) {
    return { model, scalars: [...model.columns.values()].map((column) => ({ out: column.key, column, sub: true })), relations: [], typename: root };
}
function scalarTypeName(c) {
    switch (c.gadgetType) {
        case "number":
            return "Float";
        case "boolean":
            return "Boolean";
        case "id":
        case "belongsTo":
            return "GadgetID";
        case "dateTime":
            return "DateTime";
        case "json":
            return "JSON";
        case "recordState":
            return "RecordState";
        default:
            return "String";
    }
}
const COMPARISON = ["lessThan", "lessThanOrEqual", "greaterThan", "greaterThanOrEqual"];
const SQL_OP = {
    equals: "=",
    notEquals: "<>",
    lessThan: "<",
    lessThanOrEqual: "<=",
    greaterThan: ">",
    greaterThanOrEqual: ">=",
    before: "<",
    after: ">",
};
const ID_OPS = new Set(["equals", "notEquals", "in", "notIn", "isSet", ...COMPARISON]);
function opsFor(c) {
    const base = ["equals", "notEquals", "in", "notIn", "isSet"];
    switch (c.gadgetType) {
        case "boolean":
            return new Set(["equals", "notEquals", "isSet"]);
        case "recordState":
            return new Set(["inState", "isSet"]);
        case "json":
            return new Set([...base, "matches"]);
        case "dateTime":
            return new Set([...base, ...COMPARISON, "before", "after"]);
        case "string":
        case "email":
        case "url":
        case "color":
        case "enum":
        case "richText":
            return new Set([...base, ...COMPARISON, "startsWith"]);
        default:
            return new Set([...base, ...COMPARISON]);
    }
}
function filterTypeName(c) {
    switch (c.gadgetType) {
        case "id":
        case "belongsTo":
            return "IDFilter";
        case "number":
            return "FloatFilter";
        case "boolean":
            return "BooleanFilter";
        case "dateTime":
            return "DateTimeFilter";
        case "json":
            return "JSONFilter";
        case "recordState":
            return "StateFilter";
        case "enum":
            return "SingleEnumFilter";
        default:
            return "StringFilter";
    }
}
export function scopeTargetResolver(ctx) {
    return (name) => {
        const m = ctx.schema.model(name);
        return m && asScopeTarget(m);
    };
}
export function asScopeTarget(m) {
    return {
        name: m.name,
        table: m.table,
        scope: m.scope,
        column: (key) => {
            const c = m.columns.get(key);
            if (!c)
                throw new Error(`compat: ${m.name} has no column ${key}`);
            return c.column;
        },
    };
}
export function scopeSql(c, model, alias) {
    return scopeCondition(asScopeTarget(model), alias, c.ctx.principal, (v) => c.sql.p(v), scopeTargetResolver(c.ctx)) ?? "true";
}
export function compileFilter(c, model, filter, alias, depth = 0) {
    if (depth > MAX_FILTER_DEPTH)
        throw errors.badRequest(`filter nests more than ${MAX_FILTER_DEPTH} levels deep`);
    if (c.strictDeleteFilter && depth > 0 && filter === undefined)
        throw errors.badRequest("deleteMany filter contains undefined");
    if (filter === undefined || filter === null)
        return "true";
    if (Array.isArray(filter))
        return all((c.strictDeleteFilter ? Array.from(filter) : filter).map((f) => compileFilter(c, model, f, alias, depth + 1)), c.strictDeleteFilter);
    if (typeof filter !== "object")
        throw errors.invalidVariableValue("filter", c.rootFilter, `Expected type "${model.typename}Filter" to be an object.`);
    if (c.strictDeleteFilter && Object.keys(filter).length === 0)
        throw errors.badRequest("deleteMany filter contains an empty condition object");
    const parts = [];
    for (const [key, value] of Object.entries(filter)) {
        if (value === undefined) {
            if (c.strictDeleteFilter)
                throw errors.badRequest("deleteMany filter contains undefined");
            continue;
        }
        if (key === "AND" || key === "OR") {
            const list = (Array.isArray(value) ? (c.strictDeleteFilter ? Array.from(value) : value) : [value]).map((f) => compileFilter(c, model, f, alias, depth + 1));
            parts.push(key === "AND" ? all(list, c.strictDeleteFilter) : c.strictDeleteFilter ? any(list) : list.length ? `(${list.join(" or ")})` : "false");
            continue;
        }
        if (key === "NOT") {
            const list = (Array.isArray(value) ? (c.strictDeleteFilter ? Array.from(value) : value) : [value]).map((f) => compileFilter(c, model, f, alias, depth + 1));
            const condition = all(list, c.strictDeleteFilter);
            parts.push(c.strictDeleteFilter && condition === "true" ? "false" : c.strictDeleteFilter && condition === "false" ? "true" : `not ${condition}`);
            continue;
        }
        const ref = model.fields.get(key);
        if (ref?.kind === "belongsTo") {
            parts.push(belongsToFilter(c, model, ref, value, alias, depth + 1));
            continue;
        }
        if (ref?.kind !== "column" || ref.column.filterable === false) {
            throw errors.invalidVariable("filter", c.rootFilter, key, `${model.typename}Filter`);
        }
        parts.push(fieldFilter(c, ref.column, value, `${alias}."${ref.column.column}"`));
    }
    return all(parts, c.strictDeleteFilter);
}
function all(parts, simplify = false) {
    if (simplify && parts.includes("false"))
        return "false";
    const real = parts.filter((p) => p !== "true");
    return simplify && real.length === 1 ? real[0] : real.length ? `(${real.join(" and ")})` : "true";
}
function any(parts) {
    if (parts.includes("true"))
        return "true";
    const real = parts.filter((p) => p !== "false");
    return real.length === 1 ? real[0] : real.length ? `(${real.join(" or ")})` : "false";
}
function belongsToFilter(c, model, ref, value, alias, depth) {
    const fk = `${alias}."${ref.column.column}"`;
    if (value === null)
        return `${fk} is null`;
    if (typeof value !== "object")
        throw errors.invalidVariableValue("filter", c.rootFilter, `Expected type "${ref.relation.model}Filter" to be an object.`);
    const keys = Object.keys(value);
    if (keys.length && keys.every((k) => ID_OPS.has(k)))
        return fieldFilter(c, ref.column, value, fk);
    const parent = c.ctx.schema.model(ref.relation.model);
    if (!parent)
        throw errors.invalidVariable("filter", c.rootFilter, ref.name, `${model.typename}Filter`);
    requireRead(c.ctx, parent);
    const a = c.sql.alias();
    const inner = compileFilter(c, parent, value, a, depth);
    return `exists (select 1 from ${q(parent.table)} ${a} where ${a}."id" = ${fk} and ${scopeSql(c, parent, a)} and ${inner})`;
}
function fieldFilter(c, column, value, expr) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
        throw errors.invalidVariableValue("filter", c.rootFilter, `Expected type "${filterTypeName(column)}" to be an object.`);
    }
    if (c.strictDeleteFilter && Object.keys(value).length === 0)
        throw errors.badRequest("deleteMany filter contains an empty condition object");
    const ops = opsFor(column);
    const parts = [];
    for (const [op, v] of Object.entries(value)) {
        if (v === undefined) {
            if (c.strictDeleteFilter)
                throw errors.badRequest("deleteMany filter contains an undefined operand");
            continue;
        }
        if (!ops.has(op))
            throw errors.invalidVariable("filter", c.rootFilter, op, filterTypeName(column));
        parts.push(opSql(c, column, op, v, expr));
    }
    return all(parts, c.strictDeleteFilter);
}
function enc(c, column, v) {
    if (column.gadgetType === "id" || column.gadgetType === "belongsTo")
        return c.sql.p(parseId(v, "filter"));
    if (column.gadgetType === "json")
        return `${c.sql.p(JSON.stringify(v))}::jsonb`;
    if (column.gadgetType === "dateTime" || column.gadgetType === "number")
        return c.sql.p(encodeValue(column, v));
    if (column.gadgetType === "richText")
        return c.sql.p(typeof v === "object" && v ? v.markdown : v);
    return c.sql.p(v);
}
function opSql(c, column, op, v, expr) {
    switch (op) {
        case "isSet":
            return v ? `${expr} is not null` : `${expr} is null`;
        case "equals":
            return v === null ? `${expr} is null` : `${expr} = ${enc(c, column, v)}`;
        case "notEquals":
            return v === null ? `${expr} is not null` : `${expr} is distinct from ${enc(c, column, v)}`;
        case "in":
        case "notIn": {
            if (!Array.isArray(v))
                throw errors.invalidVariableValue("filter", c.rootFilter, `Expected "${op}" to be a list.`);
            if (v.length > MAX_IN_LIST)
                throw errors.badRequest(`"${op}" takes at most ${MAX_IN_LIST} values (got ${v.length})`);
            if (c.strictDeleteFilter && Array.from(v).some((x) => x === undefined))
                throw errors.badRequest("deleteMany filter contains an undefined list operand");
            const values = v.filter((x) => x !== null);
            const hasNull = values.length !== v.length;
            const list = values.length ? `(${values.map((x) => enc(c, column, x)).join(", ")})` : null;
            if (c.strictDeleteFilter && !list && !hasNull)
                return op === "in" ? "false" : "true";
            if (op === "in")
                return `(${list ? `${expr} in ${list}` : "false"}${hasNull ? ` or ${expr} is null` : ""})`;
            if (hasNull)
                return `(${expr} is not null${list ? ` and ${expr} not in ${list}` : ""})`;
            return list ? `(${expr} is null or ${expr} not in ${list})` : "true";
        }
        case "startsWith":
            return `${expr} like ${c.sql.p(`${escapeLike(String(v))}%`)}`;
        case "matches":
            return `${expr} @> ${c.sql.p(JSON.stringify(v))}::jsonb`;
        case "inState": {
            const s = stateString(v);
            return `(${expr} = ${c.sql.p(s)} or ${expr} like ${c.sql.p(`${escapeLike(s)}.%`)})`;
        }
        default:
            return `${expr} ${SQL_OP[op]} ${enc(c, column, v)}`;
    }
}
function escapeLike(s) {
    return s.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}
function compileSort(c, model, sort, alias) {
    if (sort === undefined || sort === null)
        return [];
    const list = Array.isArray(sort) ? sort : [sort];
    const terms = [];
    for (const entry of list) {
        if (!entry || typeof entry !== "object")
            throw errors.invalidVariableValue("sort", sort, `Expected type "${model.typename}Sort" to be an object.`);
        for (const [key, dir] of Object.entries(entry)) {
            if (dir === undefined)
                continue;
            const ref = model.fields.get(key);
            if (!ref || ref.kind !== "column" || ref.column.filterable === false || ref.column.gadgetType === "json" || ref.column.gadgetType === "file") {
                throw errors.invalidVariable("sort", sort, key, `${model.typename}Sort`);
            }
            if (dir !== "Ascending" && dir !== "Descending") {
                const printed = [];
                throw errors.invalidVariableValue("sort", sort, `Value ${stringifyQuoting(dir, printed)} does not exist in "SortOrder" enum.`, printed);
            }
            terms.push({ expr: `${alias}."${ref.column.column}"`, desc: dir === "Descending" });
        }
    }
    return terms;
}
export function searchWords(search) {
    return search
        .toLowerCase()
        .split(/[\s-]+/)
        .filter(Boolean);
}
export function compileSearch(c, model, search, alias) {
    if (search === undefined || search === null)
        return null;
    const words = searchWords(String(search));
    if (!words.length)
        return null;
    if (words.length > MAX_SEARCH_WORDS)
        throw errors.badRequest(`search takes at most ${MAX_SEARCH_WORDS} words (got ${words.length})`);
    if (!model.searchable)
        throw errors.unsupportedSearch(model.name);
    const cols = [...model.columns.values()].filter((col) => TEXT_TYPES.has(col.gadgetType) && col.searchable !== false && col.pg === "text");
    if (!cols.length)
        return { where: "false", rank: "0" };
    const tokens = cols.map((col) => `regexp_split_to_array(lower(coalesce(${alias}."${col.column}", '')), '[[:space:]-]+')`);
    const conds = words.map((w, i) => {
        const last = i === words.length - 1;
        const p = last ? c.sql.p(`${escapeLike(w)}%`) : c.sql.p(w);
        return `(${tokens.map((t) => (last ? `exists (select 1 from unnest(${t}) tok where tok like ${p})` : `${p} = any(${t})`)).join(" or ")})`;
    });
    return { where: `(${conds.join(" or ")})`, rank: conds.map((x) => `(case when ${x} then 1 else 0 end)`).join(" + ") };
}
function encodeCursor(c) {
    return Buffer.from(c.kind === "id" ? JSON.stringify({ id: c.id }) : `arrayconnection:${c.n}`, "utf8").toString("base64");
}
function decodeCursor(raw, mode) {
    const fail = () => errors.invalidCursor(raw);
    if (typeof raw !== "string" || !/^[A-Za-z0-9+/=_-]+$/.test(raw))
        throw fail();
    const text = Buffer.from(raw, "base64").toString("utf8");
    if (mode === "offset") {
        const m = /^arrayconnection:(\d+)$/.exec(text);
        if (!m)
            throw fail();
        const n = Number(m[1]);
        if (!Number.isSafeInteger(n))
            throw fail();
        return { kind: "offset", n };
    }
    try {
        const v = JSON.parse(text);
        if (typeof v?.id === "string" && /^\d+$/.test(v.id))
            return { kind: "id", id: v.id };
    }
    catch {
    }
    throw fail();
}
function pageSize(value, cursor) {
    if (value === undefined || value === null)
        return null;
    const n = Number(value);
    if (!Number.isInteger(n))
        throw errors.nonIntegerPageSize(value);
    if (n < 0)
        throw errors.pageSizeNegative(n, cursor);
    if (n > MAX_PAGE_SIZE)
        throw errors.pageSizeTooBig(n, cursor);
    return n;
}
export async function findMany(ctx, model, args = {}) {
    const plan = planSelect(ctx.schema, model, args.select, true);
    checkSelectGrants(ctx, plan);
    const c = { sql: new Sql(), ctx, rootFilter: args.filter };
    const first = pageSize(args.first, "first");
    const last = pageSize(args.last, "last");
    if (first !== null && last !== null)
        throw errors.badRequest("Pass first or last, not both.");
    const a = c.sql.alias();
    const filter = compileFilter(c, model, args.filter, a);
    const sort = compileSort(c, model, args.sort, a);
    const search = compileSearch(c, model, args.search, a);
    const idOnly = !search && (sort.length === 0 || (sort.length === 1 && sort[0].expr === `${a}."id"`));
    const mode = idOnly ? "id" : "offset";
    const after = args.after === undefined || args.after === null ? null : decodeCursor(args.after, mode);
    const before = args.before === undefined || args.before === null ? null : decodeCursor(args.before, mode);
    const backwards = last !== null;
    const limit = (backwards ? last : first) ?? DEFAULT_PAGE_SIZE;
    checkSelectCost(plan, limit);
    checkParams(c);
    const where = [scopeSql(c, model, a), filter, search?.where ?? "true"];
    const order = [...(search ? [{ expr: `(${search.rank})`, desc: true }] : []), ...sort];
    if (!order.some((t) => t.expr === `${a}."id"`))
        order.push({ expr: `${a}."id"`, desc: false });
    const cols = selectColumns(plan, a);
    let rows;
    let more;
    let offset0 = 0;
    if (mode === "id") {
        const desc = order.find((t) => t.expr === `${a}."id"`).desc;
        if (after)
            where.push(`${a}."id" ${desc ? "<" : ">"} ${c.sql.p(after.id)}`);
        if (before)
            where.push(`${a}."id" ${desc ? ">" : "<"} ${c.sql.p(before.id)}`);
        const dir = desc !== backwards ? "desc" : "asc";
        const text = `select ${cols} from ${q(model.table)} ${a} where ${where.join(" and ")} order by ${a}."id" ${dir} limit ${c.sql.p(limit + 1)}`;
        const res = await ctx.runner.query(text, c.sql.params);
        more = res.rows.length > limit;
        rows = res.rows.slice(0, limit);
        if (backwards)
            rows.reverse();
    }
    else {
        const orderSql = order.map((t) => `${t.expr} ${t.desc ? "desc nulls last" : "asc nulls first"}`).join(", ");
        let start = after ? after.n + 1 : 0;
        let end = before ? before.n : Number.POSITIVE_INFINITY;
        if (backwards) {
            if (end === Number.POSITIVE_INFINITY) {
                const counted = await ctx.runner.query(`select count(*) as n from ${q(model.table)} ${a} where ${where.join(" and ")}`, c.sql.params);
                end = Number(counted.rows[0].n);
            }
            const from = Math.max(start, end - limit);
            more = from > start;
            start = from;
        }
        else {
            more = false;
        }
        const take = backwards ? end - start : Math.min(limit + 1, end - start);
        const text = `select ${cols} from ${q(model.table)} ${a} where ${where.join(" and ")} order by ${orderSql} offset ${c.sql.p(start)} limit ${c.sql.p(Math.max(0, take))}`;
        const res = await ctx.runner.query(text, c.sql.params);
        rows = res.rows;
        if (!backwards) {
            more = rows.length > limit;
            rows = rows.slice(0, limit);
        }
        offset0 = start;
    }
    const records = await shape(ctx, plan, rows);
    const cursorAt = (i) => mode === "id" ? encodeCursor({ kind: "id", id: String(rows[i].id) }) : encodeCursor({ kind: "offset", n: offset0 + i });
    return {
        records,
        pageInfo: {
            hasNextPage: backwards ? before !== null : more,
            hasPreviousPage: backwards ? more : after !== null,
            startCursor: rows.length ? cursorAt(0) : null,
            endCursor: rows.length ? cursorAt(rows.length - 1) : null,
        },
    };
}
export async function findOne(ctx, model, id, args = {}) {
    const parsed = parseId(id);
    const page = await findMany(ctx, model, { select: args.select, filter: { id: { equals: parsed } }, first: 1 });
    return page.records[0] ?? null;
}
export async function findFirst(ctx, model, args = {}) {
    const page = await findMany(ctx, model, { ...args, first: 1, last: undefined });
    return page.records[0] ?? null;
}
function selectColumns(plan, a) {
    const need = new Map();
    const id = plan.model.columns.get("id");
    if (id)
        need.set("id", id);
    for (const s of plan.scalars)
        need.set(s.column.key, s.column);
    for (const r of plan.relations)
        if (r.ref.kind === "belongsTo")
            need.set(r.ref.column.key, r.ref.column);
    return [...need.values()].map((c) => `${selectExpr(a, c)} as "${c.key}"`).join(", ");
}
async function shape(ctx, plan, rows) {
    const urls = [];
    const out = rows.map((row) => {
        const rec = {};
        for (const s of plan.scalars) {
            const value = decodeValue(s.column, row[s.column.key], s.sub, ctx.hooks, plan.model.name);
            rec[s.out] = value;
            const file = s.column.gadgetType === "file" ? value : null;
            if (file && file.url instanceof Promise)
                urls.push(file.url.then((url) => void (file.url = url ?? null)));
        }
        if (plan.typename)
            rec.__typename = plan.model.typename;
        return rec;
    });
    await Promise.all(urls);
    for (const rel of plan.relations)
        await loadRelation(ctx, plan, rel, rows, out);
    return out;
}
async function loadRelation(ctx, plan, rel, rows, out) {
    const childModel = rel.plan.model;
    const c = { sql: new Sql(), ctx, rootFilter: rel.connection?.args.filter };
    const a = c.sql.alias();
    const cols = selectColumns(rel.plan, a);
    if (rel.ref.kind === "belongsTo") {
        const key = rel.ref.column.key;
        const ids = [...new Set(rows.map((r) => r[key]).filter((v) => v !== null && v !== undefined).map(String))];
        const found = new Map();
        if (ids.length) {
            const res = await ctx.runner.query(`select ${cols} from ${q(childModel.table)} ${a} where ${a}."id" = any(${c.sql.p(ids)}) and ${scopeSql(c, childModel, a)}`, c.sql.params);
            const shaped = await shape(ctx, rel.plan, res.rows);
            res.rows.forEach((r, i) => found.set(String(r.id), shaped[i]));
        }
        rows.forEach((r, i) => (out[i][rel.out] = r[key] === null || r[key] === undefined ? null : (found.get(String(r[key])) ?? null)));
        return;
    }
    const parentIds = [...new Set(rows.map((r) => String(r.id)))];
    const empty = () => out.forEach((o) => (o[rel.out] = rel.connection ? connectionOf(rel, [], false) : null));
    if (!parentIds.length)
        return empty();
    let parentExpr;
    let from;
    if (rel.ref.kind === "hasManyThrough") {
        const through = rel.ref.relation.through;
        const join = ctx.schema.model(through.model);
        const self = join?.fields.get(through.selfField);
        const sibling = join?.fields.get(through.siblingField);
        if (!join || self?.kind !== "belongsTo" || sibling?.kind !== "belongsTo")
            return empty();
        const j = c.sql.alias();
        parentExpr = `${j}."${self.column.column}"`;
        from = `${q(join.table)} ${j} join ${q(childModel.table)} ${a} on ${a}."id" = ${j}."${sibling.column.column}" and ${scopeSql(c, join, j)}`;
    }
    else {
        const inverse = childModel.fields.get(rel.ref.relation.inverseField ?? "");
        if (inverse?.kind !== "belongsTo")
            return empty();
        parentExpr = `${a}."${inverse.column.column}"`;
        from = `${q(childModel.table)} ${a}`;
    }
    const args = rel.connection?.args ?? {};
    const limit = rel.ref.kind === "hasOne" ? 1 : (pageSize(args.first, "first") ?? DEFAULT_PAGE_SIZE);
    const filter = compileFilter(c, childModel, args.filter, a);
    const sort = compileSort(c, childModel, args.sort, a);
    const order = [...sort, { expr: `${a}."id"`, desc: false }].map((t) => `${t.expr} ${t.desc ? "desc nulls last" : "asc nulls first"}`).join(", ");
    const text = `select * from (select ${cols}, ${parentExpr}::text as "__parent", row_number() over (partition by ${parentExpr} order by ${order}) as "__rn" ` +
        `from ${from} where ${parentExpr} = any(${c.sql.p(parentIds)}) and ${scopeSql(c, childModel, a)} and ${filter}) s where "__rn" <= ${limit + 1} order by "__parent", "__rn"`;
    checkParams(c);
    const res = await ctx.runner.query(text, c.sql.params);
    const shaped = await shape(ctx, rel.plan, res.rows);
    const byParent = new Map();
    res.rows.forEach((r, i) => {
        const k = String(r.__parent);
        const entry = byParent.get(k) ?? { rows: [], records: [] };
        entry.rows.push(r);
        entry.records.push(shaped[i]);
        byParent.set(k, entry);
    });
    rows.forEach((r, i) => {
        const entry = byParent.get(String(r.id)) ?? { rows: [], records: [] };
        if (rel.ref.kind === "hasOne") {
            out[i][rel.out] = entry.records[0] ?? null;
            return;
        }
        const more = entry.records.length > limit;
        out[i][rel.out] = connectionOf(rel, entry.records.slice(0, limit), more, entry.rows.slice(0, limit));
    });
}
function connectionOf(rel, records, more, rows = []) {
    const conn = rel.connection;
    const cursor = (i) => encodeCursor({ kind: "id", id: String(rows[i].id) });
    const out = {};
    if (conn.edges) {
        out.edges = records.map((node, i) => {
            const edge = {};
            if (conn.edges.node)
                edge.node = node;
            if (conn.edges.cursor)
                edge.cursor = cursor(i);
            return edge;
        });
    }
    if (conn.pageInfo) {
        const info = {};
        const all = {
            hasNextPage: more,
            hasPreviousPage: false,
            startCursor: records.length ? cursor(0) : null,
            endCursor: records.length ? cursor(records.length - 1) : null,
        };
        for (const [k, v] of Object.entries(conn.pageInfo))
            if (v && k in all)
                info[k] = all[k];
        out.pageInfo = info;
    }
    return out;
}
