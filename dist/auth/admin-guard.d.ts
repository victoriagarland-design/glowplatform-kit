export interface AdminGuardOptions {
    /** Consecutive failures that open a Shop's breaker (default 5; 0: no breaker). */
    breakerFailures?: number;
    /** How long an open breaker fails calls before it lets a trial through (default 30 000 ms). */
    breakerCooldownMs?: number;
    /** The longest a call waits for a Retry-After or for the cost bucket (default 5 000 ms). */
    maxWaitMs?: number;
}
export declare const DEFAULT_BREAKER_FAILURES = 5;
export declare const DEFAULT_BREAKER_COOLDOWN_MS = 30000;
export declare const DEFAULT_ADMIN_MAX_WAIT_MS = 5000;
/** A 429 without a usable Retry-After waits this long (Shopify's REST answers send 2.0). */
export declare const DEFAULT_RETRY_AFTER_MS = 2000;
export declare const MAX_RETRY_AFTER_MS = 60000;
/** A ticket from `admit`: report the outcome with it, and `release` it whatever happened. */
export interface Admission {
    readonly shop: string;
    readonly trial: boolean;
}
export declare class AdminGuard {
    #private;
    readonly now: () => number;
    readonly sleep: (ms: number) => Promise<void>;
    constructor(opts: AdminGuardOptions, now: () => number, sleep?: (ms: number) => Promise<void>);
    /**
     * Wait until a request to `shop` may be sent, or throw `shopify_unreachable`
     * when its breaker is open or its Retry-After is further off than `maxWaitMs`.
     */
    admit(shop: string, cost?: number): Promise<Admission>;
    /** Shopify answered (any 2xx JSON or 4xx): the Shop is reachable. `extensions` carries the cost bucket, when there is one. */
    answered(a: Admission, extensions?: unknown): void;
    /** Shopify answered 429: reachable, but no request before Retry-After. Returns the wait in ms. */
    throttled(a: Admission, retryAfter: string | null): number;
    /** No usable answer (network error, timeout, 5xx, a body that is not JSON). */
    failed(a: Admission): void;
    /** The call ended without reporting (an error of ours): let the next call be the trial. */
    release(a: Admission): void;
    /** Whether a 429 that asked for `ms` may be waited out in this call. */
    mayWait(ms: number): boolean;
}
/** Retry-After as milliseconds from `now`: delta-seconds (fractional allowed) or an HTTP date, capped; a missing or bad header is DEFAULT_RETRY_AFTER_MS. */
export declare function parseRetryAfter(value: string | null | undefined, now: number): number;
