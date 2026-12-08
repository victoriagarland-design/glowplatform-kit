import { PgBoss } from "pg-boss";
import type { Logger } from "pino";
import type { KitApi } from "../app/types.js";
import { type Database, type Queryable } from "../db/database.js";
import type { HealthCheckResult } from "../health/registry.js";
import type { Env } from "../host/types.js";
import { type JobData } from "./enqueue.js";
import { type FailedJob, type FailedQuery } from "./failed.js";
import { Scheduler, type ScheduleFiring } from "./scheduler.js";
import { type EnqueueOptions, type EnqueueResult, type EnqueueTarget, type JobHandler, type JobsMode, type JobsOptions, type KitEnqueueConnection, type ScheduleEntry, type ShopJobRow, type ShopJobRunner } from "./types.js";
/** A pool or transaction to read a Shop's jobs through (EnqueueConnection.db's shape). */
type RowsDb = NonNullable<KitEnqueueConnection["db"]>;
export declare const JOBS_ENV: {
    readonly JOBS_MODE: "inprocess (default) | worker | tick | none. `glow-kit worker` always runs as worker.";
    readonly JOBS_CONCURRENCY: "Jobs one process runs at once (default DB_POOL_MAX − 2 in inprocess and tick, DB_POOL_MAX − 1 in worker; above that, set or defaulted, the process refuses to start).";
    readonly JOBS_WEBHOOK_RESERVE: "1 (default) | 0: with JOBS_CONCURRENCY of 2 or more, one slot only webhook jobs may use, so App and sync jobs cannot take them all. 0 for a service with no webhooks.";
    readonly JOBS_WEBHOOK_SHOP_CONCURRENCY: "Unordered webhook jobs of one Shop that run at once, counted across every process (default 2), so one Shop's bulk edit cannot hold every slot.";
    readonly JOBS_POLL_MS: "How often an idle inprocess/worker loop looks for jobs (default 1000 inprocess, 500 worker).";
    readonly JOBS_SCHEDULE_POLL_MS: "How often inprocess/worker evaluate schedules (default 10000).";
    readonly JOBS_TICK_BUDGET_MS: "tick: stop starting jobs after this long, then wait for those running (default 40000).";
    readonly JOBS_TICK_WAIT_MS: "tick: after the budget, answer once running jobs finish or this long has passed (default 60000).";
    readonly JOBS_SCHEDULES: "on (default) | off: off loads no schedules (a dev environment that should not mail or sync).";
    readonly JOBS_SCHEDULE_GRACE_MS: "/health: a schedule is overdue when its latest slot is this old and unfired (default 180000).";
    readonly KIT_TICK_AUDIENCE: "gcp, tick mode: the OIDC audience Cloud Scheduler's token must carry (the tick URL).";
    readonly KIT_TICK_SERVICE_ACCOUNT: "gcp, tick mode: the service account email Cloud Scheduler signs as.";
};
/**
 * JOBS_CONCURRENCY, checked against the pool. Every running job can hold a
 * pool connection for its whole run (an action's transaction), and the poll,
 * complete and fail queries need one more; a web process (inprocess, tick)
 * also needs one for requests. So the default leaves two connections free in
 * a web process and one in a worker, and any value above that, set or
 * computed from a small DB_POOL_MAX, is refused: it would let jobs take the
 * connections the process needs and stall it.
 */
