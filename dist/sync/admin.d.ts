import type { AdminGraphqlClient } from "../webhooks/subscriptions.js";
/** Codes that end a Shop's run: nothing a retry can change until the merchant reinstalls or reauthorises. */
export declare const STOP_CODES: ReadonlySet<string>;
/**
 * Codes that end the step and run it again later, like a retryable error.
 * `refusal_held`: Shopify refused the Shop terminally while the auth module's
 * circuit breaker was open, so the refusal was not stored; the breaker closes
 * on the next successful token call (or an operator reset), so the Shop may
 * well answer next time.
 */
export declare const LATER_CODES: ReadonlySet<string>;
export type CallResult<T> = {
    ok: true;
    data: T;
}
/** `stop`: the Shop cannot be reached (uninstalled, token dead). `later`: try again in a later step (THROTTLED or unreachable past the retries). */
 | {
    ok: false;
    code: string;
    message: string;
    stop: boolean;
    later: boolean;
};
export interface AdminCallerOptions {
    apiVersion?: string | undefined;
    sleep?: (ms: number) => Promise<void>;
    now?: () => number;
    /**
     * Retries per call for THROTTLED (default 4). A retryable auth error (`busy`,
     * `shopify_unreachable`) is not retried here: the auth module has already
     * retried the connect for up to its `connectRetryMs`, so the step ends and the
     * run continues later with backoff instead of multiplying that wait.
     */
    maxRetries?: number;
    /** The longest single wait (default 30 000 ms); a step that would wait longer gives up and runs later. */
    maxWaitMs?: number;
}
export declare class AdminCaller {
    #private;
    readonly auth: AdminGraphqlClient;
    readonly shop: string;
    readonly opts: AdminCallerOptions;
    calls: number;
    constructor(auth: AdminGraphqlClient, shop: string, opts?: AdminCallerOptions);
    call<T>(query: string, variables: Record<string, unknown>, cost: number): Promise<CallResult<T>>;
}
/**
 * Shopify's error messages as one line for the run's stats and the logs. A
 * message is normally a string, but `errors` can arrive as an object (or a
 * message as one), which `String()` would print as `[object Object]`: those
 * are JSON-encoded instead (a value JSON cannot encode is named by its kind).
 * Redacted like any log line (glow-platform#80) and capped.
 */
export declare function errorsText(messages: readonly unknown[]): string;
