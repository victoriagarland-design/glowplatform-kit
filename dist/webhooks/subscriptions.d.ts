import { type ResolvedWebhooks } from "./declare.js";
import type { ShopifyConfigEnv, WebhooksOptions } from "./types.js";
/** The Admin GraphQL call the Kit's auth service makes (`shopifyAuth(...).service.graphql`). */
export interface AdminGraphqlClient {
    graphql<T = unknown>(shop: string, query: string, variables?: Record<string, unknown>, 
    /** `cost`: the query's expected cost, so the client can wait for the Shop's bucket to hold it. */
    opts?: {
        apiVersion?: string;
        cost?: number;
    }): Promise<{
        data?: T;
        errors?: unknown;
        extensions?: unknown;
    }>;
}
export interface EnsureShopSubscriptionsOptions {
    /** The Kit's Admin client (#9): `auth.service`. */
    auth: AdminGraphqlClient;
    /** The App (its id and `webhooks` declaration). */
    app: {
        id: string;
        webhooks?: WebhooksOptions;
    };
    /** Which Shopify config this deployment serves: shop-specific topics deliver where its config does. */
    environment: ShopifyConfigEnv;
    /** The App's public origin (SHOPIFY_APP_URL); needed when this environment delivers to the HTTPS door. */
    appUrl?: string;
    /**
     * This deployment is a Dev Environment (GLOW_DEV_ENVIRONMENT, glow-platform#726):
     * shop-specific topics deliver to the HTTPS door at `appUrl` (its own host),
     * whatever `environment`'s delivery says, since no Pub/Sub push reaches it.
     */
    devEnvironment?: boolean;
    /** List and plan only. */
    dryRun?: boolean;
    /**
     * The cutover is done: the generated config for this environment is live
     * (`shopify app deploy` has run) and Gadget no longer serves this App.
     * Required before any Gadget subscription is deleted, whatever its topic:
     * until then, one on an app-wide topic may be the Shop's only subscription
     * for it, and the others are how Gadget still receives their topics.
     * Without it every Gadget delete is planned but reported skipped
     * (`config_not_confirmed`); creates run either way. Never pass it before
     * the cutover.
     */
    configDeployed?: boolean;
    /**
     * Admin API version for the calls (default: the declared
     * `webhooks.apiVersion`, then the client's), so the topic enum matches the
     * config's. It does not pick the payload version: Shopify serialises every
     * event at the App's configured `[webhooks] api_version` ("You can't specify
     * it per subscription", webhookSubscriptionCreate, 2026-10).
     */
    apiVersion?: string;
    /** Retries per call for THROTTLED and retryable errors (default 5). */
    maxRetries?: number;
    /** Injected for tests (default setTimeout). */
    sleep?: (ms: number) => Promise<void>;
    /** Injected for tests, with `sleep` (default Date.now). */
    now?: () => number;
}
export interface ListedSubscription {
    id: string;
    /** Shopify's enum: `PRODUCTS_UPDATE`. */
    topic: string;
    uri: string;
    filter: string | null;
    includeFields: readonly string[];
}
export type PlannedAction = {
    action: "create";
    topic: string;
    uri: string;
    filter: string | null;
    includeFields: readonly string[] | null;
} | {
    action: "delete";
    id: string;
    topic: string;
    uri: string;
};
export interface ActionResult {
    action: "create" | "delete";
    /** `products/update` for a create, Shopify's enum for a delete. */
    topic: string;
    uri: string;
    /** The created subscription's id, or the deleted one's. */
    id?: string;
    status: "done" | "failed" | "skipped";
    /** Why it failed or was skipped: a Kit or Shopify code (`THROTTLED`, `reauth_required`, `user_error`, `create_failed`, `config_not_confirmed`...). */
    error?: {
        code: string;
        message: string;
        field?: readonly string[];
    };
}
export interface EnsureShopSubscriptionsResult {
    shop: string;
    dryRun: boolean;
    /** The list succeeded and every action was done. */
    ok: boolean;
    /** Distinct subscriptions listed (all pages, deduped by id). */
    listed: number;
    plan: PlannedAction[];
    /** One per planned action; empty on a dry run. */
    results: ActionResult[];
    /** Listed subscriptions left alone. */
    kept: ListedSubscription[];
    /** Listed subscriptions to this App's own target for a topic its config delivers app-wide (each event twice: #58). Never deleted. */
    doubled: ListedSubscription[];
    /** Set when the list failed: nothing was planned or written. */
    error?: {
        code: string;
        message: string;
    };
    /** GraphQL requests made, retries included. */
    calls: number;
}
/**
 * True when `uri` delivers to Gadget: an http(s) URL whose host is a
 * subdomain of gadget.app, or an https URL on Gadget 1.7's ingress
 * (`webhooks.gadget-services.net`, a path under `/shopify/`, and exactly one
 * `domain` parameter that is a bare `*.gadget.app` host name). Parsed, never
 * substring-matched.
 */
export declare function isGadgetAppUri(uri: unknown): boolean;
/** The Admin API `uri` a shop-specific subscription for this environment gets. */
export declare function shopSubscriptionUri(resolved: ResolvedWebhooks, env: ShopifyConfigEnv, appId: string, appUrl?: string, devEnvironment?: boolean): string;
export declare function ensureShopSubscriptions(shop: string, options: EnsureShopSubscriptionsOptions): Promise<EnsureShopSubscriptionsResult>;
