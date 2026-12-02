import { createHmac, timingSafeEqual } from "node:crypto";
import { SessionTokenError } from "./errors.js";
import { parseShop } from "./shop.js";
export const DEFAULT_CLOCK_SKEW_SECONDS = 5;
const MAX_TOKEN_LENGTH = 4096;
const B64URL = /^[A-Za-z0-9_-]*$/;
function decodeJson(part, what) {
    if (!B64URL.test(part))
        throw new SessionTokenError("malformed", `${what} is not base64url`);
    let value;
    try {
        value = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    }
    catch {
        throw new SessionTokenError("malformed", `${what} is not JSON`);
    }
    if (!value || typeof value !== "object" || Array.isArray(value))
        throw new SessionTokenError("malformed", `${what} is not an object`);
    return value;
}
function hostOf(url) {
    if (typeof url !== "string")
        return null;
    try {
        const u = new URL(url);
        return u.protocol === "https:" ? u.hostname.toLowerCase() : null;
    }
    catch {
        return null;
    }
}
export function verifySessionToken(token, opts) {
    if (!opts.apiKey)
        throw new Error("verifySessionToken: apiKey is required");
    const secrets = (typeof opts.apiSecret === "string" ? [opts.apiSecret] : [...opts.apiSecret]).filter(Boolean);
    if (!secrets.length)
        throw new Error("verifySessionToken: apiSecret is required");
    if (!token)
        throw new SessionTokenError("missing", "no token");
    if (token.length > MAX_TOKEN_LENGTH)
        throw new SessionTokenError("malformed", "too long");
    const parts = token.split(".");
    if (parts.length !== 3)
        throw new SessionTokenError("malformed", "not a JWS compact token");
    const [h, p, s] = parts;
    const header = decodeJson(h, "header");
    if (header.alg !== "HS256")
        throw new SessionTokenError("alg", `algorithm ${JSON.stringify(header.alg)} is not HS256`);
    if (header.crit !== undefined)
        throw new SessionTokenError("malformed", "crit header is not supported");
    if (!s || !B64URL.test(s))
        throw new SessionTokenError("signature", "missing signature");
    const presented = Buffer.from(s, "base64url");
    const signed = `${h}.${p}`;
    const good = secrets.some((secret) => {
        const expected = createHmac("sha256", secret).update(signed).digest();
        return expected.length === presented.length && timingSafeEqual(expected, presented);
    });
    if (!good)
        throw new SessionTokenError("signature", "bad signature");
    const claims = decodeJson(p, "payload");
    const now = (opts.now ?? Date.now()) / 1000;
    const skew = opts.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS;
    if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp))
        throw new SessionTokenError("malformed", "exp is missing");
    if (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf))
        throw new SessionTokenError("malformed", "nbf is missing");
    if (now >= claims.exp + skew)
        throw new SessionTokenError("expired", "expired");
    if (now < claims.nbf - skew)
        throw new SessionTokenError("not_yet_valid", "not valid yet");
    if (claims.aud !== opts.apiKey)
        throw new SessionTokenError("audience", "issued for another app");
    const destHost = hostOf(claims.dest);
    const shop = parseShop(destHost);
    if (!shop || destHost !== shop)
        throw new SessionTokenError("destination", "dest is not a myshopify.com shop");
    if (hostOf(claims.iss) !== shop)
        throw new SessionTokenError("issuer", "iss and dest name different shops");
    return {
        shop,
        ...(typeof claims.sub === "string" ? { userId: claims.sub } : {}),
        ...(typeof claims.sid === "string" ? { sessionId: claims.sid } : {}),
        claims: claims,
    };
}
export function bearerToken(header) {
    const v = Array.isArray(header) ? header[0] : header;
    const m = /^Bearer\s+(\S+)\s*$/i.exec(v ?? "");
    return m ? m[1] : null;
}
export function signSessionToken(claims, secret, header = { alg: "HS256", typ: "JWT" }) {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    const signed = `${enc(header)}.${enc(claims)}`;
    return `${signed}.${createHmac("sha256", secret).update(signed).digest("base64url")}`;
}
