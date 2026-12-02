import { intFromEnv } from "../config/env.js";
import { POOL_DEFAULT_MAX } from "../db/database.js";
export const DOOR_RETRY_AFTER_SECONDS = 1;
export const DOOR_STORES_PER_CONNECTION = 8;
export function doorConcurrency(env) {
    const pool = intFromEnv(env, "DB_POOL_MAX", POOL_DEFAULT_MAX, { min: 1, max: 100 });
    return intFromEnv(env, "WEBHOOKS_DOOR_CONCURRENCY", pool * DOOR_STORES_PER_CONNECTION, { min: 1, max: 1000 });
}
export class Admission {
    limit;
    #held = 0;
    constructor(limit) {
        this.limit = limit;
    }
    tryAcquire() {
        if (this.#held >= this.limit)
            return undefined;
        this.#held += 1;
        let released = false;
        return () => {
            if (released)
                return;
            released = true;
            this.#held -= 1;
        };
    }
    held() {
        return this.#held;
    }
}
