import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { parseShop } from "../auth/shop.js";
import { signSessionToken } from "../auth/session-token.js";
export const MIN_OK_SHARE = 0.8;
export const DEFAULT_SAMPLES = 10;
export const MIN_SAMPLES = 5;
export const MAX_SAMPLES = 200;
export const DEFAULT_TIMEOUT_MS = 10_000;
export function minOk(samples) {
    return Math.ceil(samples * MIN_OK_SHARE);
}
export function median(values) {
    if (!values.length)
        return null;
    const s = [...values].sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}
export function percentile(values, p) {
    if (!values.length)
        return null;
    const s = [...values].sort((a, b) => a - b);
    const rank = Math.max(1, Math.ceil((p / 100) * s.length));
    return s[Math.min(rank, s.length) - 1];
}
const round1 = (n) => (n === null ? null : Math.round(n * 10) / 10);
const ratioOf = (p, g) => (p === null || g === null || g === 0 ? null : Math.round((p / g) * 100) / 100);
export function summarise(samples, measured) {
    const okMs = samples.filter((s) => s.ok).map((s) => s.ms);
    const failures = {};
    for (const s of samples)
        if (!s.ok)
            failures[s.code ?? "failed"] = (failures[s.code ?? "failed"] ?? 0) + 1;
    return {
        samples: samples.length,
        ok: okMs.length,
        failed: samples.length - okMs.length,
        failures,
        medianMs: measured ? round1(median(okMs)) : null,
        p95Ms: measured ? round1(percentile(okMs, 95)) : null,
    };
}
export class TimingStopped extends Error {
    name = "TimingStopped";
}
export async function runTiming(cases, opts) {
    const n = opts.samples;
    const say = opts.onProgress ?? (() => { });
    const out = [];
    const pooled = { gadget: [], platform: [] };
    let complete = true;
    let error;
    const empty = (reason, name, g = [], p = [], status = "not measured") => ({
        case: name,
        status,
        reason,
        gadget: summarise(g, false),
        platform: summarise(p, false),
        ratio: { median: null, p95: null },
    });
    for (const c of cases) {
        if (!complete) {
            out.push(empty("the run stopped before this case", c.name));
            continue;
        }
        if (c.skip) {
            out.push(empty(c.skip, c.name, [], [], "skipped"));
            continue;
        }
        const got = { gadget: [], platform: [] };
        let warmup;
        try {
            opts.checkStop?.();
            const wg = await c.gadget();
            opts.checkStop?.();
            const wp = await c.platform();
            warmup = { gadget: wg.ok ? "ok" : (wg.code ?? "failed"), platform: wp.ok ? "ok" : (wp.code ?? "failed") };
            for (let i = 0; i < n; i++) {
                const order = i % 2 === 0 ? ["gadget", "platform"] : ["platform", "gadget"];
                for (const side of order) {
                    opts.checkStop?.();
                    got[side].push(await c[side]());
                }
            }
        }
        catch (e) {
            complete = false;
            error = e.message ?? String(e);
            const partial = empty(`the run stopped in this case: ${error}`, c.name, got.gadget, got.platform);
            if (warmup)
                partial.warmup = warmup;
            out.push(partial);
            continue;
        }
        const need = minOk(n);
        const gOk = got.gadget.filter((s) => s.ok).length;
        const pOk = got.platform.filter((s) => s.ok).length;
        const measured = gOk >= need && pOk >= need;
        const g = summarise(got.gadget, measured);
        const p = summarise(got.platform, measured);
        const r = {
            case: c.name,
            status: measured ? "measured" : "not measured",
            ...(measured ? {} : { reason: `too few successful samples (Gadget ${gOk} of ${n}, Platform ${pOk} of ${n}; each side needs ${need})` }),
            ...(warmup ? { warmup } : {}),
            gadget: g,
            platform: p,
            ratio: { median: ratioOf(p.medianMs, g.medianMs), p95: ratioOf(p.p95Ms, g.p95Ms) },
        };
        out.push(r);
        if (measured) {
            pooled.gadget.push(...got.gadget);
            pooled.platform.push(...got.platform);
        }
        say(`compare: timing: ${c.name}: ${r.status}`);
    }
    const measuredCases = out.filter((c) => c.status === "measured").length;
    const og = summarise(pooled.gadget, measuredCases > 0);
    const op = summarise(pooled.platform, measuredCases > 0);
    return {
        complete,
        ...(error ? { error } : {}),
        samplesPerSide: n,
        cases: out,
        overall: { cases: measuredCases, gadget: og, platform: op, ratio: { median: ratioOf(op.medianMs, og.medianMs), p95: ratioOf(op.p95Ms, og.p95Ms) } },
    };
}
export const MINTED_TOKEN_SECONDS = 60;
export class SessionTokenMinter {
    shop;
    #apiKey;
    #secret;
    #now;
    constructor(opts) {
        const shop = parseShop(opts.shop);
        if (!shop || shop !== opts.shop)
            throw new Error("the Shop to act as must be named exactly, as <name>.myshopify.com");
        if (!opts.apiKey)
            throw new Error("no client id (SHOPIFY_API_KEY)");
        if (!opts.secret)
            throw new Error("no client secret (SHOPIFY_API_SECRET)");
        this.shop = shop;
        this.#apiKey = opts.apiKey;
        this.#secret = opts.secret;
        this.#now = opts.now ?? Date.now;
    }
    mint(shop) {
        if (shop !== this.shop)
            throw new Error("refusing to mint a session token for a Shop that was not named on the command line");
        const t = Math.floor(this.#now() / 1000);
        return signSessionToken({ iss: `https://${shop}/admin`, dest: `https://${shop}`, aud: this.#apiKey, iat: t, nbf: t - 5, exp: t + MINTED_TOKEN_SECONDS, jti: randomUUID() }, this.#secret);
    }
    scrub(text) {
        return scrubSecrets(text, [this.#secret]);
    }
    toJSON() {
        return { shop: this.shop };
    }
    [inspect.custom]() {
        return `SessionTokenMinter { shop: ${this.shop} }`;
    }
}
const JWT = /eyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g;
export function scrubSecrets(text, secrets) {
    let out = text;
    for (const s of secrets)
        if (s && s.length >= 4)
            out = out.split(s).join("<secret>");
    return out.replace(JWT, "<token>");
}
export function platformSampler(o) {
    return async () => {
        const headers = { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${o.token()}` };
        const t0 = performance.now();
        try {
            const res = await o.fetch(o.url, { method: "POST", redirect: "manual", headers, body: o.body, signal: AbortSignal.timeout(o.timeoutMs) });
            const text = await res.text();
            const ms = performance.now() - t0;
            if (res.status < 200 || res.status > 299)
                return { ms, ok: false, code: `http_${res.status}` };
            let body;
            try {
                body = JSON.parse(text);
            }
            catch {
                return { ms, ok: false, code: "no_json" };
            }
            return body && typeof body === "object" && "data" in body ? { ms, ok: true } : { ms, ok: false, code: "no_data" };
        }
        catch (e) {
            return { ms: performance.now() - t0, ok: false, code: failureCode(e) };
        }
    };
}
export function failureCode(e) {
    const name = e?.name;
    return name === "TimeoutError" || name === "AbortError" ? "timeout" : "network";
}
export function platformOrigin(raw) {
    let u;
    try {
        u = new URL(raw);
    }
    catch {
        throw new Error("--platform-url is not a URL");
    }
    const local = u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]";
    if (u.protocol !== "https:" && !(u.protocol === "http:" && local))
        throw new Error("--platform-url must be https (http only for this machine)");
    if (u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== ""))
        throw new Error("--platform-url is the App's origin only (no path, query or login)");
    return u.origin;
}
