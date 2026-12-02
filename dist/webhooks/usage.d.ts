import type { Logger } from "pino";
import type { Queryable } from "../db/database.js";
export declare const USAGE_FLUSH_MS = 1000;
/**
 * Whether a failed write certainly wrote nothing, so the same counts are safe to write again. An allowlist: any
 * other failure (class 08 connection exceptions, among them 08007 transaction_resolution_unknown; 40003
 * statement_completion_unknown; 57P01/57P02 shutdowns; XX internal errors; a reset socket; a client-side timeout)
 * may have committed with its answer lost, and the batch is dropped rather than counted twice.
 */
export declare function wroteNothing(error: unknown): boolean;
/** Write every live meter's pending counts now. For a test or a script that reads `kit.usage_daily` and needs it exact. */
export declare function flushUsageCounts(): Promise<void>;
export interface UsageMeterDeps {
    db: Pick<Queryable, "query">;
    logger?: Logger | undefined;
    now: () => number;
    flushMs: number;
}
export declare class UsageMeter {
    #private;
    readonly deps: UsageMeterDeps;
    constructor(deps: UsageMeterDeps);
    /** Count one stored webhook for `shopDomain` on the UTC day of `storedAt`. Synchronous: nothing waits on the database. */
    add(shopDomain: string, storedAt: number): void;
    /** Counted webhooks not yet written. */
    pendingEvents(): number;
    /** Write the sums. One write at a time; a failure keeps them for the next. */
    flush(): Promise<void>;
    close(): Promise<void>;
}
