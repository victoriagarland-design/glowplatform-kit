import type { FastifyRequest } from "fastify";
import type { ScopeRule } from "../codegen/types.js";
export type Principal = {
    kind: "internal";
} | {
    kind: "shop";
    shopId: string;
    /** Global models this Shop's role may read (compat sets it from the App's permissions). */
    readableGlobals?: ReadonlySet<string>;
};
export declare const INTERNAL: Principal;
/**
 * What `resolveShop` decides about one `/_kit/rpc` request.
 *   { shopId }                       the request speaks for this Shop
 *   { refuse: "unauthenticated" }    no credentials (403 GGT_PERMISSION_DENIED, as Gadget's `unauthenticated` role)
 *   { refuse: "invalidKey" }         credentials shaped like a Gadget API key that are not one (403 GGT_INVALID_API_KEY)
 */
export type ShopResolution = {
    shopId: string;
} | {
    refuse: "unauthenticated" | "invalidKey";
};
/**
 * The seam between `/_kit/rpc` and Shopify auth (glow-platform#9). The Kit
 * does no JWT work here: #9's session-token verifier plugs in as this
 * function (see README, "Tenancy"). Until then, an App that mounts compat
 * without one gets `refuseAll`, so every browser call is unauthenticated.
 */
export type ResolveShop = (request: FastifyRequest) => ShopResolution | Promise<ShopResolution>;
export declare const refuseAll: ResolveShop;
/** Thrown by `requireShopId` and by scope checks; compat turns it into GGT_PERMISSION_DENIED. */
export declare class TenancyError extends Error {
    readonly code = "GGT_PERMISSION_DENIED";
    readonly statusCode = 403;
    constructor(message: string);
}
/** The Shop a principal speaks for. Throws for the internal principal, which speaks for none. */
export declare function requireShopId(principal: Principal): string;
export interface ScopeTarget {
    name: string;
    table: string;
    scope: ScopeRule;
    /** column key → Postgres column name */
    column(key: string): string;
}
/**
 * The SQL condition that limits `alias` (a row of `model`) to what `principal`
 * may see, or null when nothing limits it. `param` adds a bind value and
 * returns its placeholder; `lookup` finds another model for `via` paths.
 */
export declare function scopeCondition(model: ScopeTarget, alias: string, principal: Principal, param: (value: unknown) => string, lookup: (name: string) => ScopeTarget | undefined): string | null;
/** The Shop column key of a model, if rows of it carry their Shop directly (root: "id"). */
export declare function shopColumnOf(rule: ScopeRule): string | null;
/** The part of #9's verified session `resolveShop` reads (`request.shopifySession`, set by `requireSessionToken`). */
export interface VerifiedShopSession {
    /** The Shop's myshopify domain, from the session token's verified `dest` claim. */
    shop: string;
}
/**
 * The resolver #9 wires in: the Shop is the one named by the request's
 * *verified* session (`request.shopifySession.shop`, which #9's
 * `requireSessionToken` preHandler sets from the token's `dest` claim), looked
 * up to its Shop record id by `findShopId`. It never reads `?shop=`, a header
 * or the body, which a caller controls. No session → unauthenticated; a
 * session for a Shop the App has no record of → unauthenticated too.
 */
export declare function shopFromVerifiedSession(findShopId: (domain: string) => Promise<string | null>): ResolveShop;
