import type { Queryable } from "../db/database.js";
export type HealthCheckResult = {
    /** true = healthy, false = failing (turns /health into 503), null = not configured. */
    ok: boolean | null;
    [detail: string]: unknown;
};
/**
 * What a /health run hands each check. `db` runs on the run's single client
 * (#100): a check that reads the database through it never takes a pool
 * connection of its own. A check that ignores it still works, but uses the pool.
 */
export interface HealthCheckContext {
    readonly db: Queryable;
}
export type HealthCheck = (ctx?: HealthCheckContext) => HealthCheckResult | Promise<HealthCheckResult>;
/** A run's shared client: the checks' context, and what to do with the client when a check times out on it. */
export interface HealthRunSession extends HealthCheckContext {
    /** Called when a check times out: its query is still running on the client, so the client must go. */
    abandon?(reason: Error): void;
}
/** Slots that exist from day one so the /health shape is stable; each reports "not configured" until its module registers. */
export declare const HEALTH_SLOTS: readonly ["inboxLag", "dlq", "scheduleFreshness"];
export type HealthSlot = (typeof HEALTH_SLOTS)[number];
/**
 * What a public /health says when a check throws or times out. The cause (a pg
 * error names host:port or a role) is passed to `run`'s `onFailure` and logged,
 * never served: /health is unauthenticated.
 */
export declare const CHECK_FAILED = "check failed";
export declare const CHECK_TIMED_OUT = "check timed out";
export declare class HealthRegistry {
    #private;
    constructor();
    /**
     * Add a check. A slot (inboxLag, dlq, scheduleFreshness) can be filled once;
     * any other name must be new.
     */
    register(name: string, check: HealthCheck): void;
    names(): string[];
    /**
     * Run every check, one after another (#100: concurrently, a public /health
     * took a pool connection per check). Each gets `timeoutMs`. A throw or a
     * timeout reads as ok:false with a fixed `error` string; the real cause goes
     * to `onFailure` for the log. A timeout also abandons the session's client,
     * since the timed-out query is still running on it; later checks in the run
     * then fail fast rather than wait on it.
     */
    run(timeoutMs: number, onFailure?: (name: string, error: unknown) => void, session?: HealthRunSession): Promise<Record<string, HealthCheckResult>>;
}
