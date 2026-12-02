import { errors } from "./errors.js";
export function selectExpr(alias, c) {
    const col = `${alias}."${c.column}"`;
    return c.pg === "date" ? `${col}::text` : col;
}
export function decodeValue(c, raw, sub, hooks, model) {
    if (raw === null || raw === undefined)
        return null;
    switch (c.gadgetType) {
        case "id":
        case "belongsTo":
            return String(raw);
        case "number":
            return typeof raw === "string" ? Number(raw) : raw;
        case "dateTime":
            return raw instanceof Date ? raw.toISOString() : String(raw);
        case "recordState":
            return stateObject(String(raw));
        case "richText":
            return pick(richTextValue(String(raw)), sub);
        case "file": {
            const f = raw;
            const wantsUrl = !sub || typeof sub !== "object" || Boolean(sub.url);
            const value = {
                url: hooks.fileUrl && wantsUrl ? hooks.fileUrl(f, { model, field: c.key }) : null,
                mimeType: f.mimeType ?? null,
                fileName: f.fileName ?? null,
                byteSize: f.size ?? null,
            };
            return pick(value, sub);
        }
        case "roleList":
            return raw.map((key) => ({ key, name: key }));
        default:
            if (c.pg === "bigint" && typeof raw === "string")
                return Number(raw);
            return raw;
    }
}
function pick(value, sub) {
    if (!sub || typeof sub !== "object")
        return value;
    const out = {};
    for (const [k, v] of Object.entries(sub))
        if (v)
            out[k] = value[k] ?? null;
    return out;
}
export function stateObject(dotted) {
    const parts = dotted.split(".");
    let value = parts.pop();
    while (parts.length)
        value = { [parts.pop()]: value };
    return value;
}
export function describeValue(value) {
    if (typeof value === "string")
        return `a string of ${value.length} characters`;
    if (value === null)
        return "null";
    if (Array.isArray(value))
        return `an array of ${value.length}`;
    if (value instanceof Date)
        return "a Date";
    const t = typeof value;
    return t === "object" ? "an object" : `a ${t}`;
}
export function stateString(value) {
    if (typeof value === "string")
        return value;
    if (value && typeof value === "object") {
        const [k, v] = Object.entries(value)[0] ?? [];
        if (k !== undefined)
            return `${k}.${stateString(v)}`;
    }
    throw errors.badRequest(`Invalid record state (got ${describeValue(value)})`);
}
const TRUNCATE_AT = 255;
export function richTextValue(markdown) {
    const text = markdown.length > TRUNCATE_AT ? `${markdown.slice(0, TRUNCATE_AT)}…` : markdown;
    const html = text
        .split(/\n{2,}/)
        .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
        .join("");
    return { markdown, truncatedHTML: html };
}
function escapeHtml(s) {
    return s.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
}
const DIGITS = /^\d+$/;
export function parseId(value, variable = "id") {
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0)
        return String(value);
    if (typeof value === "bigint" && value >= 0n)
        return value.toString();
    if (typeof value === "string" && DIGITS.test(value))
        return value.replace(/^0+(?=\d)/, "");
    throw errors.invalidId(value, variable);
}
export function linkId(value, field) {
    if (value === null || value === undefined)
        return null;
    if (typeof value === "object") {
        const v = value;
        if (v._link === null || (v._link === undefined && v.id === undefined))
            return null;
        return parseId(v._link ?? v.id, field);
    }
    return parseId(value, field);
}
export function encodeValue(c, value) {
    if (value === null || value === undefined)
        return null;
    switch (c.gadgetType) {
        case "id":
            return parseId(value, c.key);
        case "belongsTo":
            return linkId(value, c.key);
        case "dateTime": {
            const d = value instanceof Date ? value : new Date(String(value));
            if (Number.isNaN(d.getTime()))
                throw errors.badRequest(`Invalid DateTime value for ${c.key} (got ${describeValue(value)})`);
            return c.pg === "date" ? d.toISOString().slice(0, 10) : d.toISOString();
        }
        case "number": {
            const n = typeof value === "string" ? Number(value) : value;
            if (typeof n !== "number" || !Number.isFinite(n))
                throw errors.badRequest(`Invalid number value for ${c.key} (got ${describeValue(value)})`);
            return n;
        }
        case "boolean":
            return Boolean(value);
        case "recordState":
            return stateString(value);
        case "richText":
            return typeof value === "object" ? (value.markdown ?? null) : String(value);
        case "roleList":
            return value.map((r) => (typeof r === "object" && r ? String(r.key) : String(r)));
        case "json":
        case "file":
            return JSON.stringify(value);
        default:
            if (c.pg === "jsonb")
                return JSON.stringify(value);
            if (c.pg === "textArray")
                return value;
            return value;
    }
}
