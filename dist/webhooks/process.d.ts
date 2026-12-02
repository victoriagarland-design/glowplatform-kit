import type { Logger } from "pino";
import type { KitApi, KitConnections } from "../app/types.js";
import type { Schema } from "../compat/schema.js";
import type { Runner } from "../compat/tx.js";
import type { Database } from "../db/database.js";
import type { Jobs } from "../jobs/jobs.js";
import { INTERNAL } from "../tenancy/index.js";
import { type AdmitFn, type ResolvedHandler } from "./types.js";
/** What the processor needs from compat (absent when the App has none). */
export interface ProcessorCompat {
    runner: Pick<Runner, "query" | "transaction">;
    schema: Schema;
    shops?: {
        idOf(domain: string): Promise<string | null>;
    };
    connectionsFor(principal: typeof INTERNAL): KitConnections;
}
export interface ProcessorDeps {
    db: Database;
    jobs: Jobs;
    api: KitApi;
    logger: Logger;
    compat?: ProcessorCompat | undefined;
    handlerFor(topic: string): ResolvedHandler | undefined;
    /** glow-platform#85: a claimed row this refuses is marked ignored, its handler not run. */
    admit?: AdmitFn | undefined;
}
export declare class HandlerTimeoutError extends Error {
    constructor(ms: number);
}
/**
 * How long an event for a Shop with no shopifyShop row is held before it goes
 * dead (glow-platform#306). The install records the Shop within seconds of the
 * OAuth callback, so a webhook that races it is delivered by an early retry;
 * 15 minutes is far past that and is also inboxLag's "behind" line
 * (LAG_BEHIND_SECONDS), so a Shop that never appears never turns /health
 * from "ok". The retry chain (about 35 minutes) would end it anyway; this
 * ends it at the first attempt after the bound, and redrive
 * (`glow-kit webhooks replay`) revives it once the Shop exists.
 */
export declare const NO_SHOP_HOLD_MS: number;
export type ProcessOutcome = "stale" | "processed" | "ignored" | "dead" | "retry";
/** The alert line's message: #29's log-based alert matches it at severity ERROR. */
export declare const DEAD_LETTER_ALERT = "webhook dead letters";
/** How many topics one summary names; the rest are counted under "(other topics)". */
export declare const DEAD_LETTER_MAX_TOPICS = 20;
/** The timer functions the summary's self-flush uses (globalThis's; a test passes its own). */
export interface SummaryTimers {
    setInterval(fn: () => void, ms: number): unknown;
    clearInterval(timer: ReturnType<typeof setInterval>): void;
}
/** What one dead row adds to the summary. */
export interface DeadRow {
    inboxId: string;
    topic: string;
}
/**
 * The dead-letter alert: one `error` line per App per minute at most, in the
 * bounded limiter style of health/log-limit.ts. Each dead row is recorded; the
 * first one after a quiet minute logs at once (the page goes out without
 * waiting), and the rows that die within the next minute are held and logged
 * together by the first record or `flush` after that minute. The process that
 * holds them flushes itself: while it holds rows it runs an unref'd interval
 * of one minute (so at most one flush a minute, and never keeping the process
 * alive), which stops once nothing is held and on `close`. A burst's tail is
 * therefore logged about a minute after the line before it, by the process
 * that saw it die; upkeep's flush (every 10 minutes) only covers rows its own
 * process holds. Each line says what died since the previous one:
 *
 *   { deadLetters: { count, topics: { <topic>: n }, firstInboxId, lastInboxId,
 *                    since, until, intervalSeconds: 60 } }  "webhook dead letters"
 *
 * Topics are bounded to DEAD_LETTER_MAX_TOPICS names. Held rows live only in
 * this process, so `close` (the App's `kit.onClose`, glow-platform#82) logs
 * them at once whatever the minute, and every row recorded after it (a job
 * that ends during the jobs drain, which closes after this) logs its own line
 * at once. A process that dies without closing still loses its held tail (the
 * per-row warn lines and /health's `dlq` still have them).
 */
export declare class DeadLetterSummary {
    #private;
    constructor(logger: Logger, now: () => number, intervalMs?: number, timers?: SummaryTimers);
    /** The App is closing: log the held rows now, minute or not, and stop the interval. Later rows log at once. */
    close(): void;
    record(row: DeadRow): void;
    /** Log the held rows if the minute since the last line has passed, or the summary is closed. True when it logged. */
    flush(): boolean;
}
/** The App's dead-letter summary (created on first use with this logger and clock). */
export declare function deadLetterSummary(db: Database, logger: Logger, now: () => number): DeadLetterSummary;
export declare class Processor {
    #private;
    constructor(deps: ProcessorDeps);
    /** The App is closing (`kit.onClose`): log the dead letters its summary still holds. */
    close(): void;
    /** Run one attempt. `retryCount` is pg-boss's (0 on the first attempt of this job). Throws to ask for a retry. */
    run(inboxId: string, retryCount: number, jobLogger: Logger): Promise<ProcessOutcome>;
}
