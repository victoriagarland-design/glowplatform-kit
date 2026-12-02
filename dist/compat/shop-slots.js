import { intFromEnv } from "../config/env.js";
import { CONNECT_TIMEOUT_MS, POOL_DEFAULT_MAX } from "../db/database.js";
import { errors } from "./errors.js";
export const SHOP_QUEUE_DEFAULT = 32;
export function defaultShopSlots(poolMax) {
    return Math.max(1, Math.floor(poolMax / 2));
}
export function shopSlotsFor(options, env) {
    if (options === false)
        return undefined;
    const poolMax = intFromEnv(env, "DB_POOL_MAX", POOL_DEFAULT_MAX, { min: 1, max: 100 });
    return new ShopSlots({ poolMax, ...options });
}
export class ShopSlots {
    poolMax;
    slots;
    max;
    queue;
    waitMs;
    #shops = new Map();
    #inUse = 0;
    constructor(options) {
        const { poolMax } = options;
        const slots = options.slots ?? defaultShopSlots(poolMax);
        const max = options.max ?? Math.max(slots, poolMax - 1);
        const queue = options.queue ?? SHOP_QUEUE_DEFAULT;
        const waitMs = options.waitMs ?? CONNECT_TIMEOUT_MS;
        for (const [name, n, min] of [
            ["poolMax", poolMax, 1],
            ["slots", slots, 1],
            ["max", max, slots],
            ["queue", queue, 0],
            ["waitMs", waitMs, 0],
        ]) {
            if (!Number.isInteger(n) || n < min)
                throw new Error(`compat shopConcurrency.${name} must be an integer of at least ${min}${name === "max" ? " (slots)" : ""}, got ${n}`);
        }
        this.poolMax = poolMax;
        this.slots = slots;
        this.max = max;
        this.queue = queue;
        this.waitMs = waitMs;
    }
    take(shopId) {
        let state = this.#shops.get(shopId);
        if (!state)
            this.#shops.set(shopId, (state = { busy: 0, waiting: [] }));
        if (!state.waiting.length && this.#may(state))
            return Promise.resolve(this.#grant(shopId, state));
        if (state.waiting.length >= this.queue) {
            return Promise.reject(errors.shopBusy(`this Shop already has ${connections(state.busy)} in use and ${state.waiting.length} more requests waiting for one. Try again shortly.`));
        }
        const s = state;
        return new Promise((resolve, reject) => {
            const grant = (release) => {
                clearTimeout(timer);
                resolve(release);
            };
            const timer = setTimeout(() => {
                const at = s.waiting.indexOf(grant);
                if (at >= 0)
                    s.waiting.splice(at, 1);
                this.#forget(shopId, s);
                this.#wake();
                reject(errors.shopBusy(`this Shop's ${connections(s.busy)} stayed in use for ${this.waitMs}ms. Try again shortly.`));
            }, this.waitMs);
            s.waiting.push(grant);
        });
    }
    usage(shopId) {
        const state = this.#shops.get(shopId);
        return { busy: state?.busy ?? 0, waiting: state?.waiting.length ?? 0 };
    }
    get shops() {
        return this.#shops.size;
    }
    get inUse() {
        return this.#inUse;
    }
    #may(state) {
        if (this.#inUse >= this.poolMax)
            return false;
        if (state.busy < this.slots)
            return true;
        return state.busy < this.max && this.#shops.size === 1 && this.#inUse + 1 < this.poolMax;
    }
    #grant(shopId, state) {
        state.busy++;
        this.#inUse++;
        let done = false;
        return () => {
            if (done)
                return;
            done = true;
            state.busy--;
            this.#inUse--;
            this.#forget(shopId, state);
            this.#wake();
        };
    }
    #wake() {
        for (const [shopId, state] of this.#shops) {
            while (state.waiting.length && this.#may(state))
                state.waiting.shift()(this.#grant(shopId, state));
        }
    }
    #forget(shopId, state) {
        if (state.busy === 0 && !state.waiting.length && this.#shops.get(shopId) === state)
            this.#shops.delete(shopId);
    }
}
function connections(n) {
    return `${n} database ${n === 1 ? "connection" : "connections"}`;
}
export class SlotLease {
    shopId;
    #release;
    #live = true;
    #outer = Promise.resolve();
    #inner = Promise.resolve();
    #active = 0;
    #revoke;
    #revoked = new Promise((resolve) => (this.#revoke = resolve));
    #timer;
    constructor(shopId, release) {
        this.shopId = shopId;
        this.#release = release;
    }
    get live() {
        return this.#live;
    }
    armExpiry(ms) {
        if (!this.#live || this.#timer)
            return;
        this.#timer = setTimeout(() => this.end(), ms);
        this.#timer.unref?.();
    }
    async turn(nested) {
        const prev = nested ? this.#inner : this.#outer;
        let done;
        const next = new Promise((resolve) => (done = resolve));
        if (nested)
            this.#inner = next;
        else
            this.#outer = next;
        await Promise.race([prev, this.#revoked]);
        if (!this.#live) {
            done();
            return undefined;
        }
        this.#active++;
        let handed = false;
        return () => {
            if (handed)
                return;
            handed = true;
            this.#active--;
            done();
            if (!this.#live && this.#active === 0)
                this.#giveBack();
        };
    }
    end() {
        if (!this.#live)
            return;
        this.#live = false;
        clearTimeout(this.#timer);
        this.#revoke();
        if (this.#active === 0)
            this.#giveBack();
    }
    #giveBack() {
        const release = this.#release;
        this.#release = undefined;
        release?.();
    }
}
