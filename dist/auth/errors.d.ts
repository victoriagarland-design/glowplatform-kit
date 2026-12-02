/**
 * Why a Shop's Shopify access failed.
 *
 * Terminal (stored on the Shop; no call reaches Shopify again until a new token
 * set arrives through token exchange, OAuth or an import, or an operator runs
 * clearTerminal):
 *   - `reauth_required`: Shopify refused the refresh token or the migration
 *     subject token (401 invalid_request, `invalid_grant` with any 4xx, 400
 *     invalid_subject_token): it was replaced, expired or revoked, or the App
 *     was uninstalled. A token exchange made with a newer ID token retires every
 *     other refresh token for the Shop (#35 spike), Gadget's or ours, which
 *     answers invalid_grant. The Shop "needs exchange": background calls fail
 *     closed without calling Shopify, and the merchant's next verified session
 *     exchanges a new token set. Also stored when the Admin API answers 401 to a
 *     token that cannot be refreshed.
 *   - `shop_unavailable`: Shopify refused the Shop itself at the token endpoint:
 *     402 or 423 (a frozen store), or 403 with an empty body (a closed or
 *     fraud-closed store). A 403 that carries a body is `bad_request` instead,
 *     since a credential or IP-allowlist mistake on our side also answers 403.
 *     On the Admin API only 402 and 423 count: an Admin API 403 also means a
 *     missing scope, or (from 2027-04-01) a non-expiring token.
 *
 * Not stored:
 *   - `no_token`: the Kit holds no token set for this Shop.
 *   - `busy`: another holder kept the Shop's refresh lock past the lock timeout,
 *     or every token-call slot of this process stayed taken that long. Retry.
 *   - `shopify_unreachable`: a timeout, network error, 429 or 5xx, after which
 *     the refresh token presented is still valid (shopify.dev,
 *     implement-token-exchange); or an answer whose body could not be read (it
 *     stalled past the timeout, or was cut off) where the body would decide: a
 *     2xx, a 403 (empty or not), a 400 to a refresh or a migration, or another
 *     4xx. Nothing in it says the token or the Shop is dead, so retry: the
 *     retry reads the answer again. A 401 to a refresh or a migration, a 400 to
 *     a token exchange (`bad_request` with `shopifyStatus` 400, so the session
 *     route still asks App Bridge for a fresh ID token), a 402 and a 423 are
 *     classified on their status whether the body was read or not
 *     (statusDecides).
 *   - `refusal_held`: Shopify refused this Shop terminally, but the circuit
 *     breaker is open: so many other Shops were marked terminal just before
 *     that it suspects our side (a rotated secret, an IP allowlist), and it
 *     stays open until a token call succeeds or an operator resets it. The
 *     refusal is not stored; the next call asks Shopify again.
 *   - `invalid_response`: Shopify answered 2xx with something that is not a token set.
 *   - `bad_request`: Shopify answered another 4xx; a bug on our side, not retried.
 */
export type ShopifyAuthErrorCode = "reauth_required" | "shop_unavailable" | "no_token" | "busy" | "shopify_unreachable" | "refusal_held" | "invalid_response" | "bad_request";
export declare const TERMINAL_CODES: ReadonlySet<ShopifyAuthErrorCode>;
export declare class ShopifyAuthError extends Error {
    readonly code: ShopifyAuthErrorCode;
    readonly shop: string;
    /**
     * HTTP status Shopify answered with, when there was one. Not named `status`
     * on purpose: Fastify would send that as the App's own response status.
     */
    readonly shopifyStatus?: number;
    /** Shopify's own error code (`invalid_request`, `invalid_subject_token`, ...), when it sent one. */
    readonly shopifyError?: string;
    /**
     * How long Shopify asked us to wait before calling this Shop's Admin API
     * again (a 429's Retry-After, or an open per-Shop breaker), when it said.
     */
    readonly retryAfterMs?: number;
    /** True for `busy` and `shopify_unreachable`: the same call may succeed later. */
    readonly retryable: boolean;
    /** True for `reauth_required` and `shop_unavailable`: stored, and no retry loop. */
    readonly terminal: boolean;
    constructor(code: ShopifyAuthErrorCode, shop: string, message: string, extra?: {
        shopifyStatus?: number;
        shopifyError?: string;
        retryAfterMs?: number;
    });
}
/** A session token (App Bridge ID token) that is missing, malformed, forged, expired or for someone else. */
export declare class SessionTokenError extends Error {
    /** Machine-readable reason: `missing`, `malformed`, `alg`, `signature`, `expired`, `not_yet_valid`, `audience`, `issuer`, `destination`. */
    readonly reason: string;
    constructor(reason: string, message: string);
}
/** The token keyring (KIT_TOKEN_KEYS) is missing or malformed, or a ciphertext names a key it does not hold. */
export declare class TokenKeyError extends Error {
    constructor(message: string);
}
/**
 * The database's auth tables lack something this Kit reads or writes (an older
 * table, a hand-made one), and the running role could not add it. Boot fails
 * with it, and every auth call and /health keep failing with it, naming what is
 * missing, instead of a 42703 on the first write that needs the column.
 */
export declare class AuthSchemaError extends Error {
    readonly missing: readonly string[];
    constructor(missing: readonly string[], cause?: unknown);
}
/**
 * Replace every occurrence of each secret in `text` with `[redacted]`, and cap
 * the length. Used on anything Shopify sends back before it goes into an error
 * message, so an echoed token cannot reach the logs that way.
 */
export declare function scrub(text: string, secrets: ReadonlyArray<string | null | undefined>, max?: number): string;
