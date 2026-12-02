import type { Logger } from "pino";
import type { KitApi, KitConnections } from "../app/types.js";
import type { Queryable } from "../db/database.js";
/** Which way a webhook came in. `reconcile` is #13's refetch: stored and processed, never metered. */
export type WebhookDoor = "pubsub" | "https" | "reconcile";
/** The doors an App can mount. */
export type WebhookIngressDoor = Exclude<WebhookDoor, "reconcile">;
/** Shopify's mandatory compliance topics: stored and processed, never metered. */
export declare const COMPLIANCE_TOPICS: readonly string[];
/** A webhook as a door (or #13's reconcile) hands it to `storeWebhook`. */
export interface IncomingWebhook {
    /** X-Shopify-Webhook-Id: unique per delivery, the same on Shopify's retries of it. The dedupe key. */
    webhookId: string;
    /** X-Shopify-Event-Id: shared by every delivery one merchant action produced. With the topic and the resource, the key each event is counted and processed once under (glow-platform#58). */
    eventId: string | null;
    /** `products/update`. */
    topic: string;
    /** `shop.myshopify.com`, lower-cased. */
    shopDomain: string;
    apiVersion: string | null;
    triggeredAt: Date | null;
    door: WebhookDoor;
    /** The JSON body exactly as Shopify sent it (the bytes the HMAC covers, as text). */
    payload: string;
    /** Hex sha256 of the raw body bytes. The doors pass it; without it the store hashes `payload` as UTF-8. */
    bodySha256?: string;
}
/** A delivery whose key was already claimed with another body: stored and processed, not counted. Hashes only, never a body. */
export interface OtherBody {
    topic: string;
    eventId: string;
    resource: string;
    /** The inbox row that claimed the key (null if the claim was trimmed meanwhile). */
    firstInboxId: string | null;
    /** The claiming body's sha256 (null on a claim made before the fix round of glow-platform#58). */
    claimedSha256: string | null;
    sha256: string;
}
export type StoreResult = 
/**
 * A new row: `counted` is false for compliance topics, reconcile and a key
 * already claimed. `duplicateEvent`: the key was claimed with this body, so the
 * row is `ignored`. `otherBody`: claimed with another body, so the row is processed.
 */
{
    stored: true;
    inboxId: string;
    counted: boolean;
    duplicateEvent?: true;
    otherBody?: OtherBody;
}
/** The webhook id is already in the inbox (whatever its status): nothing stored, counted or enqueued. */
 | {
    stored: false;
    duplicate: true;
    inboxId: string | null;
}
/** The Shop reads uninstalled (glow-platform#85): nothing stored, counted or enqueued. */
 | {
    stored: false;
    dropped: "uninstalled";
    inboxId: null;
};
/**
 * Whether a delivery of `topic` for `shopDomain` is stored and handled
 * (glow-platform#85: src/lifecycle drops non-compliance deliveries for a Shop
 * that reads uninstalled). Runs in the store transaction, and again at the claim.
 */
