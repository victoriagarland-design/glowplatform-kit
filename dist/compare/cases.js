import { assertReaderMethod } from "../export/guard.js";
import { FIELD_ARGS_KEY } from "../compat/client/wire.js";
export const RECORD_OF_SHOP = "$recordOfShop";
export const READ_METHODS = ["findMany", "findFirst", "findOne", "maybeFindFirst", "maybeFindOne"];
export const HOOK_ONLY_OPTIONS = ["live", "pause", "suspense", "requestPolicy"];
const NESTED_ARGS = new Set(["first", "last", "after", "before"]);
export class CasesError extends Error {
    name = "CasesError";
}
const MODEL = /^[a-z][A-Za-z0-9]*$/;
const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
function checkSelect(select, where) {
    if (!select || typeof select !== "object" || Array.isArray(select))
        throw new CasesError(`${where}: select must be an object`);
    for (const [k, v] of Object.entries(select)) {
        if (k === FIELD_ARGS_KEY) {
            if (!v || typeof v !== "object" || Array.isArray(v))
                throw new CasesError(`${where}: $args must be an object`);
            for (const [a, av] of Object.entries(v)) {
                if (!NESTED_ARGS.has(a))
                    throw new CasesError(`${where}: nested $args may only carry first, last, after or before (found ${a})`);
                if (typeof av !== "number" && typeof av !== "string")
                    throw new CasesError(`${where}: $args.${a} must be a number or a string`);
            }
            continue;
        }
        if (!FIELD.test(k))
            throw new CasesError(`${where}: ${JSON.stringify(k)} is not a field name`);
        if (v === true || v === false || v === null || v === undefined)
            continue;
        checkSelect(v, `${where}.${k}`);
    }
}
export function readCallOf(c) {
    const where = c.site || "(a case with no site)";
    if (!MODEL.test(String(c.model)))
        throw new CasesError(`${where}: ${JSON.stringify(c.model)} is not a model name`);
    try {
        assertReaderMethod(c.method);
    }
    catch {
        throw new CasesError(`${where}: ${JSON.stringify(c.method)} is not a reader`);
    }
    if (!READ_METHODS.includes(c.method))
        throw new CasesError(`${where}: compare reads with ${READ_METHODS.join(", ")}, not ${c.method}`);
    const byId = c.method === "findOne" || c.method === "maybeFindOne";
    const args = Array.isArray(c.args) ? c.args : [];
    const id = byId ? args[0] : undefined;
    if (byId && (typeof id !== "string" || !(id === RECORD_OF_SHOP || /^\d{1,20}$/.test(id))))
        throw new CasesError(`${where}: ${c.method} needs an id first (a numeric id or "${RECORD_OF_SHOP}")`);
    const raw = (byId ? args[1] : args[0]) ?? {};
    if (typeof raw !== "object" || Array.isArray(raw))
        throw new CasesError(`${where}: the options must be an object`);
    const options = {};
    for (const [k, v] of Object.entries(raw))
        if (!HOOK_ONLY_OPTIONS.includes(k) && v !== undefined)
            options[k] = v;
    if (!("select" in options))
        throw new CasesError(`${where}: every case names its select`);
    checkSelect(options.select, `${where} select`);
    for (const k of Object.keys(options))
        if (!["select", "filter", "sort", "search", "first", "last", "after", "before"].includes(k))
            throw new CasesError(`${where}: unknown option ${k}`);
    return { model: c.model, method: c.method, ...(byId ? { id: id } : {}), options };
}
export function checkCasesFile(mod) {
    if (!Array.isArray(mod.cases))
        throw new CasesError("the cases file exports no `cases` array");
    const skipped = mod.skipped ?? [];
    if (!Array.isArray(skipped))
        throw new CasesError("`skipped` must be an array");
    const sites = new Set();
    for (const c of mod.cases) {
        if (typeof c?.site !== "string" || !c.site)
            throw new CasesError("every case names its site");
        if (sites.has(c.site))
            throw new CasesError(`${c.site}: two cases share a site`);
        sites.add(c.site);
        readCallOf(c);
    }
    for (const s of skipped) {
        if (typeof s?.site !== "string" || typeof s.call !== "string" || typeof s.reason !== "string" || !s.reason.trim())
            throw new CasesError("every skipped call has a site, a call and a reason");
    }
    return { cases: mod.cases, skipped: skipped };
}
