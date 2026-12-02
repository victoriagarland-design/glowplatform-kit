import { createHmac, randomBytes } from "node:crypto";
import { FIELD_ARGS_KEY } from "../compat/client/wire.js";
import { dottedState } from "../export/rows.js";
export function canonical(v) {
    return JSON.stringify(sortKeys(v)) ?? "null";
}
function sortKeys(v) {
    if (Array.isArray(v))
        return v.map(sortKeys);
    if (v instanceof Date)
        return v.toISOString();
    if (v && typeof v === "object") {
        const out = {};
        for (const k of Object.keys(v).sort())
            out[k] = sortKeys(v[k]);
        return out;
    }
    return v === undefined ? null : v;
}
export function makeHasher(key = randomBytes(32)) {
    return (v) => (v === null || v === undefined ? "null" : createHmac("sha256", key).update(canonical(v)).digest("hex").slice(0, 12));
}
function idOf(v) {
    if (v === null || v === undefined)
        return null;
    if (typeof v === "string" || typeof v === "number" || typeof v === "bigint")
        return String(v);
    if (typeof v === "object" && "id" in v)
        return idOf(v.id);
    if (typeof v === "object" && "_link" in v)
        return idOf(v._link);
    return v;
}
export function normaliseValue(gadgetType, v) {
    if (v === null || v === undefined)
        return null;
    switch (gadgetType) {
        case "id":
        case "belongsTo":
            return idOf(v);
        case "dateTime":
        case "date": {
            const ms = v instanceof Date ? v.getTime() : typeof v === "string" ? Date.parse(v) : typeof v === "number" ? v : NaN;
            return Number.isFinite(ms) ? ms : v;
        }
        case "number": {
            const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
            return Number.isFinite(n) ? n : v;
        }
        case "recordState":
            try {
                return dottedState(v);
            }
            catch {
                return v;
            }
        case "file": {
            if (typeof v !== "object")
                return v;
            const f = v;
            return { fileName: f.fileName ?? null, mimeType: f.mimeType ?? null, byteSize: f.byteSize === null || f.byteSize === undefined ? null : Number(f.byteSize) };
        }
        case "richText":
            return typeof v === "object" && v !== null && "markdown" in v ? { markdown: v.markdown ?? null } : v;
        case "roleList":
            return Array.isArray(v) ? v.map((r) => (r && typeof r === "object" && "key" in r ? r.key : r)) : v;
        default:
            return v;
    }
}
export function flattenRecord(manifest, model, select, record, prefix = "") {
    const out = new Map();
    flattenInto(out, manifest, manifest.models[model], select, record, prefix);
    return out;
}
function flattenInto(out, manifest, meta, select, record, prefix) {
    const rec = record && typeof record === "object" ? record : {};
    for (const [key, sub] of Object.entries((select ?? {}))) {
        if (!sub || key === FIELD_ARGS_KEY || key === "__typename")
            continue;
        const path = `${prefix}${key}`;
        const value = rec[key];
        const column = meta?.columns[key];
        if (column) {
            out.set(path, normaliseValue(column.file ? "file" : column.gadgetType, value));
            continue;
        }
        const rel = meta?.relations.find((r) => r.field === key);
        const target = rel ? manifest.models[rel.model] : undefined;
        if (rel && (rel.kind === "hasMany" || rel.kind === "hasManyThrough")) {
            const conn = value && typeof value === "object" ? value : null;
            const s = sub;
            if (s.edges) {
                const edges = Array.isArray(conn?.edges) ? conn.edges : [];
                out.set(`${path}.edges.length`, conn ? edges.length : null);
                const node = s.edges.node;
                if (node)
                    edges.forEach((e, i) => flattenInto(out, manifest, target, node, e?.node, `${path}.edges[${i}].node.`));
            }
            if (s.pageInfo && typeof s.pageInfo === "object") {
                const info = conn?.pageInfo && typeof conn.pageInfo === "object" ? conn.pageInfo : {};
                for (const k of ["hasNextPage", "hasPreviousPage"])
                    if (s.pageInfo[k])
                        out.set(`${path}.pageInfo.${k}`, info[k] ?? null);
            }
            continue;
        }
        if (rel) {
            if (typeof sub === "object") {
                if (value === null || value === undefined)
                    out.set(path, null);
                else
                    flattenInto(out, manifest, target, sub, value, `${path}.`);
            }
            else
                out.set(path, idOf(value));
            continue;
        }
        out.set(path, value === undefined ? null : value);
    }
}
export function diffFlat(gadget, platform, hash) {
    const keys = [...new Set([...gadget.keys(), ...platform.keys()])].sort();
    const out = [];
    for (const k of keys) {
        const g = gadget.has(k) ? gadget.get(k) : null;
        const p = platform.has(k) ? platform.get(k) : null;
        if (canonical(g) !== canonical(p))
            out.push({ field: k, gadget: hash(g), platform: hash(p) });
    }
    return out;
}
