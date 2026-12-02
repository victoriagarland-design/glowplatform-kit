import type pg from "pg";
import type { Queryable } from "../db/database.js";
/** Server-side cap on each /health statement. Below HEALTH_TIMEOUT_MS, so a merely slow query fails on the server and keeps its client. */
export declare const HEALTH_STATEMENT_TIMEOUT_MS = 2000;
export interface HealthSession {
    /** Time to acquire the client, set the timeout and run `select 1`: /health's `db.latencyMs`. */
    readonly latencyMs: number;
    /** Runs on the session's client; rejects at once after `abandon`. */
    readonly db: Queryable;
    /** Destroy the client (it is stuck or broken). Idempotent. */
    abandon(reason: Error): void;
    /**
     * Destroy the client only if a query is running on it: a check that timed
     * out without touching the database leaves the client to the checks after it.
     */
    abandonIfBusy(reason: Error): void;
    /** Reset the timeout and hand the client back, or destroy it if that does not work within the time allowed. */
    close(): Promise<void>;
}
export declare function openHealthSession(connect: () => Promise<pg.PoolClient>, opts: {
    timeoutMs: number;
    statementTimeoutMs?: number;
}): Promise<HealthSession>;
