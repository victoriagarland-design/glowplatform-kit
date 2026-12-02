import type { Env } from "../host/types.js";
export interface ShopConcurrencyOptions {
    /** Admission slots a Shop may take at once, subject to pool availability (default max(1, floor(DB_POOL_MAX / 2))). */
    slots?: number;
    /** The most a Shop may hold by borrowing past `slots` while the pool has room (default DB_POOL_MAX − 1, at least `slots`). */
    max?: number;
    /** Checkouts one Shop may have waiting for a slot; one more is refused at once (default 32). */
    queue?: number;
    /** How long a checkout waits for its Shop's slot before it is refused (default 5000 ms, the pool's connect wait). */
    waitMs?: number;
}
export declare const SHOP_QUEUE_DEFAULT = 32;
/** Half the pool, at least 1: a Shop's share. A pool of 1 cannot be shared. */
export declare function defaultShopSlots(poolMax: number): number;
/** compat's slots for this process's pool (DB_POOL_MAX, as src/db reads it), or none when the option is `false`. */
export declare function shopSlotsFor(options: ShopConcurrencyOptions | false | undefined, env: Env): ShopSlots | undefined;
export declare class ShopSlots {
    #private;
    readonly poolMax: number;
    readonly slots: number;
    readonly max: number;
    readonly queue: number;
    readonly waitMs: number;
    constructor(options: ShopConcurrencyOptions & {
        poolMax: number;
    });
    /**
     * Resolves with a release function once `shopId` has a slot. Throws
     * GGT_TOO_MANY_REQUESTS when the Shop's queue is full, or no slot came free
     * within `waitMs`.
     */
    take(shopId: string): Promise<() => void>;
    /** Slots in use and checkouts waiting, for one Shop (tests and diagnostics). */
    usage(shopId: string): {
        busy: number;
        waiting: number;
    };
    /** Shops with a slot in use or a checkout waiting. */
    get shops(): number;
    /** Slots in use, all Shops. */
    get inUse(): number;
}
/**
 * A slot kept by one call past its transaction, for the hooks that run after
 * it. The hooks' database work takes `turn`s on it instead of slots: one at a
 * time on `outer`, plus one at a time on `inner` for work started while the
 * caller already occupies the lease (a rollback hook of a savepoint, running
 * inside the transaction's own body). The admission slot count never changes.
 * Runner-only nested work can hold the creator's body connection plus an
 * outer and an inner turn: up to three connections for one lease. This is
 * an admission bound, not a bound on every checked-out connection.
 */
export declare class SlotLease {
    #private;
    readonly shopId: string;
    constructor(shopId: string, release: () => void);
    get live(): boolean;
    /** Give the slot back after `ms` even if the hooks have not finished (a hung hook must not hold it for ever). */
    armExpiry(ms: number): void;
    /**
     * Wait for this lease's connection (`nested`: the caller already occupies it).
     * Resolves with the function that hands it on, or undefined when the lease
     * ended while waiting (the caller then takes an ordinary slot).
     */
    turn(nested: boolean): Promise<(() => void) | undefined>;
    /** End the lease: no more turns. The slot goes back now, or when the last turn still running is handed on (once). */
    end(): void;
}
