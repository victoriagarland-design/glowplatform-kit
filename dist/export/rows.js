import { isPublicFileColumn } from "../files/index.js";
export class ExportPlanError extends Error {
    constructor(message) {
        super(message);
        this.name = "ExportPlanError";
    }
}
export function planModel(manifest, model) {
    const m = manifest.models[model];
    if (!m)
        throw new ExportPlanError(`the manifest has no model ${JSON.stringify(model)}`);
    const belongsTo = new Map();
    for (const r of m.relations)
        if (r.kind === "belongsTo" && r.column)
            belongsTo.set(r.column, { field: r.field, model: r.model });
    const columns = [];
    const files = [];
    for (const [key, c] of Object.entries(m.columns)) {
        if (c.file || c.gadgetType === "file") {
            files.push({ field: key, column: c.column, public: isPublicFileColumn(c) });
            continue;
        }
        const rel = belongsTo.get(key);
        columns.push({
            key,
            source: rel?.field ?? key,
            column: c.column,
            pg: c.pg,
            gadgetType: c.gadgetType,
            notNull: c.notNull,
            encrypted: c.encrypted === true,
            ...(rel ? { parent: rel.model } : {}),
        });
    }
    if (!columns.some((c) => c.key === "id"))
        throw new ExportPlanError(`${model}: the manifest has no id column`);
    for (const f of files)
        f.public = manifest.redaction?.filePrefixes.some((p) => p.model === model && p.field === f.field && p.prefix.startsWith("public/")) === true;
    const select = [...new Set([...columns.map((c) => c.source), ...files.map((f) => f.field)])];
    return { model, table: m.table, columns, files, select, scope: m.scope };
}
export function dottedState(v) {
    if (v === null || v === undefined)
        return null;
    const refuse = () => {
        throw new ExportPlanError(`unreadable RecordState ${JSON.stringify(v)?.slice(0, 80) ?? String(v)}`);
    };
    const segment = (s) => s.length > 0 && !s.includes(".");
    if (typeof v === "string") {
        if (!v.split(".").every(segment))
            refuse();
        return v;
    }
    const parts = [];
    let cur = v;
    for (let depth = 0; depth < 8; depth++) {
        if (typeof cur === "string") {
            if (!segment(cur) || !parts.length)
                refuse();
            parts.push(cur);
            return parts.join(".");
        }
        if (cur === null || typeof cur !== "object" || Array.isArray(cur) || Object.getPrototypeOf(cur) !== Object.prototype)
            refuse();
        const entries = Object.entries(cur);
        if (entries.length !== 1 || !segment(entries[0][0]))
            refuse();
        parts.push(entries[0][0]);
        cur = entries[0][1];
    }
    return refuse();
}
function idOf(v) {
    if (v === null || v === undefined)
        return null;
    if (typeof v === "string" || typeof v === "number" || typeof v === "bigint")
        return String(v);
    if (typeof v === "object" && v !== null && "id" in v)
        return idOf(v.id);
    if (typeof v === "object" && v !== null && "_link" in v)
        return idOf(v._link);
    throw new ExportPlanError(`unreadable id ${JSON.stringify(v).slice(0, 80)}`);
}
export function columnValue(c, raw) {
    if (raw === undefined || raw === null)
        return null;
    if (c.key === "id" || c.parent || c.pg === "gadgetId")
        return idOf(raw);
    if (c.encrypted) {
        if (typeof raw !== "string")
            throw new ExportPlanError(`${c.key}: an encrypted value must arrive as a string`);
        return raw;
    }
    if (c.gadgetType === "recordState")
        return dottedState(raw);
    switch (c.pg) {
        case "text":
            if (typeof raw === "object" && raw !== null && "markdown" in raw)
                return String(raw.markdown ?? "");
            return typeof raw === "string" ? raw : JSON.stringify(raw);
        case "bigint":
        case "doublePrecision":
            return typeof raw === "number" || typeof raw === "string" ? raw : Number(raw);
        case "boolean":
            return Boolean(raw);
        case "timestamptz":
        case "date":
            return String(raw);
        case "jsonb":
            return JSON.stringify(raw);
        case "textArray":
            if (!Array.isArray(raw))
                return [String(raw)];
            return raw.map((x) => (typeof x === "object" && x !== null && "key" in x ? String(x.key) : String(x)));
    }
}
const q = (id) => `"${id.replace(/"/g, '""')}"`;
export function quoteIdent(id) {
    return q(id);
}
export function rowDigest(plan, alias) {
    return `md5(row(${plan.columns.map((c) => `${alias}.${q(c.column)}`).join(", ")})::text)`;
}
export function filesDigest(plan, alias) {
    if (!plan.files.length)
        return null;
    return `md5(row(${plan.files.map((f) => `${alias}.${q(f.column)}`).join(", ")})::text)`;
}
export function castOf(c, sqlType) {
    if (sqlType)
        return sqlType;
    switch (c.pg) {
        case "gadgetId":
        case "bigint":
            return "bigint";
        case "doublePrecision":
            return "double precision";
        case "boolean":
            return "boolean";
        case "timestamptz":
            return "timestamptz";
        case "date":
            return "date";
        case "jsonb":
            return "jsonb";
        case "textArray":
            return "text[]";
        default:
            return "text";
    }
}
