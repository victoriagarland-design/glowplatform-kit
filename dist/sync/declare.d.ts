import type { ResolvedWebhooks } from "../webhooks/declare.js";
import type { WebhookHandler } from "../webhooks/types.js";
import type { SyncOptions } from "./types.js";
/**
 * The resources the Kit knows by model name: the Admin GraphQL connection and
 * the webhook topics (2026-10 reference: queries/<connection>, and
 * enums/WebhookSubscriptionTopic). An App declares anything else in full.
 * What a listing of a connection needs (its arguments, its count) is keyed on
 * the connection, in SYNC_CONNECTIONS, not on these names.
 */
export declare const KNOWN_SYNC_RESOURCES: Readonly<Record<string, {
    connection: string;
    topic: string;
    deleteTopic: string;
}>>;
/** What the Kit knows about listing one Admin GraphQL connection, whatever model reads it. */
export interface SyncConnectionRules {
    /**
     * Arguments every list and bulk query passes, for a connection whose
     * default arguments hide rows. A sweep deletes what the listing leaves out,
     * so the listing must be the whole of what the App stores.
     */
    args?: string;
    /** Whether the connection's `query` takes `updated_at:>'…'` (default true). */
    updatedAtFilter?: boolean;
    /**
     * The root field that counts the connection (`productsCount`), which a
     * sweep reads before it deletes: fewer ids seen than Shopify counts means
     * the listing was short, and the sweep deletes nothing. `createdAt`: the
     * count's `query` takes `created_at:<'…'`, so records created after the
     * run started (which the listing need not have seen) are left out of it,
     * and the sweep's listing selects `createdAt` so that the ids it counts
     * are bounded the same way. `lowerBound`: the count may leave out records
     * the listing includes, so a listing short of one of those is not caught,
     * and the connection is not swept by default. A connection with no count,
     * or only a lower bound, is not swept unless the App says `sweep: true`
     * (glow-platform#83).
     */
    count?: {
        field: string;
        createdAt?: boolean;
        lowerBound?: boolean;
    };
    /**
     * The GraphQL type of the connection's nodes (`Product`), whose gids a
     * sweep looks up with `nodes(ids:)` before it deletes (confirm-by-id). For
     * a connection the Kit does not know, the sweep reads the type from the
     * gids its listing returned.
     */
    type?: string;
}
/**
 * Keyed on the connection, so an App model of any name on `connection:
 * "locations"` gets the same arguments as `shopifyLocation`
 * (glow-platform#83 item 5). Audited against the 2026-10 reference
 * (glow-platform#13, second review):
 *   products, productVariants, collections, orders, customers, inventoryItems: no argument with
 *     a filtering default (only `reverse`/`sortKey`, and `query`, which the Kit
 *     passes only for an App's own query or a reconcile's updated_at bound);
 *     orders' 60-day window without read_all_orders is the sweep rule below.
 *     A recording of real Shopify (test/golden-shopify/admin-api/sync-products.json,
 *     glow-platform#83) shows `products` with no arguments listing DRAFT,
 *     ARCHIVED and UNLISTED products along with ACTIVE ones.
 *   locations: `includeInactive` and `includeLegacy` default to false, hiding
 *     deactivated locations and fulfillment services' legacy locations, and
 *     its `query` takes no updated_at term.
 * `count`: the field a sweep compares its listing with before it deletes (the
 *   count guard, glow-platform#83). Each takes `limit` (default 10000; null
 *   is no cap, and a capped count answers precision AT_LEAST, which the guard
 *   refuses) and a `query` (introspection on 2026-10,
 *   test/golden-shopify/admin-api/sync-products.json, exchange
 *   introspection:counts; productVariantsCount from the reference,
 *   https://shopify.dev/docs/api/admin-graphql/2026-10/queries/productVariantsCount,
 *   read_products). `createdAt` bounds the count by
 *   `created_at:<'<run start>'`, the rows a sweep may delete; it is set where
 *   the reference documents that filter (products, productVariants, orders,
 *   customers).
 *   `locationsCount` takes no include arguments, and no recording shows
 *   whether it counts the deactivated and legacy locations the listing's
 *   arguments add. If it does not, a listing short of one of those passes
 *   the guard. So it is marked `lowerBound`, and `locations` is not swept
 *   unless the App says `sweep: true` (then the count still refuses a
 *   listing shorter than it), until a recording shows what it counts.
 *   `inventoryItemsCount` does not exist: inventoryItems has no count, so it
 *   is not swept unless the App says `sweep: true`, and neither is a
 *   connection the Kit does not know.
 * `type`: the node type of the connection's gids, for the sweep's
 *   confirm-by-id lookup (`nodes(ids:)`) before it deletes.
 */
