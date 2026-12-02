import { requireShopId } from "../../tenancy/index.js";
import { actionFrames, currentHost } from "../context.js";
import { applyModelParams, SHOP_ROLE, shopFieldOf } from "../engine.js";
import { errors } from "../errors.js";
import { linkId } from "../values.js";
function frame(fn) {
    const f = actionFrames.getStore();
    if (!f)
        throw new Error(`gadget-server ${fn}() was called outside an action`);
    return f;
}
export function applyParams(params, record) {
    const f = frame("applyParams");
    if (!f.model)
        throw new Error("applyParams() is for model actions");
    applyModelParams(f.model, params, record, f.principal, f.actionType);
}
export async function save(record) {
    const f = frame("save");
    await f.host.save(record, f.principal);
}
export async function readUploadedFile(file) {
    const f = frame("readUploadedFile");
    return f.host.readFile(file, f.principal);
}
export async function deleteRecord(record) {
    const f = frame("deleteRecord");
    await f.host.deleteRecord(record, f.principal);
}
export async function preventCrossShopDataAccess(params, record, options) {
    const f = frame("preventCrossShopDataAccess");
    if (f.principal.kind !== "shop" || !f.model)
        return;
    const shopId = requireShopId(f.principal);
    const field = options?.shopBelongsToField
        ? { field: options.shopBelongsToField, key: `${options.shopBelongsToField}Id` }
        : shopFieldOf(f.model);
    if (!field)
        throw errors.permissionDenied(SHOP_ROLE, "write", f.model.name);
    const r = record;
    const fields = (params[f.model.name] ?? {});
    const asked = field.field in fields ? fields[field.field] : field.key in fields ? fields[field.key] : undefined;
    if (asked !== undefined && linkId(asked, field.field) !== shopId)
        throw errors.permissionDenied(SHOP_ROLE, "write", f.model.name);
    if (field.key === "id") {
        if (f.actionType !== "create" && String(r.id) !== shopId)
            throw errors.permissionDenied(SHOP_ROLE, "write", f.model.name);
        return;
    }
    const current = r[field.field] !== undefined && r[field.field] !== null ? linkId(r[field.field], field.field) : r[field.key];
    if (f.actionType === "create") {
        delete fields[field.field];
        delete fields[field.key];
        r[field.field] = { _link: shopId };
        r[field.key] = shopId;
        return;
    }
    if (current !== undefined && current !== null && String(current) !== shopId)
        throw errors.permissionDenied(SHOP_ROLE, "write", f.model.name);
}
export async function shopifySync(params, record) {
    const f = frame("shopifySync");
    return f.host.sync("run", params, record, f.principal);
}
export async function abortSync(params, record) {
    const f = frame("abortSync");
    return f.host.sync("abort", params, record, f.principal);
}
export async function globalShopifySync(params) {
    return currentHost().sync("global", params, undefined, actionFrames.getStore()?.principal);
}
export const api = new Proxy(Object.create(null), {
    get: (_t, prop) => (prop === "then" ? undefined : currentHost().api()[prop]),
});
export const logger = new Proxy(Object.create(null), {
    get: (_t, prop) => {
        const l = currentHost().logger();
        const v = l[prop];
        return typeof v === "function" ? v.bind(l) : v;
    },
});
