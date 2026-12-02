export interface SessionTokenClaims {
    iss: string;
    dest: string;
    aud: string;
    sub?: string;
    exp: number;
    nbf: number;
    iat?: number;
    jti?: string;
    sid?: string;
    [claim: string]: unknown;
}
export interface VerifiedSession {
    /** The Shop's myshopify domain, from `dest`. */
    shop: string;
    /** The Shopify staff user id (`sub`), when present. */
    userId?: string;
    /** Shopify's session id (`sid`), when present. */
    sessionId?: string;
    claims: SessionTokenClaims;
}
export interface VerifyOptions {
    /** The app's client id: `aud` must equal it. */
    apiKey: string;
    /** The app's client secret: the HS256 key. A list allows a secret rotation window. */
    apiSecret: string | readonly string[];
    /** Seconds of clock skew tolerated on exp and nbf (default 5). */
    clockSkewSeconds?: number;
    /** Current time in ms (tests). */
    now?: number;
}
export declare const DEFAULT_CLOCK_SKEW_SECONDS = 5;
/** Verify a session token; returns the Shop and claims, or throws SessionTokenError. */
export declare function verifySessionToken(token: string | null | undefined, opts: VerifyOptions): VerifiedSession;
/** The bearer token from an Authorization header, or null. */
export declare function bearerToken(header: string | string[] | undefined): string | null;
/** Sign a session token: for tests and the recorded Shopify (Shopify signs the real ones). */
export declare function signSessionToken(claims: Record<string, unknown>, secret: string, header?: Record<string, unknown>): string;
