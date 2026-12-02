import { parseShop } from "../auth/shop.js";
export const SHOPIFY_ADMIN_ORIGIN = "https://admin.shopify.com";
export const REFERRER_POLICY = "strict-origin";
export function shopFromQuery(url) {
    const q = url.indexOf("?");
    if (q < 0)
        return null;
    const values = new URLSearchParams(url.slice(q + 1)).getAll("shop");
    if (values.length === 0)
        return null;
    const shops = new Set(values.map((v) => parseShop(v)));
    if (shops.size !== 1)
        return null;
    return [...shops][0] ?? null;
}
export function frameAncestors(shop) {
    return shop ? `frame-ancestors https://${shop} ${SHOPIFY_ADMIN_ORIGIN};` : `frame-ancestors ${SHOPIFY_ADMIN_ORIGIN};`;
}
export function setFrameAncestors(request, reply) {
    reply.header("content-security-policy", frameAncestors(shopFromQuery(request.url)));
}
export function hasFrameAncestors(value) {
    const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
    return values.some((v) => String(v)
        .split(",")
        .some((policy) => policy.split(";").some((d) => d.trim().split(/\s+/)[0]?.toLowerCase() === "frame-ancestors")));
}
export function frameAncestorsModule() {
    return {
        name: "frame-ancestors",
        register(kit) {
            kit.fastify.addHook("onSend", async (request, reply, payload) => {
                const type = String(reply.getHeader("content-type") ?? "");
                if (!/^\s*text\/html\b/i.test(type))
                    return payload;
                if (reply.getHeader("referrer-policy") === undefined)
                    reply.header("referrer-policy", REFERRER_POLICY);
                const existing = reply.getHeader("content-security-policy");
                if (existing === undefined) {
                    setFrameAncestors(request, reply);
                }
                else if (!hasFrameAncestors(existing)) {
                    const ours = frameAncestors(shopFromQuery(request.url));
                    reply.header("content-security-policy", [...(Array.isArray(existing) ? existing : [existing]).map(String), ours]);
                }
                return payload;
            });
        },
    };
}
