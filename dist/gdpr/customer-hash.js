import { createHmac } from "node:crypto";
const LABEL = "glow-kit gdpr customer hash v1";
export function customerHashKeys(secrets) {
    return secrets
        .filter((s) => s.length > 0)
        .map((secret) => {
        const key = createHmac("sha256", secret).update(LABEL).digest();
        return { kid: createHmac("sha256", key).update("kid").digest("hex").slice(0, 16), key };
    });
}
export function hashCustomerValue(key, kind, value) {
    const v = kind === "email" ? value.trim().toLowerCase() : value.trim();
    return createHmac("sha256", key).update(`${kind}\u0000${v}`).digest("base64url");
}
export function customerHashes(keys, who) {
    const k = keys[0];
    if (!k)
        return null;
    return {
        v: 1,
        kid: k.kid,
        email: who.email ? hashCustomerValue(k.key, "email", who.email) : null,
        phone: who.phone ? hashCustomerValue(k.key, "phone", who.phone) : null,
    };
}
export function storedCustomerHashes(customer) {
    const h = customer?.hash;
    if (!h || h.v !== 1 || typeof h.kid !== "string")
        return null;
    const s = (v) => (typeof v === "string" && v ? v : null);
    return { v: 1, kid: h.kid, email: s(h.email), phone: s(h.phone) };
}