export declare const SYNC_CONNECTIONS: Readonly<Record<string, SyncConnectionRules>>;
/** The unspread defaults, used when no App id is known (a bare `resolveSync`). */
export declare const DEFAULT_RECONCILE_CRON = "23 3 * * *";
export declare const DEFAULT_SWEEP_CRON = "53 3 * * 0";
/** How far the nightly pass spreads its Shops' first steps (default 30 minutes; at most 45, under the pass's one-hour stall bound). */
export declare const DEFAULT_SPREAD_MS: number;
export declare const MAX_SPREAD_MS: number;
/**
 * The App's default sync crons (glow-kit#103): the reconciliation daily in the
 * 03:00 UTC hour at a minute derived from the App id, and the sweep on Sundays
 * 30 minutes after it (as 03:23 and 03:53 were), so the Platform's Apps do not
 * all start their nightly passes in one minute.
 */
export declare function defaultSyncCrons(appId: string): {
    reconcile: string;
    sweep: string;
};
export declare const MAX_PAGE_SIZE = 250;
export interface ResolvedSyncModel {
    name: string;
    connection: string;
    topic: string;
    handler: WebhookHandler | null;
    deleteTopic: string | null;
    /** The full selection: `id updatedAt` plus the declared fields. */
    fields: string;
    toPayload: (node: Record<string, any>) => Record<string, unknown>;
    query: string | null;
    /** Arguments the list and bulk queries pass to the connection (`includeInactive: true, ...`), or null. */
    connectionArgs: string | null;
    /** The connection's count, which a sweep checks its listing against before deleting (SYNC_CONNECTIONS), or null. */
    count: {
        field: string;
        createdAt: boolean;
        lowerBound: boolean;
    } | null;
    /** The node type of the connection's gids (SYNC_CONNECTIONS `type`), for the sweep's confirm-by-id lookup; null: read from the listing. */
    nodeType: string | null;
    updatedAtFilter: boolean;
    version: string;
    /**
     * Whether a sweep deletes unlisted rows: true, false, or `"read_all_orders"`
     * (only when the Shop's granted scopes include it, read at run time). A
     * connection with no count, or only a lower bound (`locations`), defaults
     * to false (nothing would catch a short listing); the App's `sweep: true`
     * opts in.
     */
    sweep: boolean | "read_all_orders";
}
export interface ResolvedSync {
    models: ReadonlyMap<string, ResolvedSyncModel>;
    apiVersion: string | null;
    reconcileCron: string | null;
    sweepCron: string | null;
    pageSize: number;
    bulkAbovePages: number;
    pollIntervalMs: number;
    stepBudgetMs: number;
    /** The nightly pass spreads its Shops' first steps over this many ms. */
    spreadMs: number;
    subscriptions: SyncOptions["subscriptions"] | null;
}
export declare function resolveSync(options: SyncOptions, opts?: {
    webhooks?: ResolvedWebhooks | null;
    appId?: string;
}): ResolvedSync;
/** Whether a selection names `field` at its top level (`createdAt` in "title createdAt", not in "seo { createdAt }"). */
export declare function selectsField(fields: string, field: string): boolean;
/** gid://shopify/Product/123 → "123" (null when the id is not a Shopify gid). */
export declare function legacyIdOf(gid: unknown): string | null;
/**
 * A fetched node in the shape of Shopify's webhook payloads: `id` the numeric
 * id (a number while it is a safe integer), `admin_graphql_api_id` the gid,
 * every other key snake_cased one level deep (`updatedAt` → `updated_at`).
 * Values are left as GraphQL returns them (enums stay upper case: a REST
 * payload's `status: "active"` arrives as `"ACTIVE"`); an App whose handler
 * reads more than ids, versions and plain fields passes its own `toPayload`.
 */
export declare function defaultPayload(node: Record<string, any>): Record<string, unknown>;
