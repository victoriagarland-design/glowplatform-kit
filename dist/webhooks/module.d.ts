import type { KitModule } from "../app/types.js";
import { type ProcessorCompat } from "./process.js";
import { type AdmitFn, type ResolvedHandler, type WebhooksOptions } from "./types.js";
import { HTTPS_PATH, PUBSUB_PATH } from "./paths.js";
export { HTTPS_PATH, PUBSUB_PATH };
/** Fixed answers. Nothing else is ever sent by a door. */
export declare const DOOR_ANSWER: Readonly<{
    stored: "stored";
    duplicate: "duplicate";
    dropped: "dropped";
    badRequest: "bad request";
    unauthorized: "unauthorized";
    tooLarge: "too large";
    unavailable: "unavailable";
}>;
export declare const WEBHOOKS_ENV: {
    readonly WEBHOOKS_STARTUP_TIMEOUT_MS: "How long startup waits for inbox tables and queues before listening in degraded mode (default 2000 ms).";
    readonly WEBHOOKS_STORE_TIMEOUT_MS: "How long a door waits for the inbox write to commit before answering 503 (default 4000; Shopify allows 5 s).";
    readonly WEBHOOKS_DOOR_CONCURRENCY: "Webhook stores one process runs at once, waiting for a connection included; past it a door answers 503 with Retry-After at once (default 8 × DB_POOL_MAX).";
    readonly WEBHOOKS_USAGE_FLUSH_MS: "How often counted webhooks are written to kit.usage_daily (default 1000 ms; also on shutdown). A crash that skips shutdown loses at most this much metering.";
    readonly WEBHOOKS_QUARANTINE_FLUSH_MS: "How often the doors write their quarantine counts to kit.webhook_quarantine (default 10000).";
    readonly SHOPIFY_API_SECRET: "The app's client secret: the HMAC key Shopify signs webhooks with. Both doors need it (the Pub/Sub door answers 503 without it).";
    readonly SHOPIFY_API_SECRET_PREVIOUS: "Optional, comma-separated: earlier client secrets still accepted while a rotation overlaps.";
    readonly KIT_PUSH_AUDIENCE: "gcp, Pub/Sub door: the OIDC audience the push subscription's token carries (its push endpoint URL unless set otherwise).";
    readonly KIT_PUSH_SERVICE_ACCOUNT: "gcp, Pub/Sub door: the service account email the push subscription signs as.";
    readonly WEBHOOKS_CUTOVER: "on: mount every door webhooks.doors lists, while subscriptions move between Pub/Sub and HTTPS. Default off: only the door this environment's delivery uses (GLOW_ENV picks it).";
};
export interface WebhooksModuleOptions {
    /** Private sync routing keys, available to the processor only. */
    reconcileHandlers?: ReadonlyMap<string, ResolvedHandler> | undefined;
    webhooks: WebhooksOptions;
    /** compat's pieces the processor uses; absent for an App without compat. */
    compat?: ProcessorCompat | undefined;
    /** False in worker mode: the processor and health run, the doors are not mounted. */
    mountDoors: boolean;
    /** glow-platform#85's gate: a delivery it refuses is not stored (door) or not handled (claim). */
    admit?: AdmitFn | undefined;
}
export declare function webhooksModule(opts: WebhooksModuleOptions): KitModule;
