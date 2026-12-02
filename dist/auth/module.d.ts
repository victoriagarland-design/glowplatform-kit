import type { FastifyReply, FastifyRequest } from "fastify";
import type { KitModule } from "../app/types.js";
import type { AdminGuardOptions } from "./admin-guard.js";
import type { TokenEndpointOptions } from "./token-guard.js";
import { type GrantHook } from "./grant.js";
import { type OAuthOptions } from "./oauth.js";
import { ShopifyAuth } from "./service.js";
import { type VerifiedSession } from "./session-token.js";
import type { ShopifyEndpointOptions } from "./shopify-client.js";
export declare const SHOPIFY_AUTH_ENV: readonly ["SHOPIFY_API_KEY", "SHOPIFY_API_SECRET", "KIT_TOKEN_KEYS", "SHOPIFY_APP_URL"];
export { RETRY_INVALID_SESSION_HEADER } from "./grant.js";
export type { GrantHook, ShopGrant } from "./grant.js";
declare module "fastify" {
    interface FastifyRequest {
        /** Set by requireSessionToken: the verified session token's Shop and user. */
        shopifySession: VerifiedSession | null;
        /**
         * Set by requireSessionToken: an Admin GraphQL call for the session's Shop.
         * If the stored token turns out to be dead (a reinstall), it exchanges this
         * request's session token and retries, so the merchant's first load works.
         */
        shopifyGraphql: ShopifyGraphql | null;
    }
    interface FastifyInstance {
        shopifyAuth?: ShopifyAuth;
    }
}
export type ShopifyGraphql = <T = unknown>(query: string, variables?: Record<string, unknown>, opts?: {
    apiVersion?: string;
}) => Promise<{
    data?: T;
    errors?: unknown;
    extensions?: unknown;
}>;
export interface ShopifyAuthOptions {
    /** Scopes the OAuth fallback requests. */
    scopes?: readonly string[];
    /** Admin API version for service.graphql() (default 2026-10). */
    apiVersion?: string;
    /** Turn non-expiring tokens into expiring pairs on first use (default true). */
    migrateNonExpiring?: boolean;
    /** Refresh when less than this is left on the access token (default 300 s). */
    refreshMarginSeconds?: number;
    /** How long a caller waits for another holder of a Shop's lock (default 15 s). */
    lockTimeoutMs?: number;
    /** Session-token clock skew in seconds (default 5). */
    clockSkewSeconds?: number;
    /** Terminal-marking circuit breaker (default 5 other Shops in 900 s; false: off). See the README. */
    terminalBreaker?: {
        shops?: number;
        windowSeconds?: number;
    } | false;
    /**
     * Shopify token calls (each holding a pooled connection) one process runs at
     * once (default half of DB_POOL_MAX, at least 1). Kept below the pool size so
     * stalled Shops cannot starve other Shops' reads.
     */
    maxLockedCalls?: number;
    /**
     * The per-Shop Admin API breaker and waits (glow-kit#102): `breakerFailures`
     * (default 5) consecutive failures open a Shop's breaker for
     * `breakerCooldownMs` (30 000); a 429's Retry-After or the cost bucket is
     * waited out for at most `maxWaitMs` (5 000). See the README.
     */
    adminApi?: AdminGuardOptions;
    /**
     * Shopify's token endpoint (glow-kit#102): a Shop whose refresh failed is not
     * refreshed again for `refreshCooldownMs` (default 15 000) and keeps using its
     * stored token meanwhile; token calls failing for `breakerFailures`
     * (default 5) different Shops in a row open a process-wide breaker for
     * `breakerCooldownMs` (30 000). See the README.
     */
    tokenEndpoint?: TokenEndpointOptions;
    /** The OAuth fallback routes under /_kit/auth/ (default on). false: no routes. */
    oauth?: false | OAuthOptions;
    /**
     * Where Shopify is. Production leaves this unset (`https://<shop>`); Seam A
     * tests point it at the recorded Shopify they start. Deliberately not an env
     * var, so no deploy setting can send tokens somewhere else.
     */
    shopify?: ShopifyEndpointOptions;
    /** Clock (tests). */
    now?: () => number;
}
export interface ShopifyAuthModule extends KitModule {
    /** The running service. Throws before the App has started. */
    readonly service: ShopifyAuth;
    /**
     * Fastify preHandler: verifies `Authorization: Bearer <session token>`, sets
     * request.shopifySession, and makes sure the Kit holds an offline token for
     * the Shop (token exchange when it holds none, or only a terminal one).
     * Refuses with 401 and the App Bridge retry header.
     */
    readonly requireSessionToken: (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
    /** Set the grant hook (#85); buildServer sets it for an App whose compat has shopifyShop. The last one set runs, as the last register()'s service is the one used. */
    onGrant(hook: GrantHook): void;
}
export declare function shopifyAuth(options?: ShopifyAuthOptions): ShopifyAuthModule;
