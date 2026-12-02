import { createHmac, timingSafeEqual } from "node:crypto";
const NAMES = {
    "shopify-topic": "topic",
    "shopify-shop-domain": "shopDomain",
    "shopify-webhook-id": "webhookId",
    "shopify-event-id": "eventId",
    "shopify-api-version": "apiVersion",
    "shopify-triggered-at": "triggeredAt",
    "shopify-hmac-sha256": "hmac",
};
export function canonicalName(name) {
    const n = name.trim().toLowerCase().replace(/_/g, "-").replace(/^x-/, "");
    return NAMES[n];
}
export function canonicalFields(source) {
    const out = {};
    for (const [name, raw] of Object.entries(source)) {
        const field = canonicalName(name);
        if (!field || out[field] !== undefined)
            continue;
        const value = Array.isArray(raw) ? raw[0] : raw;
        if (typeof value === "string")
            out[field] = value.trim();
    }
    return out;
}
export const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
const TOPIC = /^[a-z0-9_]+(\/[a-z0-9_]+)+$/;
const PRINTABLE = /^[\x21-\x7e]{1,200}$/;
const API_VERSION = /^[A-Za-z0-9_-]{1,32}$/;
export function isTopic(topic) {
    return typeof topic === "string" && topic.length <= 100 && TOPIC.test(topic);
}
export function parseMeta(f) {
    const webhookId = f.webhookId ?? "";
    if (!PRINTABLE.test(webhookId))
        return { ok: false, reason: "missing or malformed X-Shopify-Webhook-Id" };
    const topic = (f.topic ?? "").toLowerCase();
    if (!isTopic(topic))
        return { ok: false, reason: "missing or malformed X-Shopify-Topic" };
    const shopDomain = (f.shopDomain ?? "").toLowerCase();
    if (!SHOP_DOMAIN.test(shopDomain))
        return { ok: false, reason: "missing or malformed X-Shopify-Shop-Domain" };
    const eventId = f.eventId && PRINTABLE.test(f.eventId) ? f.eventId : null;
    const apiVersion = f.apiVersion && API_VERSION.test(f.apiVersion) ? f.apiVersion : null;
    let triggeredAt = null;
    if (f.triggeredAt) {
        const d = new Date(f.triggeredAt);
        if (!Number.isNaN(d.getTime()))
            triggeredAt = d;
    }
    return { ok: true, webhookId, eventId, topic, shopDomain, apiVersion, triggeredAt };
}
export const PAYLOAD_SHOP_FIELD = Object.freeze({
    "customers/data_request": "shop_domain",
    "customers/redact": "shop_domain",
    "shop/redact": "shop_domain",
    "app/uninstalled": "myshopify_domain",
    "shop/update": "myshopify_domain",
});
export function payloadShop(topic, body) {
    const field = PAYLOAD_SHOP_FIELD[topic];
    if (!field)
        return undefined;
    let parsed;
    try {
        parsed = JSON.parse(body.toString("utf8"));
    }
    catch {
        return undefined;
    }
    const named = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed[field] : undefined;
    return typeof named === "string" && named.trim() ? named.trim().toLowerCase() : undefined;
}
export function webhookSecrets(env) {
    const all = [env.SHOPIFY_API_SECRET ?? "", ...(env.SHOPIFY_API_SECRET_PREVIOUS ?? "").split(",")].map((s) => s.trim()).filter(Boolean);
    return [...new Set(all)];
}
export function verifyHmac(body, presented, secrets) {
    if (!presented || !secrets.length)
        return false;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(presented))
        return false;
    const given = Buffer.from(presented, "base64");
    if (given.length !== 32)
        return false;
    let ok = false;
    for (const secret of secrets) {
        const expected = createHmac("sha256", secret).update(body).digest();
        if (timingSafeEqual(expected, given))
            ok = true;
    }
    return ok;
}
export function signWebhook(body, secret) {
    return createHmac("sha256", secret).update(body).digest("base64");
}
