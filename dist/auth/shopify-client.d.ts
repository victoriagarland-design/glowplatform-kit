import { ShopifyAuthError } from "./errors.js";
import type { TokenSet } from "./store.js";
export declare const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
export declare const OFFLINE_TOKEN_TYPE = "urn:shopify:params:oauth:token-type:offline-access-token";
export declare const ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token";
export declare const DEFAULT_SHOPIFY_TIMEOUT_MS = 10000;
export declare const DEFAULT_CONNECT_RETRY_MS = 20000;
export declare const DEFAULT_CONNECT_TIMEOUT_MS = 5000;
export interface ShopifyEndpointOptions {
    /**
     * Base URL for a Shop's endpoints. Default `https://<shop>`. Seam A tests
     * point it at the recorded Shopify they start; production never sets it.
     */
    origin?: (shop: string) => string;
    /** fetch to use (default globalThis.fetch). */
    fetch?: typeof fetch;
    /** Per-request timeout (default 10 s; well inside the 60 s idle-in-transaction guardrail the lock runs under). */
    timeoutMs?: number;
    /** How long to keep retrying a request that failed to connect (default 20 s; 0: never). See the top of this file. */
    connectRetryMs?: number;
    /**
     * How long one attempt may take to connect before it counts as a failure to
     * connect, and is retried (default 5 s; never more than half of `timeoutMs`,
     * so it always fires before the attempt's own timeout).
     */
    connectTimeoutMs?: number;
}
export type TokenGrant = "refresh" | "migrate" | "id_token" | "authorization_code";
export interface ShopifyClientConfig extends ShopifyEndpointOptions {
    apiKey: string;
    apiSecret: string;
    now?: () => number;
}
export declare class ShopifyClient {
    private readonly cfg;
    constructor(cfg: ShopifyClientConfig);
    originOf(shop: string): string;
    /** Map a real Shopify URL (`https://<shop>/...`) onto the configured origin. */
    route(url: string): string;
    /**
     * fetch() against Shopify, retrying only a failure to connect (see the top of
     * this file). Each attempt gets its own timeout unless the caller passed a
     * signal; a caller's abort stops the retries.
     */
    /** The connect timeout in effect: `connectTimeoutMs` (default 5 s), capped at half the per-attempt timeout. */
    get connectTimeoutMs(): number;
    fetch(url: string, init: RequestInit): Promise<Response>;
    refresh(shop: string, refreshToken: string): Promise<TokenSet>;
    migrate(shop: string, nonExpiringToken: string): Promise<TokenSet>;
    exchangeSessionToken(shop: string, sessionToken: string): Promise<TokenSet>;
    private tokenRequest;
}
/**
 * Whether a failed token-endpoint answer's status decides its class whatever
 * the body says: 429 and 5xx (retry), 402 and 423 (a frozen store), a 401 to a
 * refresh or a migration (the token presented is dead), and a 400 to a token
 * exchange (bad_request, which the session route answers with App Bridge's
 * retry: a stale ID token). classify() reads the body only for the rest: a
 * 403's emptiness, a 400's `invalid_grant` or `invalid_subject_token`, any
 * 4xx's `invalid_grant` on a refresh.
 */
export declare function statusDecides(grant: TokenGrant, status: number): boolean;
/** Turn a failed token-endpoint answer into the right ShopifyAuthError. `unread` is why its body could not be read, if it could not. */
export declare function classify(shop: string, grant: TokenGrant, status: number, body: Record<string, unknown>, text: string, secrets: string[], unread?: string): ShopifyAuthError;
/** Validate a token response and turn its lifetimes into absolute times (measured from when the request was sent). */
export declare function parseTokenResponse(shop: string, grant: TokenGrant, body: Record<string, unknown>, sentAt: number): TokenSet;
/** A request that never connected, after `attempts` tries over `elapsedMs`. Its cause is the last failure. */
export declare class ShopifyConnectError extends Error {
    readonly attempts: number;
    readonly elapsedMs: number;
    constructor(cause: unknown, attempts: number, elapsedMs: number);
}
/**
 * Did this fetch fail before any byte of the request was sent? fetch wraps the
 * socket error as `TypeError("fetch failed", { cause })`; with several
 * addresses (happy eyeballs) the cause is an AggregateError of one per address,
 * and it counts only when every one of them is a connect failure.
 */
export declare function isConnectFailure(error: unknown): boolean;
