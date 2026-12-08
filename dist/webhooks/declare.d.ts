import { type ResolvedHandler, type ShopifyConfigEnv, type WebhookIngressDoor, type WebhooksOptions } from "./types.js";
export declare const WEBHOOK_DOORS: readonly WebhookIngressDoor[];
/** The environments a Shopify config is generated for (spec: "one per environment"). */
export declare const SHOPIFY_CONFIG_ENVS: readonly ShopifyConfigEnv[];
/** The Google Cloud project each environment's Pub/Sub topic lives in (`-vg`: `glow-platform-prod` is taken globally). */
export declare const DEFAULT_PUBSUB_PROJECTS: Readonly<Record<ShopifyConfigEnv, string>>;
/** Where an environment's subscriptions deliver, as a Shopify subscription `uri`. */
export type ResolvedDelivery = 
/** `pubsub://<project>:<topic>`. */
{
    kind: "pubsub";
    project: string;
    topic: string;
    uri: string;
}
/** The HTTPS door as a relative uri, appended to the config's application_url (absolute for the Admin API: see shopSubscriptionUri). */
 | {
    kind: "https";
    path: string;
    uri: string;
};
export interface ResolvedWebhooks {
    handlers: ReadonlyMap<string, ResolvedHandler>;
    doors: readonly WebhookIngressDoor[];
    /** Declared (or defaulted) delivery per environment; an environment missing here cannot be generated. */
    delivery: ReadonlyMap<ShopifyConfigEnv, ResolvedDelivery>;
    /** The declared webhook api_version, or null to keep the config's own. */
    apiVersion: string | null;
    /** `acceptApiVersions`: earlier versions the doors still take during an upgrade. */
    acceptApiVersions: readonly string[];
    /** The environments `delivery` names (not preview's HTTPS default): what selectDoors infers from without GLOW_ENV. */
    declaredDelivery: ReadonlySet<ShopifyConfigEnv>;
}
export declare function resolveWebhooks(options: WebhooksOptions, opts?: {
    appId?: string;
}): ResolvedWebhooks;
/** A Platform App id's shape (glow-platform ops/lib/app-id.sh): 3 to 20 lower-case letters or digits, starting with a letter. */
export declare function isPlatformAppId(id: string): boolean;
/** `topic` is one of Platform id `id`'s own: `<id>-shopify-<suffix>`, the whole name (glow-platform#170). */
export declare function isPlatformAppTopic(topic: string, id: string): boolean;
/** How a Platform id's topics are named, for messages. */
export declare function platformTopicShape(id: string): string;
/**
 * The Platform id this process runs as: `GLOW_APP_ID` when a release sets it,
 * otherwise the Cloud Run service name `a-<id>` the Platform always gives an
 * App's service. null where neither says (local, tests, a worker pool).
 */
export declare function platformAppIdOf(env: {
    GLOW_APP_ID?: string | undefined;
    K_SERVICE?: string | undefined;
}): string | null;
/**
 * Where the Platform id is known, the topic this environment delivers to must be
 * that App's own (`<Platform id>-shopify-<suffix>`): the Platform's push
 * subscription, alert and IAM are all keyed on it (glow-platform ops/webhooks/
 * setup.sh), so another App's topic, or the defineApp id used by mistake,
 * would deliver nothing here. Throws at start, not on the first missing event.
 */
export declare function checkTopicBelongsToApp(resolved: Pick<ResolvedWebhooks, "delivery">, env: {
    GLOW_ENV?: string | undefined;
    GLOW_APP_ID?: string | undefined;
    K_SERVICE?: string | undefined;
    GLOW_DEV_ENVIRONMENT?: string | undefined;
}): void;
export declare const WEBHOOKS_CUTOVER = "WEBHOOKS_CUTOVER";
/**
 * The doors this process mounts (glow-platform#58): one per App by default.
 * Two doors open at once let one Shopify event arrive twice (an HTTPS
 * subscription left behind after the move to Pub/Sub, or a stranger's), so
 * the door is the one this environment's subscriptions deliver to:
 *
 *   0. A Dev Environment (GLOW_DEV_ENVIRONMENT, glow-platform#726): the HTTPS
 *      door only, whatever GLOW_ENV and WEBHOOKS_CUTOVER say. Its machine is
 *      off Google Cloud, so no Pub/Sub push reaches it: webhooks arrive over
 *      HTTPS at its own host, made with its own Shopify record's secret.
 *   1. WEBHOOKS_CUTOVER=on: every door `webhooks.doors` lists, for the window
 *      in which the subscriptions move from one door to the other.
 *   2. GLOW_ENV names an environment with a delivery: that delivery's door.
 *      Preview's default is the HTTPS door.
 *   3. Otherwise, the one door every declared delivery uses.
 *   4. No delivery declared: every listed door (nothing says which is used).
 *
 * Declared deliveries on both doors with no GLOW_ENV to choose between them is
 * a configuration error, as is any WEBHOOKS_CUTOVER value but on or off.
 */
export declare function selectDoors(resolved: Pick<ResolvedWebhooks, "doors" | "delivery" | "declaredDelivery">, env: {
    GLOW_ENV?: string | undefined;
    WEBHOOKS_CUTOVER?: string | undefined;
    GLOW_DEV_ENVIRONMENT?: string | undefined;
}): {
    doors: readonly WebhookIngressDoor[];
    why: string;
};
