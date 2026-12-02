import { type SubscriptionBlock } from "./registry.js";
/** The file cannot be rewritten as it stands; the message says what to change. */
export declare class ShopifyConfigError extends Error {
    name: string;
}
export interface ShopifyConfigWebhooks {
    /** The generated `[[webhooks.subscriptions]]` tables, in order. */
    blocks: readonly SubscriptionBlock[];
    /** Set `api_version` to this; null keeps the file's own (or writes the default when it has none). */
    apiVersion: string | null;
}
/** Rewrites `source` (a shopify.app.<env>.toml) to carry `webhooks`. */
export declare function rewriteShopifyConfig(source: string, webhooks: ShopifyConfigWebhooks): string;
/**
 * The Pub/Sub topics `source`'s `[[webhooks.subscriptions]]` deliver to (the
 * `<topic>` of each `pubsub://<project>:<topic>` uri), in file order, each once.
 * What `webhooks toml --check --platform-id` holds to the App's own (glow-kit#246).
 */
export declare function configPubsubTopics(source: string): string[];
/** The generated tables as lines (no newlines), with one blank line between tables. */
export declare function renderSubscriptionBlocks(blocks: readonly SubscriptionBlock[]): string[];
/** The value `webhooks.subscriptions` parses to for these blocks. */
export declare function subscriptionValues(blocks: readonly SubscriptionBlock[]): Array<Record<string, unknown>>;
/** A unified diff (3 lines of context) of two texts, or "" when they are equal. */
export declare function unifiedDiff(before: string, after: string, labels: {
    from: string;
    to: string;
}, context?: number): string;
