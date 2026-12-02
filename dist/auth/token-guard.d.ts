import { ShopifyAuthError } from "./errors.js";
export interface TokenEndpointOptions {
    /** How many different Shops' token calls must fail in a row, with no answer between, to open the breaker (default 5; 0: no breaker). */
    breakerFailures?: number;
    /** How long an open breaker fails token calls before it lets a trial through (default 30 000 ms). */
    breakerCooldownMs?: number;
    /** How long a Shop whose refresh failed is not refreshed again (default 15 000 ms; 0: no cooldown). */
    refreshCooldownMs?: number;
}
export declare const DEFAULT_TOKEN_BREAKER_FAILURES = 5;
export declare const DEFAULT_TOKEN_BREAKER_COOLDOWN_MS = 30000;
export declare const DEFAULT_REFRESH_COOLDOWN_MS = 15000;
/** A ticket from `admit`: `report` the outcome with it, or `release` it when the call ended in an error of ours. */
export interface TokenAdmission {
    readonly shop: string;
    readonly trial: boolean;
}
export declare class TokenGuard {
    #private;
    readonly now: () => number;
    constructor(opts: TokenEndpointOptions, now: () => number);
    /** Milliseconds until the Shop may be refreshed again; 0 when it may now. */
    coolingFor(shop: string): number;
    /** A refresh for the Shop failed without Shopify refusing the token. */
    refreshFailed(shop: string): void;
    /** A token call for the Shop stored a new token set. */
    refreshSucceeded(shop: string): void;
    /** Throws `shopify_unreachable` while the breaker is open; otherwise a ticket for one token call. */
    admit(shop: string): TokenAdmission;
    /** How the call went: `null` for a token set, else the ShopifyAuthError it ended in. */
    report(a: TokenAdmission, error: ShopifyAuthError | null): void;
    /** The call ended without reaching an outcome (an error of ours): let the next call be the trial. */
    release(a: TokenAdmission): void;
    /** For logs and tests. */
    state(): {
        open: boolean;
        shops: number;
        openUntil: number | null;
    };
}
/**
 * Whether a token call's error says the endpoint did not serve us: a network
 * error or timeout, a 5xx, an unreadable answer, a 2xx that is not a token set.
 * A 429 is an answer (Shopify is serving, and slowing us down), and so is every
 * refusal.
 */
export declare function endpointFailed(error: ShopifyAuthError): boolean;
