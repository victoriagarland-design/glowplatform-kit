import { ShopifyAuthError } from "./errors.js";
export const DEFAULT_BREAKER_FAILURES = 5;
export const DEFAULT_BREAKER_COOLDOWN_MS = 30_000;
export const DEFAULT_ADMIN_MAX_WAIT_MS = 5_000;
export const DEFAULT_RETRY_AFTER_MS = 2_000;
export const MAX_RETRY_AFTER_MS = 60_000;
const MAX_SHOPS = 10_000;
export class AdminGuard {
    now;
    sleep;
    #shops = new Map();
    #failures;
    #cooldown;
    #maxWait;
    constructor(opts, now, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
        this.now = now;
        this.sleep = sleep;
        this.#failures = Math.max(0, Math.floor(opts.breakerFailures ?? DEFAULT_BREAKER_FAILURES));
        this.#cooldown = Math.max(0, opts.breakerCooldownMs ?? DEFAULT_BREAKER_COOLDOWN_MS);
        this.#maxWait = Math.max(0, opts.maxWaitMs ?? DEFAULT_ADMIN_MAX_WAIT_MS);
    }
    #state(shop) {
        let s = this.#shops.get(shop);
        if (!s) {
            if (this.#shops.size >= MAX_SHOPS)
                this.#shops.delete(this.#shops.keys().next().value);
            s = { blockedUntil: 0, bucket: null, failures: 0, openUntil: 0, trial: false };
            this.#shops.set(shop, s);
        }
        return s;
    }
    async admit(shop, cost) {
        const s = this.#state(shop);
        let costWaited = false;
        for (;;) {
            const now = this.now();
            if (s.openUntil) {
                if (now < s.openUntil || s.trial) {
                    const wait = s.trial ? this.#cooldown : s.openUntil - now;
                    throw new ShopifyAuthError("shopify_unreachable", shop, `Admin API breaker open for this Shop after ${s.failures} consecutive failures; not calling Shopify for ${Math.ceil(wait / 1000)} s`, { retryAfterMs: Math.max(1, wait) });
                }
                s.trial = true;
                return { shop, trial: true };
            }
            if (now < s.blockedUntil) {
                const wait = s.blockedUntil - now;
                if (wait > this.#maxWait) {
                    throw new ShopifyAuthError("shopify_unreachable", shop, `Admin API asked us to wait ${Math.ceil(wait / 1000)} s (Retry-After); not calling Shopify until then`, { retryAfterMs: wait });
                }
                await this.sleep(wait);
                continue;
            }
            const b = s.bucket;
            if (!costWaited && cost && cost > 0 && b && b.rate > 0) {
                const available = Math.min(b.max, b.available + ((now - b.at) / 1000) * b.rate);
                if (available < cost) {
                    costWaited = true;
                    await this.sleep(Math.min(this.#maxWait, Math.ceil(((cost - available) / b.rate) * 1000)));
                    continue;
                }
            }
            return { shop, trial: false };
        }
    }
    answered(a, extensions) {
        const s = this.#state(a.shop);
        s.failures = 0;
        s.openUntil = 0;
        s.trial = false;
        const ts = extensions?.cost?.throttleStatus;
        if (ts && typeof ts.currentlyAvailable === "number" && typeof ts.restoreRate === "number") {
            const max = typeof ts.maximumAvailable === "number" ? ts.maximumAvailable : Infinity;
            s.bucket = { available: ts.currentlyAvailable, max, rate: ts.restoreRate, at: this.now() };
        }
    }
    throttled(a, retryAfter) {
        const wait = parseRetryAfter(retryAfter, this.now());
        this.answered(a);
        const s = this.#state(a.shop);
        s.blockedUntil = Math.max(s.blockedUntil, this.now() + wait);
        return wait;
    }
    failed(a) {
        const s = this.#state(a.shop);
        s.failures++;
        s.trial = false;
        if (this.#failures > 0 && (a.trial || s.failures >= this.#failures))
            s.openUntil = this.now() + this.#cooldown;
    }
    release(a) {
        if (a.trial)
            this.#state(a.shop).trial = false;
    }
    mayWait(ms) {
        return ms <= this.#maxWait;
    }
}
export function parseRetryAfter(value, now) {
    const v = value?.trim();
    let ms = NaN;
    if (v) {
        if (/^\d+(\.\d+)?$/.test(v))
            ms = Math.ceil(Number(v) * 1000);
        else {
            const at = Date.parse(v);
            if (!Number.isNaN(at))
                ms = Math.max(0, at - now);
        }
    }
    if (!Number.isFinite(ms))
        ms = DEFAULT_RETRY_AFTER_MS;
    return Math.min(MAX_RETRY_AFTER_MS, ms);
}
