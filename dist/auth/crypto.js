import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { TokenKeyError } from "./errors.js";
export const TOKEN_KEYS_ENV = "KIT_TOKEN_KEYS";
const KID = /^[A-Za-z0-9_-]{1,32}$/;
const KEY_B64 = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const VERSION = "v1";
export function parseKeyring(raw) {
    if (!raw?.trim())
        throw new TokenKeyError(`${TOKEN_KEYS_ENV} is not set`);
    const keys = new Map();
    const entries = raw.split(",").map((e) => e.trim()).filter(Boolean);
    entries.forEach((entry, i) => {
        const at = entry.indexOf(":");
        const kid = at > 0 ? entry.slice(0, at) : "";
        if (!KID.test(kid))
            throw new TokenKeyError(`${TOKEN_KEYS_ENV} entry ${i + 1} must be <kid>:<base64 key> with a kid of [A-Za-z0-9_-]{1,32}`);
        if (keys.has(kid))
            throw new TokenKeyError(`${TOKEN_KEYS_ENV} lists key id ${kid} twice`);
        const text = entry.slice(at + 1);
        const key = Buffer.from(text, "base64");
        if (!KEY_B64.test(text) || key.length !== 32) {
            throw new TokenKeyError(`${TOKEN_KEYS_ENV} key ${kid} must be 32 bytes in standard base64 (44 characters), got ${KEY_B64.test(text) ? key.length : "a malformed value"}`);
        }
        keys.set(kid, key);
    });
    if (!keys.size)
        throw new TokenKeyError(`${TOKEN_KEYS_ENV} holds no key`);
    const activeKid = entries[0].slice(0, entries[0].indexOf(":"));
    const split = (ct) => {
        const parts = ct.split(".");
        if (parts.length !== 4 || parts[0] !== VERSION)
            throw new TokenKeyError("not a v1 token ciphertext");
        return parts;
    };
    return {
        activeKid,
        kids: [...keys.keys()],
        encrypt(plaintext, aad) {
            const iv = randomBytes(12);
            const cipher = createCipheriv("aes-256-gcm", keys.get(activeKid), iv);
            cipher.setAAD(Buffer.from(aad, "utf8"));
            const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final(), cipher.getAuthTag()]);
            return [VERSION, activeKid, iv.toString("base64url"), body.toString("base64url")].join(".");
        },
        decrypt(ciphertext, aad) {
            const [, kid, ivPart, bodyPart] = split(ciphertext);
            const key = keys.get(kid);
            if (!key)
                throw new TokenKeyError(`token ciphertext uses key ${kid}, which ${TOKEN_KEYS_ENV} does not hold`);
            const iv = Buffer.from(ivPart, "base64url");
            const body = Buffer.from(bodyPart, "base64url");
            if (iv.length !== 12 || body.length < 17)
                throw new TokenKeyError("token ciphertext is truncated");
            const decipher = createDecipheriv("aes-256-gcm", key, iv);
            decipher.setAAD(Buffer.from(aad, "utf8"));
            decipher.setAuthTag(body.subarray(body.length - 16));
            try {
                return Buffer.concat([decipher.update(body.subarray(0, body.length - 16)), decipher.final()]).toString("utf8");
            }
            catch {
                throw new TokenKeyError(`token ciphertext failed authentication (key ${kid}): wrong key, or moved to another shop or field`);
            }
        },
        kidOf: (ciphertext) => split(ciphertext)[1],
    };
}
export function generateKeyEntry(kid) {
    if (!KID.test(kid))
        throw new TokenKeyError(`kid must match ${KID}`);
    return `${kid}:${randomBytes(32).toString("base64")}`;
}
export function tokenAad(clientId, shop, field) {
    return `glow-kit/shopify-token/v1|${clientId}|${shop}|${field}`;
}
