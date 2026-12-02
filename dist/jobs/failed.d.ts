import type { Queryable } from "../db/database.js";
import type { HealthCheckResult } from "../health/registry.js";
/** The window /health's `failedLast24h` and the "new failed jobs" status count. */
export declare const FAILED_RECENT_WINDOW_HOURS = 24;
export declare const FAILED_LIST_LIMIT = 100;
export declare const FAILED_LIST_MAX = 1000;
/** `failedJobs` when the jobs schema is not there: ok:null, since an App with no jobs has none failed. */
export declare const FAILED_SCHEMA_MISSING = "jobs schema not migrated";
export declare const FAILED_UNREADABLE = "jobs schema not readable";
export interface FailedJob {
    id: string;
    /** pg-boss's queue name (`app.default`, `kit.sync…`). */
    queue: string;
    /** The action it ran (`global:sendDigest`, `model:widget.update`), or the queue when the payload has none. */
    action: string;
    /** When it failed for good (ISO). */
    failedAt: string;
    /** How many times it ran. */
    attempts: number;
    /** Its stored error, on one line and at most 200 characters; empty when it stored none. */
    message: string;
}
export interface FailedQuery {
    /** A pg-boss queue (`app.default`), or a Gadget queue name (`default`), which means `app.<name>`. */
    queue?: string;
    /** Job ids; with them, only those jobs. */
    ids?: readonly string[];
    limit?: number;
}
/** A queue as the CLI takes it: pg-boss's name as is, a bare Gadget name as the App's. */
export declare function queueName(queue: string): string;
export declare function checkLimit(limit: number | undefined): number;
/** Failed jobs, oldest failure first, at most `limit`; and how many match in all. */
export declare function listFailed(db: Queryable, schema: string, excluded: readonly string[], q?: FailedQuery): Promise<{
    jobs: FailedJob[];
    matched: number;
}>;
/** The /health `failedJobs` check. /health is public: numbers and fixed strings only. */
export declare function failedJobsHealth(db: Queryable, schema: string, excluded: readonly string[], now: number, onError: (error: unknown) => void): Promise<HealthCheckResult>;
