import type { Logger } from "pino";
import type { Schema } from "../compat/schema.js";
import type { Database } from "../db/database.js";
import type { Jobs } from "../jobs/jobs.js";
import type { Inbox } from "../webhooks/store.js";
import type { AdminGraphqlClient } from "../webhooks/subscriptions.js";
import type { ResolvedHandler } from "../webhooks/types.js";
import { type ResolvedSync, type ResolvedSyncModel } from "./declare.js";
import type { SyncKind, SyncRun } from "./types.js";
export declare const SYNC_STEP_ACTION = "kit:sync-step";
export declare const SYNC_NIGHTLY_ACTION = "kit:sync-nightly";
export declare const SYNC_SUBSCRIPTIONS_ACTION = "kit:sync-subscriptions";
export declare const SYNC_QUEUE = "sync";
/** Reconciliation reaches back this far before the last finished run's start (glow-shared#38). */
export declare const RECONCILE_OVERLAP_MS: number;
/** The nightly pass re-queues a stalled run this many times; then it marks the run failed and logs an error. */
export declare const MAX_HEALS = 3;
/** Finished runs kept per Shop (the newest); the nightly pass deletes older ones. */
export declare const KEEP_RUNS_PER_SHOP = 20;
export interface SyncServiceDeps {
    db: Database;
    jobs: Jobs;
    logger: Logger;
    sync: ResolvedSync;
    schema: Schema;
    /** The Admin client (#9's `auth.service`), read when first needed. */
    auth: () => AdminGraphqlClient;
    inbox: Inbox;
    handlerFor(topic: string): ResolvedHandler | undefined;
    /** Downloads a bulk operation's JSONL (default global fetch). */
    fetch?: typeof fetch;
    /** Waits inside a step (throttling); default setTimeout. */
    sleep?: (ms: number) => Promise<void>;
    /**
     * The scopes the Shop granted (the stored token set's, comma-separated), or
     * null when unknown. Read when a sweep must decide on `read_all_orders`;
     * unknown means no.
     */
    scopes?: (shop: string) => Promise<string | null>;
}
/** A step's write matched no row: the run was canceled, or another step holds it now. */
export declare class LeaseLost extends Error {
    constructor(runId: string);
}
export interface QueueResult {
    /** The run that will do the work: a new one, or the Shop's active run. */
    runId: string | null;
    /** True when a new run was queued; false when the Shop's active run covers it or will be followed by it. */
    queued: boolean;
}
export declare class SyncService {
    #private;
    constructor(deps: SyncServiceDeps);
    /** The declared models, by name. */
    get models(): string[];
    ready(): Promise<void>;
    /**
     * Queue a reconciliation of every declared model for a Shop: what changed
     * since its last finished run (an hour of overlap), refetched through the
     * handlers and unmetered. This is the call every resume makes (#27). When
     * the Shop already has a run queued or running, that run is followed by a
     * reconciliation instead (or covers it), so a burst of calls costs one run.
     */
    queueReconciliation(shop: string, opts?: {
        reason?: string;
        since?: Date | null;
    }): Promise<QueueResult>;
    queue(shop: string, kind: SyncKind, opts?: {
        models?: readonly string[];
        since?: Date | null;
        reason?: string;
        delayMs?: number;
    }): Promise<QueueResult>;
    /**
     * Cancel the Shop's active run (Gadget's abortSync). A step working on it
     * stops at its next write (each is fenced on its lease); the sweep's seen ids
     * stay until that step or the nightly pass removes them, so a step still
     * deleting cannot read "not seen" as "deleted at Shopify". A bulk operation
     * the run started is canceled at Shopify (best effort; the next run's
     * bulk-start cancels one left behind).
     *
     * With `runId`, only that run is canceled, and only while it is the Shop's
     * active run; an id that has already ended cancels nothing (null).
     */
    cancel(shop: string, opts?: {
        runId?: string;
    }): Promise<string | null>;
    run(runId: string): Promise<SyncRun | null>;
    runs(shop: string): Promise<SyncRun[]>;
    /** The installed Shops' domains. */
    installedShops(): Promise<string[]>;
    /** A shopifyShop id's domain, or null. */
    domainOf(shopId: string): Promise<string | null>;
    /**
     * The nightly (or weekly) pass: a reconciliation (or sweep) for every
     * installed Shop, a backfill for one that has never finished a run (a fresh
     * install), and another step for any run left without one (its process died
     * after its job's last retry).
     */
    nightly(kind: "reconcile" | "sweep", logger: Logger): Promise<{
        shops: number;
        queued: number;
        healed: number;
        abandoned: number;
        failed: number;
        trimmed: number;
        unreachable: number;
        unreachableBy: Record<string, number>;
    }>;
    /** One step of a run (the `kit:sync-step` job). */
    step(runId: string, logger: Logger): Promise<void>;
}
/**
 * A bulk operation's objectCount (UnsignedInt64, which arrives as a string)
 * reads as exactly zero. Not `Number(x) === 0`: Number(null) and Number("") are
 * 0 too, and a malformed answer read as empty would sweep the whole model.
 */
export declare function isZeroCount(count: unknown): boolean;
/**
 * A string a bigint id column can be compared with: 1 to 18 digits. A 19-digit
 * value can exceed bigint's 9223372036854775807, and the `::bigint` cast then
 * throws 22003 instead of matching nothing; no id the Kit hands out is that
 * long, so a longer one is simply not a run (or a Shop).
 */
export declare function isBigintId(id: unknown): id is string;
export declare function normaliseShop(shop: string): string;
/**
 * One page of a connection: every field for a backfill, else ids and versions.
 * The model's `connectionArgs` go on every listing (a sweep trusts it to be whole).
 * `createdAt`: a sweep whose count is bounded by created_at also selects it.
 */
export declare function listQuery(spec: ResolvedSyncModel, full: boolean, createdAt?: boolean): string;
/**
 * The count a sweep checks its listing against: the connection's count field
 * with no limit (the default limit, 10 000, would answer AT_LEAST for a
 * bigger Shop), and for a connection whose count takes it, `$query` for the
 * `created_at:<'…'` bound. null when the connection has no count.
 */
export declare function countQuery(spec: ResolvedSyncModel): string | null;
/** The bulk query: every field (a bulk operation costs no rate-limit points, so no second fetch), and `createdAt` as listQuery. */
export declare function bulkQuery(spec: ResolvedSyncModel, search: string | null, createdAt?: boolean): string;
/** The bulk operation requests a sync step sends, exactly (the recorder replays them against a real Shop, glow-platform#83). */
export declare const SYNC_BULK_QUERIES: Readonly<{
    run: "mutation KitSyncBulk($query: String!) { bulkOperationRunQuery(query: $query) { bulkOperation { id status } userErrors { code field message } } }";
    poll: "query KitSyncBulkPoll($id: ID!) { node(id: $id) { ... on BulkOperation { id status errorCode objectCount url } } }";
    current: "query KitSyncBulkCurrent { currentBulkOperation(type: QUERY) { id status query createdAt } }";
    cancel: "mutation KitSyncBulkCancel($id: ID!) { bulkOperationCancel(id: $id) { bulkOperation { id status } userErrors { field message } } }";
}>;
/**
 * The sweep's confirm-by-id lookup (glow-platform#83), exactly: at most 250
 * gids, each answered null (no such record) or a node with that id
 * (https://shopify.dev/docs/api/admin-graphql/2026-10/queries/nodes).
 */
export declare const SYNC_CONFIRM_QUERY = "query KitSyncConfirm($ids: [ID!]!) { nodes(ids: $ids) { id } }";