export declare function jobsConcurrency(env: Env, mode: JobsMode): number;
/** `scheduleFreshness` errors on public /health: fixed strings, never the driver's message. */
export declare const JOBS_SCHEMA_MISSING = "jobs schema not migrated";
export declare const JOBS_SCHEMA_UNREADABLE = "jobs schema not readable";
/** `scheduleFreshness` when a production service (GLOW_ENV=production) has JOBS_SCHEDULES=off: nothing fires, so it must not read as healthy. */
export declare const SCHEDULES_OFF_IN_PRODUCTION = "JOBS_SCHEDULES=off in production";
/** The Kit's webhook queues. With JOBS_CONCURRENCY of 2 or more, one slot is kept for them (see #pollNow). */
export declare const WEBHOOK_QUEUES: readonly string[];
export declare const WEBHOOK_SHOP_CONCURRENCY_DEFAULT = 2;
/** The queue every Shop's job (the `/_kit/rpc` enqueue op) goes to: Gadget's default queue. */
export declare const SHOP_JOB_QUEUE = "app.default";
/** Marks a job output the Kit wrote for a Shop's job, so `jobResult` never hands out anything else. */
export declare const SHOP_OUTPUT_VERSION = 1;
/** The error line a job's final failed attempt logs (#105): alert on it. */
export declare const JOB_FAILED_FOR_GOOD = "job failed for good";
/** How long a not-yet-migrated jobs schema waits before the next start attempt. */
export declare const NOT_READY_RETRY_MS = 30000;
export declare class JobsNotReadyError extends Error {
    constructor(cause: unknown);
}
export declare function jobsModeFromEnv(env: Env): JobsMode;
export interface TickResult {
    ok: true;
    /** Schedules fired by this tick. */
    fired: ScheduleFiring[];
    /** Jobs started, and how they ended. */
    started: number;
    completed: number;
    failed: number;
    /** True when the budget ran out with jobs still waiting. */
    budgetExhausted: boolean;
    /** Jobs still running when the tick answered (JOBS_TICK_WAIT_MS ran out); see the README on at-least-once. */
    stillRunning: number;
    supervised: boolean;
    durationMs: number;
}
export interface JobsDeps {
    appId: string;
    db: Database;
    logger: Logger;
    env: Env;
    mode: JobsMode;
    options?: JobsOptions;
    schema?: string;
    /**
     * The Kit's own schedules (the webhook inbox's upkeep, #10). They enqueue
     * into `kit.` queues, and JOBS_SCHEDULES=off turns them off with the App's.
     */
    kitSchedules?: readonly ScheduleEntry[];
}
export declare class Jobs {
    #private;
    readonly mode: JobsMode;
    readonly schema: string;
    readonly scheduler: Scheduler;
    constructor(deps: JobsDeps);
    /** JOBS_SCHEDULES=off: the App's schedules are not loaded. */
    readonly schedulesOff: boolean;
    /** Epoch ms: the TestClock's under test, else the wall clock. */
    now(): number;
    /** Run `key`'s jobs with this handler instead of the compat api (Kit-internal work, tests, Apps before #6). */
    register(key: string, handler: JobHandler, opts?: {
        timeoutMs?: number;
    }): void;
    /**
     * The api actions are called on when no handler is registered. Set once the
     * compat api exists. `timeoutMs` gives an action's `timeoutMS` (the compat
     * default when it sets none), from which each job's expiry is derived.
     */
    attachApi(api: KitApi, opts?: {
        timeoutMs?: (target: EnqueueTarget) => number | undefined;
    }): void;
    /**
     * How a Shop's job (JobData.shop) runs: the `globalAction` op's own path,
     * as that Shop. Set by buildServer from compat's engine; without it such a
     * job fails (and its `jobResult` reads as a generic failure).
     */
    attachShopRunner(run: ShopJobRunner): void;
    /**
     * Gadget's `api.enqueue(action, params, options)`. This is the seam the
     * compat api (#6) calls. Inside an action, pass the action's transaction as
     * `conn.db`: the job is then written in that transaction and disappears if
     * it rolls back (see the README, "enqueue inside a transaction").
     */
    enqueue(target: string | EnqueueTarget, params?: Record<string, unknown>, options?: EnqueueOptions, conn?: KitEnqueueConnection): Promise<EnqueueResult>;
    /**
     * Start pg-boss and create the queue an enqueue with these arguments would
     * use, without sending anything. A caller about to enqueue inside its own
     * transaction calls this first, so the send inside the transaction needs no
     * second pool connection (the webhook inbox, #10).
     */
    prepare(target: string | EnqueueTarget, options?: EnqueueOptions, conn?: KitEnqueueConnection): Promise<void>;
    /** pg-boss, started. Rejects with JobsNotReadyError until `glow-kit migrate-jobs` has run. */
    ready(): Promise<PgBoss>;
    /** Start working, per mode (inprocess, worker). Never throws: a missing schema is retried. */
    start(): void;
    /**
     * A Shop's job, for `jobResult`: its pg-boss state and output, or null when
     * there is no such job, it was not enqueued for a Shop, or it is another
     * Shop's. The three are one answer, so a Shop can never tell another Shop's
     * job from one that does not exist.
     */
    shopJob(id: string, shopId: string, db?: RowsDb): Promise<ShopJobRow | null>;
    /**
     * How many of the Shop's browser jobs are waiting to run (queued or waiting to retry), counted up to `limit`:
     * /_kit/rpc refuses an enqueue past its cap (glow-kit#308). Read through `db` (compat's Runner, in the transaction
     * that holds the Shop's enqueue lock).
     */
    queuedShopJobs(shopId: string, limit: number, db?: RowsDb): Promise<number>;
    /**
     * Start due jobs now, without waiting for the loop or the next tick. A
     * browser enqueue calls it after writing its job, and `jobResult` calls it
     * while that job is still queued (so a job that found every slot busy
     * starts as soon as one frees).
     *
     * In tick mode it fetches into the free slots (up to JOBS_CONCURRENCY,
     * counting the jobs a tick started) whether or not a tick is in progress,
     * and tracks what it starts in the same in-flight set, so a tick's wait and
     * `stop()` account for those jobs. Fetches in one process run one at a
     * time and pg-boss claims each job with `FOR UPDATE SKIP LOCKED`, so a kick
     * and a tick (here or on another instance) never start the same job. Calls
     * made while one runs are folded into one more pass. In inprocess and
     * worker mode it wakes the loop; in none mode it does nothing. Never rejects.
     */
    kick(): Promise<void>;
    /**
     * tick mode: fire due schedules, drain jobs until the budget runs out (then
     * wait for those running), and run one supervise pass (expiry, retention).
     * One tick at a time per process; a second concurrent call shares the first.
     */
    tick(): Promise<TickResult>;
    /**
     * The /health `scheduleFreshness` check. /health is public, so a failure
     * answers a fixed string and the cause goes to the log (once a minute).
     */
    freshness(db?: Queryable): Promise<HealthCheckResult>;
    /** /health `failedJobs` (#105): failed jobs outside the webhook queues. Public: numbers and fixed strings only. */
    failedJobsHealth(db?: Queryable): Promise<HealthCheckResult>;
    /** `glow-kit jobs failed` (#105): failed jobs outside the webhook queues, oldest failure first. */
    listFailed(q?: FailedQuery): Promise<{
        jobs: FailedJob[];
        matched: number;
    }>;
    /**
     * `glow-kit jobs retry` (#105): give each matching failed job one more attempt (pg-boss `retry`: state
     * `retry`, retry_limit + 1, due now). A dry run lists them and changes nothing. A job that stopped being
     * failed between the read and the retry (retried by someone else, or deleted by retention) is not counted.
     */
    retryFailed(q: FailedQuery & {
        dryRun?: boolean;
    }): Promise<{
        jobs: FailedJob[];
        matched: number;
        retried: number;
        dryRun: boolean;
    }>;
    /** Kit upkeep (#10): `failed` jobs in one of the Kit's queues, oldest first. */
    failedJobs(queue: string, limit?: number): Promise<Array<{
        id: string;
        data: JobData | null;
    }>>;
    /** Kit upkeep (#10): delete one job (a failed job whose key it would otherwise hold for good). */
    deleteJob(queue: string, id: string): Promise<void>;
    /** Stop fetching, wait up to `graceMs` for running jobs, stop pg-boss. */
    stop(graceMs?: number): Promise<void>;
}
export declare function schedulesOffFromEnv(env: Env): boolean;
export {};
