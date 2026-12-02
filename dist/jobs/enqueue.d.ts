import type { SendOptions } from "pg-boss";
import type { ActionRef, EnqueueOptions, EnqueueTarget } from "./types.js";
/** The Gadget default: retry 10 times. */
export declare const DEFAULT_RETRY_COUNT = 10;
export declare const DEFAULT_QUEUE = "default";
/** pg-boss queue names for App jobs. Kit-internal queues (the webhook inbox, #10) use `kit.`. */
export declare const APP_QUEUE_PREFIX = "app.";
export declare const KIT_QUEUE_PREFIX = "kit.";
/** The job payload pg-boss stores. Versioned so a later Kit can read old jobs. */
export interface JobData {
    v: 1;
    target: EnqueueTarget;
    params: Record<string, unknown>;
    /** The enqueue id as the caller gave it (pg-boss stores a UUID). */
    id?: string;
    /**
     * The Shop whose browser session enqueued the job (the `/_kit/rpc` enqueue
     * op, Kit 0.6.0). The job runs its global action as that Shop, through the
     * same path as the `globalAction` op (permissions, tenancy, the action's
     * timeoutMS), and stores the answer as the job's output for `jobResult`.
     * Absent on every backend enqueue and on every job written before 0.6.0:
     * those run as the backend, exactly as before.
     */
    shop?: {
        shopId: string;
    };
}
/**
 * How long a Shop's job stays readable through `jobResult` after it finishes:
 * pg-boss deletes a completed or failed job this long after `completed_on`.
 * The value is pg-boss 12's own queue default (`deletion_seconds`), set on
 * each such job so a queue created with another value cannot shorten it.
 */
export declare const SHOP_JOB_RETENTION_SECONDS: number;
export declare class DuplicateJobIdError extends Error {
    readonly jobId: string;
    readonly code = "GGT_DUPLICATE_BACKGROUND_ACTION_ID";
    constructor(jobId: string);
}
/** `purgeShopData` for a global action, `shopifyShop.update` for a model action. */
export declare function actionKey(ref: ActionRef): string;
/** Accept a global action name, or an ActionRef. */
export declare function toTarget(target: string | EnqueueTarget): EnqueueTarget;
export interface ResolvedQueue {
    /** Gadget's queue name. */
    gadgetName: string;
    /** pg-boss's queue name. */
    name: string;
    /** null: no limit. */
    maxConcurrency: number | null;
}
export declare function resolveQueue(queue: EnqueueOptions["queue"], prefix?: string): ResolvedQueue;
export declare function retryOptions(retries: EnqueueOptions["retries"]): Pick<SendOptions, "retryLimit" | "retryDelay" | "retryBackoff" | "retryDelayMax">;
export declare function priorityOf(priority: EnqueueOptions["priority"]): number;
export declare function startAfterOf(startAt: EnqueueOptions["startAt"]): Date | undefined;
/** RFC 9562 UUIDv5 (SHA-1, name-based). */
export declare function uuidv5(name: string, namespace?: string): string;
export type QueuePolicy = "standard" | "key_strict_fifo";
export interface PlannedSend {
    queue: ResolvedQueue;
    /** pg-boss's queue policy, fixed when the queue is created. */
    policy: QueuePolicy;
    data: JobData;
    options: SendOptions;
}
/** Kit-internal queue shape (#10): see KitEnqueueConnection. */
export interface QueueShape {
    unlimited?: boolean;
    fifoKey?: string;
    /** pg-boss group on an unlimited queue (KitEnqueueConnection.groupKey). */
    groupKey?: string;
    /** A Shop's job (see JobData.shop). */
    shop?: {
        shopId: string;
    };
}
/**
 * Seconds past an action's own timeout before pg-boss expires a job that is
 * still `active` (its process died, or a tick's instance was frozen) and
 * retries it. pg-boss's default without a known timeout is 15 minutes.
 */
export declare const EXPIRE_MARGIN_SECONDS = 60;
/** pg-boss refuses an expiry above this (`MAX_EXPIRATION_HOURS` = 24 in its attorney.js). */
export declare const MAX_EXPIRE_SECONDS: number;
/** The longest `timeoutMs` a handler may declare: its job's expiry is that plus the margin. */
export declare const MAX_HANDLER_TIMEOUT_MS: number;
/** expireInSeconds for an action that times out after `timeoutMs`. */
export declare function expireInSecondsFor(timeoutMs: number): number;
/** Everything about one enqueue that does not need the database. */
export declare function planSend(target: string | EnqueueTarget, params: Record<string, unknown> | undefined, options?: EnqueueOptions, prefix?: string, timeoutMs?: number, shape?: QueueShape): PlannedSend;
