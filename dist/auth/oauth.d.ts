import type { FastifyInstance, FastifyRequest } from "fastify";
import type { Logger } from "pino";
import { type GrantHook } from "./grant.js";
import type { ShopifyAuth } from "./service.js";
export declare const INSTALL_PATH = "/_kit/auth/install";
export declare const CALLBACK_PATH = "/_kit/auth/callback";
export interface OAuthOptions {
    /** Scopes to request (Partner Dashboard / TOML scopes). */
    scopes?: readonly string[];
    /** Default true. */
    embedded?: boolean;
    /** Where to send the merchant after the token is stored. Default: the embedded App URL from `host`, else "/". */
    afterAuth?: (shop: string, request: FastifyRequest) => string;
}
export interface OAuthConfig extends OAuthOptions {
    apiKey: string;
    apiSecret: string;
    /** SHOPIFY_APP_URL: the App's public base URL (the redirect_uri host). */
    appUrl: string;
    service: ShopifyAuth;
    logger: Logger;
    /** The grant hook (#85), read per callback: it runs once the token is stored. */
    grant?: () => GrantHook | undefined;
}
export declare function registerOAuthRoutes(fastify: FastifyInstance, cfg: OAuthConfig): void;
