export const TERMINAL_CODES = new Set(["reauth_required", "shop_unavailable"]);
const RETRYABLE_CODES = new Set(["busy", "shopify_unreachable"]);
export class ShopifyAuthError extends Error {
    code;
    shop;
    shopifyStatus;
    shopifyError;
    retryAfterMs;
    retryable;
    terminal;
    constructor(code, shop, message, extra = {}) {
        super(`${shop}: ${message}`);
        this.name = "ShopifyAuthError";
        this.code = code;
        this.shop = shop;
        if (extra.shopifyStatus !== undefined)
            this.shopifyStatus = extra.shopifyStatus;
        if (extra.shopifyError !== undefined)
            this.shopifyError = extra.shopifyError;
        if (extra.retryAfterMs !== undefined)
            this.retryAfterMs = extra.retryAfterMs;
        this.retryable = RETRYABLE_CODES.has(code);
        this.terminal = TERMINAL_CODES.has(code);
    }
}
export class SessionTokenError extends Error {
    reason;
    constructor(reason, message) {
        super(`session token refused: ${message}`);
        this.name = "SessionTokenError";
        this.reason = reason;
    }
}
export class TokenKeyError extends Error {
    constructor(message) {
        super(message);
        this.name = "TokenKeyError";
    }
}
export class AuthSchemaError extends Error {
    missing;
    constructor(missing, cause) {
        const why = cause ? `; applying AUTH_SCHEMA_SQL as this role failed: ${cause?.message ?? cause}` : "";
        super(`the auth tables lack ${missing.join(", ")}: apply AUTH_SCHEMA_SQL as the owner role before this release${why}`, cause ? { cause } : undefined);
        this.missing = missing;
        this.name = "AuthSchemaError";
    }
}
export function scrub(text, secrets, max = 200) {
    let out = text;
    for (const s of secrets)
        if (s && s.length >= 6)
            out = out.split(s).join("[redacted]");
    out = out.replace(/shp(?:at|ca|pa|rt|ss|ua)_[A-Za-z0-9_-]+/g, "[redacted]");
    return out.length > max ? `${out.slice(0, max)}…` : out;
}
