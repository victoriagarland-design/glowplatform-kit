import type { ShopifyConfigEnv, WebhooksOptions } from "./types.js";
/** The config file each environment's Shopify app is deployed from, relative to the App root (`--file` overrides). */
export declare const SHOPIFY_CONFIG_FILES: Readonly<Record<ShopifyConfigEnv, string>>;
/** `source` (the current shopify.app.<env>.toml) with its webhook subscriptions regenerated for `app`. */
export declare function generateShopifyConfig(app: {
    id: string;
    webhooks?: WebhooksOptions;
}, env: ShopifyConfigEnv, source: string): string;
/**
 * The Pub/Sub topics `source` (a committed shopify.app.<env>.toml) delivers to
 * that are not Platform id `platformId`'s own (`<id>-shopify-<suffix>`, the
 * check checkTopicBelongsToApp makes at start): a topic copied from another
 * App's config, caught in CI rather than at deploy (glow-kit#246).
 */
export declare function foreignConfigTopics(source: string, platformId: string): string[];
