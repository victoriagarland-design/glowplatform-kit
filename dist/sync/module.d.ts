import type { KitModule } from "../app/types.js";
import type { GadgetRecord } from "../compat/client/index.js";
import type { Schema } from "../compat/schema.js";
import type { ScheduleEntry } from "../jobs/types.js";
import { type Principal } from "../tenancy/index.js";
import { type AdminGraphqlClient } from "../webhooks/subscriptions.js";
import type { ResolvedHandler, WebhooksOptions } from "../webhooks/types.js";
import { type ResolvedSync } from "./declare.js";
import { SyncService } from "./service.js";
import type { SyncOptions } from "./types.js";
/** The Kit's own schedules for `sync`: the nightly reconciliation and the weekly sweep (each off when its cron is false). */
export declare function syncSchedules(resolved: ResolvedSync): ScheduleEntry[];
export interface SyncModuleOptions {
    sync: SyncOptions;
    webhooks: WebhooksOptions;
    /** The App's manifest schema (compat's). */
    schema: Schema;
    /** #9's Admin client, read when first needed: `() => shopifyAuth.service`. */
    auth: () => AdminGraphqlClient;
    /** Injected for tests: the bulk JSONL download, and the wait inside a throttled step. */
    fetch?: typeof fetch;
    sleep?: (ms: number) => Promise<void>;
    /**
     * The Shop's granted scopes (comma-separated), for the `read_all_orders`
     * sweep rule. Default: the stored token set's (`auth().info(shop).scope`)
     * when the Admin client is #9's auth service.
     */
    scopes?: (shop: string) => Promise<string | null>;
}
export interface SyncModule extends KitModule {
    /** Private reconcile handlers for the shared inbox processor; never ingress or subscriptions. */
    readonly handlers: ReadonlyMap<string, ResolvedHandler>;
    /** The service, once the module has registered. */
    readonly service: SyncService;
}
export declare function syncModule(opts: SyncModuleOptions): SyncModule;
/**
 * compat's SyncHook: Gadget's shopifySync (`run`, also `api.shopifySync.run`),
 * abortSync (`abort`, also `api.shopifySync.abort`) and globalShopifySync
 * (`global`), on the Kit's runs.
 *
 *   run     the Shop's `models` (declared ones only; all when the field is
 *           absent, none when it is an empty list): a backfill, or a reconcile
 *           from `syncSince` when it is set.
 *   abort   cancel the Shop's active run. With a run id (the one `run`
 *           answered, `api.shopifySync.abort(id)`), only that run, and only
 *           while it is active: an id that already ended cancels nothing and
 *           answers `{ runId: null, status }` with its status.
 *   global  every installed Shop: a reconcile from `syncSince` (or from each
 *           model's last full fetch). `models: []` (what the Apps'
 *           scheduledShopifySync passes, since no enabled model is sync-only)
 *           queues nothing.
 *
 * Which Shop: a Shop's session (`principal.kind === "shop"`) always syncs its
 * own Shop, and naming another is refused. The backend (internal) names it by
 * `shop` / `shopId` (the shopifyShop id, `_link` or `id`) first, then by
 * `domain` only when that is a myshopify.com domain: the Apps pass
 * `record.domain`, which is shopifyShop.domain, the custom domain for most
 * live Shops.
 *
 * Each answers `{ runId, queued }` (`global`: `{ shops, queued }`); the work
 * runs on the `sync` queue, not inside the calling action.
 */
export declare function compatSyncHook(service: () => SyncService, logger?: {
    warn(obj: object, msg: string): void;
}): (kind: "run" | "abort" | "global", params: Record<string, unknown>, record?: GadgetRecord, principal?: Principal) => Promise<unknown>;
