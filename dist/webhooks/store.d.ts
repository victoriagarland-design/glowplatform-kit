import type { Database, Queryable } from "../db/database.js";
import type { Jobs } from "../jobs/jobs.js";
import type { EnqueueOptions, KitEnqueueConnection } from "../jobs/types.js";
import type { Logger } from "pino";
import { type AdmitFn, type IncomingWebhook, type ResolvedHandler, type StoreResult } from "./types.js";
/** The job every inbox row is processed by (a Kit handler, never an api action). */
export declare const WEBHOOK_ACTION = "kit:webhook";
/** `kit.webhooks`: unordered topics. No queue limit; each job is grouped by Shop domain, and the poll runs at most JOBS_WEBHOOK_SHOP_CONCURRENCY of one Shop's at once. */
export declare const WEBHOOK_QUEUE = "webhooks";
/** `kit.webhooks-ordered`: `ordered: "shop"` topics, pg-boss key_strict_fifo keyed by Shop domain. */
export declare const ORDERED_QUEUE = "webhooks-ordered";
/** Attempts after the first. The ninth failure makes the row dead. */
export declare const WEBHOOK_RETRY_LIMIT = 8;
/** 10 s, then doubling (pg-boss adds up to 100% jitter), capped at 600 s: about 30 to 40 minutes in all. */
export declare const WEBHOOK_RETRIES: Readonly<{
    retryCount: 8;
    initialInterval: 10000;
    maxInterval: 600000;
}>;
/** Gadget's default action timeout, used when a handler sets none. */
export declare const DEFAULT_HANDLER_TIMEOUT_MS = 180000;
/** Raised when the store did not finish in time: the door answers 503 and Shopify (or Pub/Sub) retries. */
export declare class StoreTimeoutError extends Error {
    constructor(ms: number);
}
/** The body is not JSON: the door answers 400. */
export declare class BadPayloadError extends Error {
    constructor(reason: string);
}
export interface InboxDeps {
    db: Database;
    jobs: Jobs;
    /** The App's handler for a topic, when it declared one. */
    handlerFor(topic: string): ResolvedHandler | undefined;
    /** glow-platform#85: a delivery this refuses is answered 200 and not stored. */
    admit?: AdmitFn | undefined;
    /** For the usage meter's warnings. */
    logger?: Logger | undefined;
    /** How often the counted webhooks are written to `kit.usage_daily` (default USAGE_FLUSH_MS). */
    usageFlushMs?: number | undefined;
}
/** The enqueue arguments for one inbox row (first delivery or a replay). */
export declare function processJob(handler: Pick<ResolvedHandler, "ordered" | "timeoutMs"> | undefined, shopDomain: string, inboxId: string, replays: number): {
    options: EnqueueOptions;
    conn: Omit<KitEnqueueConnection, "db">;
};
/** Whether this webhook adds to the Shop's metered count. The topic is compared lower-cased. */
export declare function isCounted(w: Pick<IncomingWebhook, "door" | "topic">): boolean;
/** The UTC day a timestamp falls in, as `kit.usage_daily.day`. */
export declare function utcDay(ms: number): string;
export declare class Inbox {
    #private;
    constructor(deps: InboxDeps);
    /** Write the counted webhooks not yet in `kit.usage_daily`. Call on close, after the doors stop taking deliveries. */
    close(): Promise<void>;
    /**
     * The tables exist and pg-boss has both queues. Done before a store opens its
     * transaction, so the enqueue inside it needs no second pool connection.
     * Memoised; a failure is forgotten so the next store tries again.
     */
    ready(): Promise<void>;
    /**
     * Store one webhook. Bounded by `timeoutMs` end to end (pool wait included):
     * past it this rejects with StoreTimeoutError. A transaction whose connection
     * arrives after the deadline runs nothing and rolls back at once, and every
     * statement inside carries a statement_timeout of the time left, so the
     * transaction does not outlive the answer by much. A commit that lands after
     * the timeout is harmless: the sender retries, and the retry is a duplicate.
     *
     * `opts.fence` runs first inside the store's transaction; a throw rolls the
     * store back. Sync (#13) uses it to hold its run's lease (`for share`) until
     * the webhook commits.
     *
     * `opts.onSettled` is called once the store's own work has finished, which
     * can be after this rejected with StoreTimeoutError: the work goes on waiting
     * for a pool connection, or for its commit, past the door's answer. The
     * doors' admission (admission.ts) holds its slot until then.
     */
    store(w: IncomingWebhook, timeoutMs: number, opts?: {
        fence?: (tx: Queryable) => Promise<void>;
        onSettled?: () => void;
    }): Promise<StoreResult>;
}
