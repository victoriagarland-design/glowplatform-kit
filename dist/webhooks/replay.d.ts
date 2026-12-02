import type { Database } from "../db/database.js";
import type { Jobs } from "../jobs/jobs.js";
import type { ResolvedHandler } from "./types.js";
export interface ReplayDeps {
    db: Database;
    jobs: Jobs;
    handlerFor(topic: string): ResolvedHandler | undefined;
}
export type ReplayResult = {
    ok: true;
    inboxId: string;
    webhookId: string;
    topic: string;
    was: string;
    replays: number;
    jobId: string;
} | {
    ok: false;
    reason: "not found" | "already received";
};
/** How many rows a bulk replay takes when it is not given a limit. */
export declare const BULK_REPLAY_LIMIT = 1000;
/** The largest limit a bulk replay accepts: a bigger incident takes several runs. */
export declare const BULK_REPLAY_MAX = 10000;
export interface BulkReplayDeps extends ReplayDeps {
    /** The id of the App whose database `db` is, and whose handlers `handlerFor` returns. */
    appId: string;
}
export interface BulkReplaySelection {
    /** The App the rows belong to: must be deps.appId (and the database's, for a Platform `a_<id>` database). */
    app: string;
    /**
     * A SQLSTATE ("22001") or a class ("22") that the row's last_error names ("SQLSTATE 22001 (...)"), or a named
     * code for rows whose last_error names none: "no-shop" (no shopifyShop row after the hold) or "swept" (upkeep).
     */
    code: string;
    /** Rows that died at or after this time. */
    since: Date | string;
    /** Rows that died before this time; default now (the jobs clock). */
    until?: Date | string;
    /** At most this many rows a run: default BULK_REPLAY_LIMIT, at most BULK_REPLAY_MAX. */
    limit?: number;
    /** Count and list the rows, change nothing. */
    dryRun?: boolean;
}
export type BulkReplayResult = {
    ok: true;
    dryRun: boolean;
    app: string;
    code: string;
    since: string;
    until: string;
    limit: number;
    /** Every dead row the selection matches, not only this run's. */
    matched: number;
    /** This run's rows, by id: at most `limit`. */
    ids: string[];
    /** The rows replayed, with their new job ids (none in a dry run). */
    replayed: Array<{
        inboxId: string;
        jobId: string;
    }>;
    /** This run's rows that no longer matched when their turn came (replayed meanwhile): left alone. */
    skipped: string[];
    /** Matching rows beyond the limit: run it again with `until` set to this result's `until`, so rows that die again are left alone. */
    remaining: number;
} | {
    ok: false;
    reason: "wrong app" | "bad selection";
    message: string;
};
/** The named codes (glow-platform#314): dead rows whose last_error names no SQLSTATE. */
export declare const NAMED_CODES: readonly ["no-shop", "swept"];
/**
 * Replay the `dead` rows whose last_error names a SQLSTATE (or class), that
 * died in [since, until), at most `limit` of them by id. See the header.
 */
export declare function replayWebhooks(deps: BulkReplayDeps, selection: BulkReplaySelection): Promise<BulkReplayResult>;
/**
 * Replay by inbox id (digits) or by X-Shopify-Webhook-Id (anything else).
 * "already received" means the row is waiting for, or in, a processing attempt already.
 */
export declare function replayWebhook(deps: ReplayDeps, ref: string): Promise<ReplayResult>;
