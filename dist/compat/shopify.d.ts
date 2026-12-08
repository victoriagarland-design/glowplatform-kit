import type { ShopifyAuth } from "../auth/service.js";
import type { ShopStatus } from "../auth/store.js";
import type { ConnectionsFactory } from "./engine.js";
import type { Schema } from "./schema.js";
import type { Runner } from "./tx.js";
export declare function withLifecycleShop<T>(shopId: string, fn: () => Promise<T>): Promise<T>;
export interface ShopLookup {
    /** The shopifyShop id whose myshopifyDomain is `domain`, or null. */
    idOf(domain: string): Promise<string | null>;
    /** The myshopifyDomain of shopifyShop `id`, or null. */
    domainOf(id: string): Promise<string | null>;
}
export declare function shopLookup(schema: Schema, runner: Runner): ShopLookup;
/** A Gadget-shaped Shopify client: `graphql(query, variables)` resolves to `data` and throws on GraphQL errors. */
export interface ShopifyClient {
    graphql<T = any>(query: string, variables?: Record<string, unknown>): Promise<T>;
}
export declare class ShopifyGraphqlError extends Error {
    readonly shop: string;
    readonly errors: unknown;
    constructor(shop: string, errors: unknown);
}
/** What `connections.shopify.tokenStatus` answers: the stored status, or `"no_token"`. */
export type ShopTokenStatus = ShopStatus | "no_token";
export interface ShopifyConnectionsOptions {
    /** #9's running service (`auth.service`; read lazily, as it exists only once the App has started). */
    service: () => ShopifyAuth;
    lookup: ShopLookup;
    /** SHOPIFY_API_KEY / SHOPIFY_API_SECRET, for `currentClientId`, `apiKeys`, `currentClientSecret`. */
    env: Record<string, string | undefined>;
    /** The models `defineApp({ sync })` declares (#13): `enabledModels`. */
    syncModels?: readonly string[];
}
export declare function shopifyConnections(options: ShopifyConnectionsOptions): ConnectionsFactory;
