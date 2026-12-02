import type { Logger } from "pino";
import type { Database } from "../db/database.js";
import type { Jobs } from "../jobs/jobs.js";
import type { ScheduleEntry } from "../jobs/types.js";
/** What upkeep's sweeps write in a dead row's last_error; bulk replay's `swept` selects on them (glow-platform#314). */
export declare const SWEPT_FAILED_JOB = "the processing job failed without finishing";
export declare const SWEPT_STALE = "dead-lettered by upkeep";
export declare const UPKEEP_ACTION = "kit:webhooks-upkeep";
export declare const UPKEEP_SCHEDULE: ScheduleEntry;
/**
 * This App's upkeep schedule: every 10 minutes, at a minute offset (0 to 9)
 * derived from the App id, so the Platform's Apps do not all run upkeep in the
 * same minute (glow-kit#103). `UPKEEP_SCHEDULE` is the name and action, with
 * the unspread cron.
 */
export declare function upkeepSchedule(appId: string): ScheduleEntry;
/** How long processed and ignored rows are kept. Pub/Sub keeps an unacked message for 7 days too. */
export declare const RETAIN_PROCESSED_MS: number;
export declare const TRIM_BATCH = 5000;
/** How long an event's claim is kept: past the inbox's 7 days and Pub/Sub's 7-day retention, so any copy still deliverable finds it. */
export declare const RETAIN_EVENTS_MS: number;
/** One batch of the claim trim (glow-platform#58). */
export declare const EVENTS_TRIM_SQL = "delete from kit.webhook_events\n where (topic, event_id, resource) in (select topic, event_id, resource from kit.webhook_events where received_at < $1 order by received_at limit 5000)";
export declare const TRIM_MAX_BATCHES = 40;
/** One trim batch: see the header for why it is shaped this way. */
export declare const TRIM_SQL = "delete from kit.webhook_inbox\n where id = any(array(select id from kit.webhook_inbox where status in ('processed', 'ignored') and processed_at < $1 order by processed_at limit 5000))\n   and status in ('processed', 'ignored') and processed_at < $1";
/**
 * How long a dead row is kept (glow-kit#105): long enough to find the cause and replay it, and bounded,
 * since each holds its whole payload and a payload can carry customer data. Compliance topics are kept.
 */
export declare const RETAIN_DEAD_MS: number;
/** One batch of the dead-row trim: the trim's shape, on the `webhook_inbox_dead` index, with the same re-check for a replay that commits meanwhile. */
export declare const DEAD_TRIM_SQL = "delete from kit.webhook_inbox\n where id = any(array(select id from kit.webhook_inbox where status = 'dead' and dead_at < $1 and topic <> all($2::text[]) order by dead_at limit 5000))\n   and status = 'dead' and dead_at < $1 and topic <> all($2::text[])";
/**
 * The longest a row can legitimately stay `received` (glow-platform#306): a
 * retry chain is about 35 minutes and Shopify's own retries stop at 4 hours.
 * Older than this and nothing is going to process it.
 */
export declare const RECEIVED_MAX_AGE_MS: number;
/** How many pages of STALE_BATCH candidates one run reads at most. */
export declare const STALE_MAX_PAGES = 10;
/**
 * Rows `received` since before `cutoff` with no live processing job, oldest first, at most STALE_BATCH: the
 * candidates are read in pages by (queued_at, id), at most STALE_MAX_PAGES a run, and each page's live jobs
 * looked up by id within the webhook queues.
 */
export declare function staleOrphans(db: Database, schema: string, cutoff: string): Promise<string[]>;
export interface UpkeepResult {
    trimmed: number;
    swept: number;
    /** Dead rows deleted for age (RETAIN_DEAD_MS). */
    deadTrimmed: number;
}
export declare function runUpkeep(deps: {
    db: Database;
    jobs: Jobs;
    logger: Logger;
}): Promise<UpkeepResult>;
