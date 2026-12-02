export const INTERNAL = Object.freeze({ kind: "internal" });
export const refuseAll = () => ({ refuse: "unauthenticated" });
export class TenancyError extends Error {
    code = "GGT_PERMISSION_DENIED";
    statusCode = 403;
    constructor(message) {
        super(message);
        this.name = "TenancyError";
    }
}
export function requireShopId(principal) {
    if (principal.kind === "shop")
        return principal.shopId;
    throw new TenancyError("this call needs a Shop, but it was made by the backend (internal) principal");
}
export function scopeCondition(model, alias, principal, param, lookup) {
    if (principal.kind === "internal")
        return null;
    const rule = model.scope;
    if (rule.scope === "global")
        return principal.readableGlobals?.has(model.name) ? null : "false";
    const shop = param(principal.shopId);
    switch (rule.scope) {
        case "root":
            return `${alias}."id" = ${shop}`;
        case "shop":
            return `${alias}."${model.column(rule.column)}" = ${shop}`;
        case "via": {
            let cond = "";
            let from = alias;
            let current = model;
            const joins = [];
            rule.path.forEach((step, i) => {
                const next = lookup(step.model);
                if (!next)
                    throw new TenancyError(`scope path of ${model.name} names unknown model ${step.model}`);
                const a = `${alias}_via${i}`;
                joins.push(`${q(next.table)} ${a}`);
                cond += `${cond ? " and " : ""}${a}."id" = ${from}."${current.column(step.column)}"`;
                from = a;
                current = next;
            });
            const last = current.scope;
            const tail = last.scope === "root" ? `${from}."id" = ${shop}` : last.scope === "shop" ? `${from}."${current.column(last.column)}" = ${shop}` : "false";
            return `exists (select 1 from ${joins.join(", ")} where ${cond} and ${tail})`;
        }
    }
}
export function shopColumnOf(rule) {
    return rule.scope === "root" ? "id" : rule.scope === "shop" ? rule.column : null;
}
function q(name) {
    if (!/^[a-z_][a-z0-9_]*$/.test(name))
        throw new Error(`tenancy: unsafe SQL identifier ${JSON.stringify(name)}`);
    return `"${name}"`;
}
export function shopFromVerifiedSession(findShopId) {
    return async (request) => {
        const session = request.shopifySession;
        if (!session || typeof session.shop !== "string" || !session.shop)
            return { refuse: "unauthenticated" };
        const shopId = await findShopId(session.shop);
        return shopId ? { shopId } : { refuse: "unauthenticated" };
    };
}
