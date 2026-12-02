export declare const GOOGLE_CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs";
export declare const GOOGLE_ISSUERS: string[];
/** How long past its expiry the last good key set still verifies while Google's endpoint fails. */
export declare const STALE_KEY_GRACE_MS: number;
export interface OidcExpectation {
    audience: string;
    email: string;
}
/** `unavailable`: Google's keys could not be fetched, so the token could not be checked (not that it is bad). */
export type OidcResult = {
    ok: true;
    email: string;
} | {
    ok: false;
    reason: string;
    unavailable?: true;
};
export declare class GoogleIdTokenVerifier {
    #private;
    private readonly deps;
    constructor(deps?: {
        fetch?: typeof fetch;
        now?: () => number;
        certsUrl?: string;
    });
    verify(token: string, expect: OidcExpectation): Promise<OidcResult>;
}
