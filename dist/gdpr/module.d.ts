import type { Logger } from "pino";
import type { Manifest } from "../codegen/types.js";
import type { Database } from "../db/database.js";
import type { FileStore } from "../files/index.js";
import type { KitApi, KitConnections, KitModule } from "../app/types.js";
import type { WebhookHandlerSpec } from "../webhooks/types.js";
import { type CustomerHashKey } from "./customer-hash.js";
import { type GdprMapOptions, type RedactionPlan } from "./map.js";
import { type CustomerRef, type PurgeSettings } from "./redact.js";
/** The Kit job that runs one purge pass. */
export declare const GDPR_PURGE_ACTION = "kit:gdpr-purge";
/** Its queue (`kit.gdpr`). No concurrency limit: each request's lease keeps its passes one at a time. */
export declare const GDPR_QUEUE = "gdpr";
export declare const GDPR_ENV: {
    readonly GDPR_PURGE_BATCH_SIZE: "Rows per shop/redact delete statement (default 5000).";
    readonly GDPR_PURGE_PASS_MS: "How long one shop/redact purge pass runs before the next pass takes over (default 240000).";
    readonly GDPR_PURGE_LEASE_MS: "How long a purge pass's claim lasts without a batch renewing it; a killed pass is resumed after it (default pass + 60000).";
};
/** What `gdpr.onDataRequest` receives. */
export interface DataRequestContext {
    /** kit.gdpr_requests id. */
    requestId: string;
    shop: {
        domain: string;
        id: string | null;
    };
    customer: CustomerRef;
    /** Per mapped model, how many of the customer's rows the Shop holds. */
    counts: Record<string, number>;
    /** The customer's rows per mapped model (at most `limit` each, default 10 000). */
    collect(opts?: {
        limit?: number;
    }): Promise<Record<string, Record<string, unknown>[]>>;
    /** Shopify's payload, as delivered. */
    payload: any;
    files(): FileStore;
    api: KitApi;
    connections: KitConnections;
    logger: Logger;
}
export interface GdprOptions extends GdprMapOptions {
    /**
     * The App's export for customers/data_request. Shopify expects the merchant
     * to receive the customer's data within 30 days. Without a hook the Kit
     * records the request (status `awaiting_export`) and logs a warning.
     * A throw fails the delivery, which the inbox retries.
     */
    onDataRequest?: (ctx: DataRequestContext) => unknown;
    /** Purge tuning; GDPR_PURGE_* env wins. */
    purge?: Partial<PurgeSettings>;
}
interface Runtime {
    db: Database;
    files: () => FileStore;
    plan: RedactionPlan | null;
    logger: Logger;
    settings: PurgeSettings;
    /** Where the Shop's background jobs live (kit#66: shop/redact deletes them). */
    jobsSchema: string;
    /** Keys for the customers/redact email and phone hashes (customer-hash.ts), from the App's Shopify API secrets. */
    hashKeys: CustomerHashKey[];
    ready(): Promise<void>;
    enqueuePass(requestId: string, id: string, startAt?: Date): Promise<void>;
}
/** Where the handlers find their server: keyed by the server's api object (one per running App). */
export type GdprRuntimes = WeakMap<object, Runtime>;
export declare function createGdprRuntimes(): GdprRuntimes;
/** The Kit's three compliance handlers, for `webhooks.handlers`. */
export declare function complianceHandlers(runtimes: GdprRuntimes, options?: GdprOptions): Record<string, WebhookHandlerSpec>;
export interface GdprModuleOptions {
    gdpr: GdprOptions | undefined;
    manifest: Manifest | undefined;
    runtimes: GdprRuntimes;
}
/** Resolve the purge settings: env, then the App's options, then the defaults. */
export declare function purgeSettings(env: Record<string, string | undefined>, options?: Partial<PurgeSettings>): PurgeSettings;
/** The Kit module behind the pre-wired handlers: the table, the purge job, and the resume sweep on start. */
export declare function gdprModule(opts: GdprModuleOptions): KitModule;
export {};