export type AdmitFn = (db: Pick<Queryable, "query">, topic: string, shopDomain: string) => Promise<boolean>;
/** The monotonic upsert handlers get as `upsert` (see upsert.ts). */
export type UpsertFn = (model: string, record: Record<string, unknown>, options?: UpsertOptions) => Promise<UpsertResult>;
export interface UpsertOptions {
    /**
     * The field that orders versions of a record (default `shopifyUpdatedAt`,
     * Shopify's `updated_at`). A write lands only when the stored value is null
     * or not newer than this record's. `updatedAt` and `createdAt` are refused:
     * the Kit sets them to the time of each write.
     */
    version?: string;
    /**
     * The unique field the record is matched on (default `id`). Whatever the
     * field, a stored row that is not this Shop's (another Shop's, or one with
     * no Shop) is never written: the upsert throws an UpsertError and the event
     * goes dead.
     */
    on?: string;
}
export interface UpsertResult {
    /** False when the stored record is newer than this one (nothing was written). */
    written: boolean;
    id: string;
}
/** What a webhook handler receives. Mirrors what Gadget gave a Shopify-webhook-triggered action. */
export interface WebhookContext {
    topic: string;
    /** The parsed JSON body. */
    payload: any;
    /** The Shop the webhook is for: its domain, and its shopifyShop id when that row exists (else null). */
    shop: {
        domain: string;
        id: string | null;
    };
    webhookId: string;
    eventId: string | null;
    apiVersion: string | null;
    triggeredAt: Date | null;
    door: WebhookDoor;
    /** The inbox row's id (for `glow-kit webhooks replay <id>`). */
    inboxId: string;
    /** 1 on the first attempt; reset to 1 by a replay. */
    attempt: number;
    /**
     * Aborted when this attempt passes its timeoutMs (reason: the timeout error).
     * From then on `upsert` refuses every write, and a `transactional` attempt's
     * transaction is abandoned and rolls back. Nothing else is stopped: the Kit
     * cannot cancel a running promise, so pass the signal to `fetch` and other
     * cancellable calls, or check `signal.aborted` between steps. A handler that
     * ignores it keeps running after the timeout and can overlap its own retry
     * and, for `ordered: "shop"`, the Shop's next event.
     */
    signal: AbortSignal;
    /** The compat api as INTERNAL (the placeholder api when the App has no compat). */
    api: KitApi;
    logger: Logger;
    /**
     * INTERNAL's `connections`, with `connections.shopify.setCurrentShop(shop.id)`
     * already called when the Shop has a shopifyShop row: `connections.shopify.current`
     * is then a client for this webhook's Shop, else undefined. `{}` without compat.
     */
    connections: KitConnections;
    /** Monotonic upsert: the default way a handler writes a Shopify record. Needs compat. */
    upsert: UpsertFn;
    /** Gadget's `trigger` object, for ported code that reads it. */
    trigger: {
        type: "shopify_webhook";
        topic: string;
        payload: any;
        shopId: string | null;
    };
}
export type WebhookHandler = (ctx: WebhookContext) => unknown;
export interface WebhookHandlerSpec {
    handler: WebhookHandler;
    /**
     * "shop": this topic's events for one Shop run one at a time, in the order
     * they were stored, across every process (one pg-boss key_strict_fifo queue
     * keyed by Shop, shared by every ordered topic). A retrying event holds the
     * Shop's later ones; a dead one releases them. Other Shops are not held.
     * "One at a time" covers attempts that finish within timeoutMs: one that
     * outlives it and ignores `ctx.signal` keeps running beside the next.
     */
    ordered?: "shop";
    /** Run the handler and the processed mark in one compat transaction (8 s limit). Needs compat. Default false. */
    transactional?: boolean;
    /**
     * An attempt that runs longer than this fails and is retried (default 180 000 ms,
     * Gadget's action default), and `ctx.signal` aborts. See `WebhookContext.signal`
     * for what that does and does not stop.
     */
    timeoutMs?: number;
    /**
     * Where Shopify keeps this topic's subscription (#11):
     *   "app" (default): app-specific, in the App's Shopify config
     *     (`[[webhooks.subscriptions]]` in shopify.app.<env>.toml, generated by
     *     `glow-kit webhooks toml`), one subscription for every Shop.
     *   "shop": shop-specific, an Admin API subscription per Shop, created by
     *     `ensureShopSubscriptions` and never written to the TOML. For a topic
     *     whose filter or URI must differ per Shop, or one the TOML cannot carry.
     * A topic is one or the other, never both: both would deliver each event
     * twice, with two webhook ids (glow-platform#58).
     */
    subscription?: "app" | "shop";
    /**
     * Shopify's search-syntax filter: only matching events are delivered
     * (TOML `filter`, Admin API `filter`). Not for compliance topics.
     */
    filter?: string;
    /**
     * Only these payload fields are delivered (TOML `include_fields`, Admin API
     * `includeFields`). `updated_at` is always added: Shopify debounces identical
     * payloads, and the monotonic upsert orders versions by it (glow-shared#38).
     * Not for compliance topics.
     */
    includeFields?: readonly string[];
}
/** The Shopify configs the registry generates, one per environment (spec: "Shopify configs"). */
export type ShopifyConfigEnv = "production" | "dev" | "preview";
/**
 * Where one environment's subscriptions deliver.
 *   { pubsubTopic }: `pubsub://<project>:<topic>`, the Pub/Sub door. The topic
 *     is `<app id>-shopify-<suffix>` (glow-platform#12 creates it); the project
 *     defaults to glow-platform-prod-vg for production and glow-platform-dev-vg
 *     for dev and preview.
 *   { door: "https" }: the HTTPS door as a relative uri
 *     (`uri = "/_kit/webhooks/https"`), which Shopify CLI appends to the
 *     config's application_url, so the subscription follows whatever host the
 *     config is deployed with (a preview tag). The generator requires that
 *     application_url to be a bare origin (no path), because the CLI joins
 *     the two as text rather than resolving the uri.
 */
export type WebhookDelivery = {
    pubsubTopic: string;
    pubsubProject?: string;
} | {
    door: "https";
};
/** `defineApp({ webhooks })`. */
export interface WebhooksOptions {
    /**
     * Handlers by Shopify topic (`products/update`). The App's subscriptions are
     * generated from these keys, plus the three compliance topics (#11).
     */
    handlers?: Record<string, WebhookHandler | WebhookHandlerSpec>;
    /** Doors to mount (default both): `POST /_kit/webhooks/pubsub` and `POST /_kit/webhooks/https`. */
    doors?: readonly WebhookIngressDoor[];
    /**
     * Where each environment's subscriptions deliver (#11). An environment with
     * no entry cannot be generated, except preview, which defaults to the
     * HTTPS door.
     */
    delivery?: Partial<Record<ShopifyConfigEnv, WebhookDelivery>>;
    /**
     * The webhook `api_version` (`2026-10`): the payload shape handlers get.
     * Shopify serialises every event, app-specific or shop-specific, at the
     * App's configured `[webhooks] api_version`; it cannot be set per
     * subscription. When set, the generated config carries it; when unset, the
     * config keeps its own.
     *
     * The doors take only this version (glow-platform#64): a delivery whose
     * X-Shopify-API-Version is anything else, or missing, is acked and
     * quarantined, never stored. So an App that mounts a door must declare it
     * (the module refuses to start otherwise), and it must match the deployed
     * config's `api_version`.
     */
    apiVersion?: string;
    /**
     * Earlier versions the doors still take while an upgrade overlaps: deploy
     * the App with the new `apiVersion` and the old one here, then the Shopify
     * config (`shopify app deploy`), then drop this. Each entry must look like
     * an API version. Default none.
     */
    acceptApiVersions?: readonly string[];
}
/** A handler as the processor uses it. */
export interface ResolvedHandler {
    topic: string;
    handler: WebhookHandler;
    ordered: boolean;
    transactional: boolean;
    timeoutMs: number;
    subscription: "app" | "shop";
    filter: string | null;
    /** With `updated_at` added; null when the declaration has none (every field). */
    includeFields: readonly string[] | null;
}
