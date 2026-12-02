import type { WebhookHandler } from "../webhooks/types.js";
/** One synced model: a model of the App's manifest, read from one Admin GraphQL connection. */
export interface SyncModelSpec {
    /**
     * The Admin GraphQL root connection that lists this resource (`products`,
     * `orders`, ...). Default: the Kit's table of known resources, by model name
     * (see KNOWN_SYNC_RESOURCES).
     */
    connection?: string;
    /**
     * Handle fetched records without declaring a Shopify topic (for example,
     * productVariants). Receives the same Shop-scoped context and converted
     * payload as a webhook handler, through the reconcile inbox with its default
     * timeout and retries. Mutually exclusive with topic. This creates no Shopify
     * subscription; live webhooks can call the same write helper separately.
     */
    handler?: WebhookHandler;
    /**
     * The webhook topic whose handler stores one record (`products/update`).
     * Backfill and reconciliation store every fetched record through this
     * handler, as `door: "reconcile"`, so a webhook and a refetch write the same
     * way (the handler's monotonic upsert). It must be a topic the App's
     * `webhooks.handlers` declares. Default: from KNOWN_SYNC_RESOURCES.
     */
    topic?: string;
    /**
     * The topic whose handler removes one record (`products/delete`), sent
     * `{ id }` as Shopify's delete webhooks are. When the App declares no
     * handler for it, the weekly sweep deletes the row itself (its Shop's row
     * only). Default: from KNOWN_SYNC_RESOURCES.
     */
    deleteTopic?: string;
    /**
     * The node fields to fetch, as a GraphQL selection (`"title handle status vendor"`).
     * `id` and `updatedAt` are always added. Keep nested connections out: a bulk
     * operation returns them as separate lines, which the Kit does not reassemble.
     */
    fields?: string;
    /**
     * Turn a fetched node into the payload the topic's handler receives. Default:
     * Shopify's webhook shape for the fields fetched (see `defaultPayload`):
     * `id` as the numeric id, `admin_graphql_api_id`, and every other field
     * snake_cased (`updatedAt` → `updated_at`).
     */
    toPayload?: (node: Record<string, any>) => Record<string, unknown>;
    /**
     * A Shopify search query every fetch adds (`"status:active"`). A model with
     * a query is not swept by default: the weekly sweep deletes what the listing
     * did not return, and a filtered listing leaves out records Shopify still has.
     */
    query?: string;
    /**
     * Whether the weekly deletion sweep deletes this model's rows that Shopify no
     * longer lists. Default: true on a connection the Kit counts before it
     * deletes (products, productVariants, collections, orders, customers: the
     * count guard), except for a model with a `query` (false) and `orders`
     * (only when the Shop granted `read_all_orders`, checked at run time:
     * without it `orders` lists the last 60 days). Default false on a
     * connection with no count (`inventoryItems`, and any connection the Kit
     * does not know) and on `locations`, whose count may leave out the
     * deactivated and legacy locations its listing includes: nothing would
     * catch a short listing, so `sweep: true` there is the App's own choice to
     * delete on a listing the count does not check. Without it, a row whose
     * delete webhook was missed stays until the Shop uninstalls or is redacted.
     * Every sweep that deletes first looks each row up by id (`nodes(ids:)`)
     * and deletes only those Shopify answers null for.
     * `sweep: true` together with `query` is refused by `defineApp`. A model
     * that is not swept is still listed by the sweep run, and reconciled.
     */
    sweep?: boolean;
    /**
     * Whether the connection takes `updated_at:>'…'` in its `query`, so a
     * reconciliation lists only what changed since the last one. Default true;
     * false lists every id each night (still only ids and versions).
     */
    updatedAtFilter?: boolean;
    /** The model field holding Shopify's `updated_at`, which the handler's upsert versions by (default `shopifyUpdatedAt`). */
    version?: string;
}
export interface SyncOptions {
    /** The declared models, by manifest model name. Nothing else is ever synced. */
    models: Record<string, SyncModelSpec | true>;
    /** The Admin API version sync queries use (default: the auth module's, 2026-10). */
    apiVersion?: string;
    /**
     * The nightly reconciliation's cron (UTC), or false to schedule none (a
     * resume or `queueReconciliation` still runs one). Default: daily in the
     * 03:00 UTC hour, at a minute derived from the App id (glow-kit#103), so the
     * Platform's Apps do not all start in one minute.
     */
    reconcileCron?: string | false;
    /** The weekly deletion sweep's cron (UTC), or false. Default: Sundays, 30 minutes after the reconciliation's minute. */
    sweepCron?: string | false;
    /**
     * The nightly (and weekly) pass queues every installed Shop's run, and
     * spreads their first steps evenly over this window, so the Shops do not
     * all start at once. 0 to 2 700 000 ms (45 minutes); default 1 800 000 (30).
     */
    spreadMs?: number;
    /** Records per page, 1 to 250 (default 250, Shopify's maximum). */
    pageSize?: number;
    /** Pages a fetch lists before it switches to a bulk operation (default 10, the spec's). */
    bulkAbovePages?: number;
    /** How long to wait between polls of a running bulk operation (default 10 000 ms). */
    pollIntervalMs?: number;
    /** How long one step may work before it saves its place and queues the next (default 60 000 ms). */
    stepBudgetMs?: number;
    /**
     * Also run `ensureShopSubscriptions` for each installed Shop in the nightly
     * pass, and log an error when it reports `doubled` subscriptions
     * (glow-platform#11's review). Off unless given.
     */
    subscriptions?: {
        environment: "production" | "dev" | "preview";
        configDeployed?: boolean;
        appUrl?: string;
    };
}
/** What a run does for each model. */
export type SyncKind = 
/** Every record, stored through the topic's handler (an install, `api.shopifySync.run`). */
"backfill"
/** Ids and versions changed since `since`; what is missing or stale is refetched and stored. */
 | "reconcile"
/** Every id; this Shop's rows Shopify no longer has are deleted. */
 | "sweep";
export type SyncRunStatus = "queued" | "running" | "done" | "stopped" | "failed" | "canceled";
export interface SyncRun {
    id: string;
    shopDomain: string;
    kind: SyncKind;
    models: string[];
    since: Date | null;
    status: SyncRunStatus;
    reason: string;
    stats: Record<string, SyncModelStats>;
    error: string | null;
    createdAt: Date;
    finishedAt: Date | null;
}
export interface SyncModelStats {
    pages?: number;
    listed?: number;
    stored?: number;
    deleted?: number;
    bulk?: string;
    /**
     * How the model was fetched: `backfill` (every field, every record stored)
     * for a model this Shop has never finished, else the run's kind.
     */
    mode?: SyncKind;
    /** The updated_at bound a reconciliation listed from (ISO), when it had one. */
    since?: string;
    /**
     * A sweep's count guard (glow-platform#83): the ids its listing saw, and
     * Shopify's count of the records that existed when the run started. Where
     * the count is bounded by created_at, `seen` counts only the listed ids
     * created before the same bound.
     */
    seen?: number;
    counted?: number;
    /**
     * Confirm-by-id (glow-platform#83): the unlisted rows a sweep looked up by
     * id before deleting that Shopify still has. They are kept; more than 0
     * means the listing left out records the count did not catch.
     */
    kept?: number;
    /** The node type a sweep read from the listing's gids, for a connection the Kit does not know (its confirm-by-id lookup builds gids of it). */
    nodeType?: string;
    /** Why a sweep run did not delete this model's unlisted rows (`query`, `read_all_orders`, `sweep: false`, `no count`, `lower-bound count`). */
    sweepSkipped?: string;
    error?: string;
}
