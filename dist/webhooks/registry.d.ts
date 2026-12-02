import type { ResolvedDelivery, ResolvedWebhooks } from "./declare.js";
import { type ResolvedHandler, type ShopifyConfigEnv } from "./types.js";
/**
 * The webhook api_version a config gets when neither the declaration nor the
 * config names one. The same version the Kit's Admin client calls by default
 * (auth's DEFAULT_ADMIN_API_VERSION; a unit test keeps them equal).
 */
export declare const DEFAULT_WEBHOOK_API_VERSION = "2026-10";
/** One `[[webhooks.subscriptions]]` table. */
export interface SubscriptionBlock {
    /** Sorted. Empty only in a compliance-only block. */
    topics: readonly string[];
    /** The three compliance topics, in the first block only. */
    complianceTopics: readonly string[];
    uri: string;
    filter: string | null;
    includeFields: readonly string[] | null;
}
export interface WebhookRegistry {
    /** Handled topics Shopify delivers app-wide from the App's config, sorted (compliance topics excluded). */
    appTopics: readonly ResolvedHandler[];
    /** Handled topics subscribed per Shop by ensureShopSubscriptions, sorted. */
    shopTopics: readonly ResolvedHandler[];
    /** Always all three, whether or not the App handles them. */
    complianceTopics: readonly string[];
}
export declare function webhookRegistry(resolved: ResolvedWebhooks): WebhookRegistry;
/** Where `env`'s subscriptions deliver; throws with the fix when the declaration has no entry for it. */
export declare function deliveryFor(resolved: ResolvedWebhooks, env: ShopifyConfigEnv, appId?: string): ResolvedDelivery;
/**
 * The `[[webhooks.subscriptions]]` tables for one environment's config, in a
 * fixed order so the output is stable:
 *   1. every app-specific topic with no filter and no include_fields, sorted,
 *      with the compliance topics (`compliance_topics`) in the same table, as
 *      Shopify's own examples write it;
 *   2. then one table per topic that carries a filter or include_fields, by
 *      topic. Both are written in that topic's payload fields, so they are
 *      never shared between topics.
 */
export declare function subscriptionBlocks(resolved: ResolvedWebhooks, env: ShopifyConfigEnv, appId?: string): SubscriptionBlock[];
/** Shopify's enum for a topic: `products/update` -> `PRODUCTS_UPDATE`. */
export declare function topicEnum(topic: string): string;
