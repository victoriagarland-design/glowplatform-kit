import { ShopifyAuthError } from "./errors.js";
export const DEFAULT_TOKEN_BREAKER_FAILURES = 5;
export const DEFAULT_TOKEN_BREAKER_COOLDOWN_MS = 30_000;
export const DEFAULT_REFRESH_COOLDOWN_MS = 15_000;
const MAX_SHOPS = 10_000;
export class TokenGuard {
    now;
    #cooling = new Map();
    #failures;
    #cooldown;
    #refreshCooldown;
    #failedShops = new Set();
    #openUntil = 0;
    #trial = false;
    constructor(opts, now) {
        this.now = now;
        this.#failures = Math.max(0, Math.floor(opts.breakerFailures ?? DEFAULT_TOKEN_BREAKER_FAILURES));
        this.#cooldown = Math.max(0, opts.breakerCooldownMs ?? DEFAULT_TOKEN_BREAKER_COOLDOWN_MS);
        this.#refreshCooldown = Math.max(0, opts.refreshCooldownMs ?? DEFAULT_REFRESH_COOLDOWN_MS);
    }
    coolingFor(shop) {
        const until = this.#cooling.get(shop);
        if (until === undefined)
            return 0;
        const left = until - this.now();
        if (left > 0)
            return left;
        this.#cooling.delete(shop);
        return 0;
    }
    refreshFailed(shop) {
        if (!this.#refreshCooldown)
            return;
        this.#cooling.delete(shop);
        if (this.#cooling.size >= MAX_SHOPS)
            this.#cooling.delete(this.#cooling.keys().next().value);
        this.#cooling.set(shop, this.now() + this.#refreshCooldown);
    }
    refreshSucceeded(shop) {
        this.#cooling.delete(shop);
    }
    admit(shop) {
        if (this.#openUntil) {
            const now = this.now();
            if (now < this.#openUntil || this.#trial) {
                const wait = this.#trial ? this.#cooldown : this.#openUntil - now;
                throw new ShopifyAuthError("shopify_unreachable", shop, `Shopify's token endpoint failed for ${this.#failedShops.size} shops in a row; not calling it for ${Math.ceil(wait / 1000)} s`, { retryAfterMs: Math.max(1, wait) });
            }
            this.#trial = true;
            return { shop, trial: true };
        }
        return { shop, trial: false };
    }
    report(a, error) {
        if (a.trial)
            this.#trial = false;
        if (!error || !endpointFailed(error)) {
            this.#failedShops.clear();
            this.#openUntil = 0;
            return;
        }
        if (this.#failures === 0)
            return;
        if (this.#failedShops.size < this.#failures)
            this.#failedShops.add(a.shop);
        if (a.trial || this.#failedShops.size >= this.#failures)
            this.#openUntil = this.now() + this.#cooldown;
    }
    release(a) {
        if (a.trial)
            this.#trial = false;
    }
    state() {
        const open = this.#openUntil > 0;
        return { open, shops: this.#failedShops.size, openUntil: open ? this.#openUntil : null };
    }
}
export function endpointFailed(error) {
    if (error.code === "invalid_response")
        return true;
    return error.code === "shopify_unreachable" && error.shopifyStatus !== 429;
}
