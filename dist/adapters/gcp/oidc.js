import { createPublicKey, verify } from "node:crypto";
export const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export const GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
const SKEW_S = 60;
const MAX_CACHE_MS = 24 * 3_600_000;
const MIN_REFETCH_MS = 30_000;
export const STALE_KEY_GRACE_MS = 24 * 3_600_000;
export class GoogleIdTokenVerifier {
    deps;
    #keys = new Map();
    #expiresAt = 0;
    #fetchedAt = -Infinity;
    #fetching;
    #failure;
    #retryAt = -Infinity;
    constructor(deps = {}) {
        this.deps = deps;
    }
    #now() {
        return this.deps.now?.() ?? Date.now();
    }
    async #refresh() {
        this.#fetching ??= (async () => {
            try {
                const res = await (this.deps.fetch ?? fetch)(this.deps.certsUrl ?? GOOGLE_CERTS_URL, { signal: AbortSignal.timeout(5_000) });
                if (!res.ok)
                    throw new Error(`Google certs: HTTP ${res.status}`);
                const body = (await res.json());
                const keys = new Map();
                for (const jwk of body.keys ?? []) {
                    if (jwk.kid && jwk.kty === "RSA")
                        keys.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
                }
                const maxAge = Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 3600);
                this.#keys = keys;
                this.#fetchedAt = this.#now();
                this.#expiresAt = this.#fetchedAt + Math.min(maxAge * 1000, MAX_CACHE_MS);
            }
            finally {
                this.#fetching = undefined;
            }
        })();
        return this.#fetching;
    }
    async #key(kid) {
        const now = this.#now();
        if (now >= this.#expiresAt || (!this.#keys.has(kid) && now - this.#fetchedAt > MIN_REFETCH_MS)) {
            if (now >= this.#retryAt) {
                try {
                    await this.#refresh();
                    this.#failure = undefined;
                }
                catch (error) {
                    this.#failure = error instanceof Error ? error : new Error(String(error));
                    this.#retryAt = now + MIN_REFETCH_MS;
                }
            }
            if (this.#failure) {
                if (this.#keys.has(kid) && now < this.#expiresAt + STALE_KEY_GRACE_MS)
                    return this.#keys.get(kid);
                throw this.#failure;
            }
        }
        return this.#keys.get(kid);
    }
    async verify(token, expect) {
        const parts = token.split(".");
        if (parts.length !== 3)
            return { ok: false, reason: "not a JWT" };
        const [h, p, s] = parts;
        let header;
        let claims;
        try {
            header = JSON.parse(Buffer.from(h, "base64url").toString("utf8"));
            claims = JSON.parse(Buffer.from(p, "base64url").toString("utf8"));
        }
        catch {
            return { ok: false, reason: "malformed JWT" };
        }
        if (header.alg !== "RS256" || !header.kid)
            return { ok: false, reason: `unsupported JWT alg ${header.alg}` };
        let key;
        try {
            key = await this.#key(header.kid);
        }
        catch (error) {
            return { ok: false, reason: `cannot fetch Google's keys: ${error.message}`, unavailable: true };
        }
        if (!key)
            return { ok: false, reason: "unknown signing key" };
        if (!verify("RSA-SHA256", Buffer.from(`${h}.${p}`), key, Buffer.from(s, "base64url")))
            return { ok: false, reason: "bad signature" };
        const now = Math.floor(this.#now() / 1000);
        if (!claims.iss || !GOOGLE_ISSUERS.includes(claims.iss))
            return { ok: false, reason: "wrong issuer" };
        const auds = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
        if (!auds.includes(expect.audience))
            return { ok: false, reason: "wrong audience" };
        if (typeof claims.exp !== "number" || claims.exp + SKEW_S < now)
            return { ok: false, reason: "token expired" };
        if (typeof claims.iat === "number" && claims.iat - SKEW_S > now)
            return { ok: false, reason: "token issued in the future" };
        if (claims.email !== expect.email)
            return { ok: false, reason: "wrong service account" };
        if (claims.email_verified !== true && claims.email_verified !== "true")
            return { ok: false, reason: "email not verified" };
        return { ok: true, email: claims.email };
    }
}
