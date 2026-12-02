import type { Clock } from "pg-boss";
import type { Logger } from "pino";
import type { Database } from "../db/database.js";
/** Which action a job runs: a global action, or an action on a model. */
export type ActionRef = {
    kind: "global";
    action: string;
} | {
    kind: "model";
    model: string;
    action: string;
};
/** An action reference plus, for a model action on an existing record, its id. */
export type EnqueueTarget = ActionRef & {
    id?: string;
};
/** Gadget's retry policy (`retries: { ... }`). */
export interface RetryPolicy {
    retryCount?: number;
    backoffFactor?: number;
    initialInterval?: number;
    maxInterval?: number;
    randomizeInterval?: boolean;
}
/** Gadget's enqueue options, field for field. */
export interface EnqueueOptions {
    id?: string;
    startAt?: Date | string;
    onDuplicateID?: "error" | "ignore";
    retries?: number | RetryPolicy;
    queue?: string | {
        name: string;
        maxConcurrency?: number;
    };
    priority?: "LOW" | "DEFAULT" | "HIGH" | string;
}
/**
 * Where an enqueue writes. Pass the action's transaction (anything with
 * `query(text, params)`) and the job commits or rolls back with it; omit it and
 * the job is written on the pool straight away.
 */
export interface EnqueueConnection {
    db?: {
        query(text: string, params?: unknown[]): Promise<{
            rows: any[];
        }>;
    };
}
/**
 * Kit-internal enqueue extras (the webhook inbox, #10). App code never passes
 * these; `api.enqueue` cannot reach them.
 */
export interface KitEnqueueConnection extends EnqueueConnection {
    /** A `kit.` queue instead of an `app.` one. */
    internal?: boolean;
    /** A named queue with no concurrency limit (Gadget's rule gives a named queue 1). */
    unlimited?: boolean;
    /**
     * pg-boss `key_strict_fifo` on this queue, keyed by this value: one job per
     * key at a time, in creation order, and a job waiting to retry holds its key.
     * The queue's policy is set when it is first created and every send to it
     * must carry a key.
     */
    fifoKey?: string;
    /** The handler's own timeout: the job expires a minute after it (a registered handler otherwise keeps pg-boss's 15 minutes). */
    timeoutMs?: number;
    /**
     * pg-boss group for this job, on a queue with no concurrency limit of its
     * own: the poll caps how many of one group's jobs run at once across every
     * process. The unordered webhook queue groups by Shop domain (glow-kit#101).
     */
    groupKey?: string;
    /**
     * The Shop a browser enqueue (`/_kit/rpc` op `enqueue`) speaks for: the job
     * runs its global action as that Shop (JobData.shop) and keeps its outcome
     * for `jobResult`. Only the RPC op passes it; `api.enqueue` cannot.
     */
    shop?: {
        shopId: string;
    };
}
/**
 * What a Shop's job answered, as the direct `globalAction` call would have:
 * the success body (`{ data, hydrations? }`), or the failure's HTTP status and
 * FailureBody plus the error the client would throw (for the job's log line).
 */
export type ShopJobOutcome = {
    ok: true;
    body: unknown;
} | {
    ok: false;
    status: number;
    body: unknown;
    error: unknown;
};
/** Runs a Shop's job through the `globalAction` op's path, as `{ kind: "shop", shopId }` (wired by buildServer). */
export type ShopJobRunner = (shopId: string, action: string, params: Record<string, unknown>) => Promise<ShopJobOutcome>;
/** A Shop's job as `jobResult` reads it: pg-boss's state and stored output. */
export interface ShopJobRow {
    state: "created" | "retry" | "active" | "completed" | "cancelled" | "failed";
    output: unknown;
}
/** What `api.enqueue` resolves to: Gadget's handle carries the id. */
export interface EnqueueResult {
    id: string;
}
export type JobsMode = "inprocess" | "worker" | "tick" | "none";
export declare const JOBS_MODES: readonly JobsMode[];
/** What a job handler receives besides the action's params. */
export interface JobContext {
    /** The job's id: the enqueue `id` when one was given, else pg-boss's uuid. */
    jobId: string;
    /** The Gadget queue name (`default` when none was given). */
    queue: string;
    /** 0 on the first attempt, then 1, 2, ... on retries. */
    retryCount: number;
    target: EnqueueTarget;
    logger: Logger;
    /** The App's database (Kit-internal handlers; App actions use the compat api). */
    db: Database;
}
/** Runs a job: params are the enqueued params, for a model action without the id (that is in ctx.target.id). */
export type JobHandler = (params: Record<string, unknown>, ctx: JobContext) => unknown;
/**
 * A handler with its own timeout. The job expires `timeoutMs` + 60 s after it
 * starts (pg-boss then retries it), so a handler that legitimately runs longer
 * than pg-boss's 15-minute default is not re-run while it is alive. The Kit does
 * not enforce the timeout: the handler is still responsible for stopping.
 */
export interface JobHandlerWithTimeout {
    run: JobHandler;
    timeoutMs: number;
}
/** One schedule: what Gadget declared as `options.triggers.scheduler` on an action. */
export interface ScheduleEntry {
    /** Unique per App. Default: the action key (`purgeShopData`, `shopifyShop.update`). */
    name?: string;
    /** A global action name, or an action reference. */
    action: string | ActionRef;
    /** Five-field cron (minute hour day-of-month month day-of-week). */
    cron: string;
    /** IANA time zone the cron is read in (default UTC). */
    timezone?: string;
    params?: Record<string, unknown>;
    /** Enqueue options for each firing (queue, retries, priority). */
    options?: Omit<EnqueueOptions, "id" | "startAt" | "onDuplicateID">;
}
/** `defineApp({ jobs })`. */
export interface JobsOptions {
    /** Replaces Gadget's scheduler triggers. */
    schedules?: readonly ScheduleEntry[];
    /**
     * Handlers by action key (`purgeShopData`, `shopifyShop.update`). A job whose
     * action has a handler here runs it; any other job calls the action on the
     * compat `api`. Until #6 lands this is the only way to run an action.
     */
    handlers?: Record<string, JobHandler | JobHandlerWithTimeout>;
    /** Tests only: a pg-boss TestClock drives both pg-boss's job_now() and the scheduler. */
    clock?: Clock;
}
