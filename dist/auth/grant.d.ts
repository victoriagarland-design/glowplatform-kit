import type { FastifyReply, FastifyRequest } from "fastify";
import { ShopifyAuthError } from "./errors.js";
/** App Bridge retries once with a fresh session token when a 401 carries this header. */
export declare const RETRY_INVALID_SESSION_HEADER = "x-shopify-retry-invalid-session-request";
/**
 * A grant: the Kit holds a working offline token for `shop`, through a
 * session-token request or the OAuth callback. `fresh` is true when this
 * grant got the token from Shopify just now (a token exchange or OAuth),
 * false when a stored one served. `reexchange` (session-token requests only)
 * swaps the stored token for a new one from the request's session token.
 */
export interface ShopGrant {
    shop: string;
    fresh: boolean;
    source: "session_token" | "oauth";
    reexchange?: () => Promise<void>;
}
/**
 * What runs on every grant: the install lifecycle (#85, src/lifecycle), which
 * defineApp wires when the App's compat has shopifyShop. An error that carries
 * `grantStatus` and `code` is answered with them (a 401 also carries the App
 * Bridge retry header); a ShopifyAuthError as the exchange's are; anything else
 * as 503 install_failed, which the next request retries.
 */
export type GrantHook = (grant: ShopGrant) => Promise<void>;
/** Answer a ShopifyAuthError from the exchange or a grant hook. */
export declare function refuseAuthError(request: FastifyRequest, reply: FastifyReply, shop: string, error: ShopifyAuthError): Promise<void>;
/** Answer a grant hook's error (see GrantHook). */
export declare function refuseGrant(request: FastifyRequest, reply: FastifyReply, shop: string, error: unknown): Promise<void>;
