import { inspect } from "node:util";
/** One timed request's outcome. `code` names a failure (`http_503`, `timeout`, `network`, `graphql_GGT_INTERNAL_ERROR`, `no_data`). */
export interface Sample {
    ms: number;
    ok: boolean;
    code?: string;
}
export type Sampler = () => Promise<Sample>;
export type Side = "gadget" | "platform";
export interface TimingCase {
    name: string;
    gadget: Sampler;
    platform: Sampler;
    /** Set when the case cannot be timed (no row for the Shop to read, a model the manifest lacks): reported, never sent. */
    skip?: string;
}
export interface SideSummary {
    samples: number;
    ok: number;
    failed: number;
    /** Failed samples by code. */
    failures: Record<string, number>;
    /** Over the successful samples; null when the side is not measured. */
    medianMs: number | null;
    p95Ms: number | null;
}
export interface CaseTiming {
    case: string;
    /** skipped: the case could not be asked for this Shop (no row to read); nothing was sent for it. */
    status: "measured" | "not measured" | "skipped";
    reason?: string;
    /** The warm-up requests' outcomes (discarded from every figure). */
    warmup?: {
        gadget: string;
        platform: string;
    };
    gadget: SideSummary;
    platform: SideSummary;
    /** Platform / Gadget, for the median and the 95th percentile; null unless measured. */
    ratio: {
        median: number | null;
        p95: number | null;
    };
}
export interface TimingResult {
    complete: boolean;
    error?: string;
    samplesPerSide: number;
    cases: CaseTiming[];
    /** Every successful sample of the measured cases, pooled per side. */
    overall: {
        cases: number;
        gadget: SideSummary;
        platform: SideSummary;
        ratio: {
            median: number | null;
            p95: number | null;
        };
    };
}
/** A side is measured when at least this share of its samples succeeded. */
export declare const MIN_OK_SHARE = 0.8;
export declare const DEFAULT_SAMPLES = 10;
export declare const MIN_SAMPLES = 5;
export declare const MAX_SAMPLES = 200;
export declare const DEFAULT_TIMEOUT_MS = 10000;
/** The successful samples a side needs to be measured. */
export declare function minOk(samples: number): number;
/** The median: the middle value, or the mean of the two middle values for an even count. Null for none. */
export declare function median(values: readonly number[]): number | null;
/** The p-th percentile by nearest rank: the smallest value with at least p% of the values at or below it. Null for none. */
export declare function percentile(values: readonly number[], p: number): number | null;
export declare function summarise(samples: readonly Sample[], measured: boolean): SideSummary;
/** Thrown by a sampler (or `stop`) to end the run part-way: the request limit, a login or token about to expire. */
export declare class TimingStopped extends Error {
    name: string;
}
export interface RunTimingOptions {
    samples: number;
    onProgress?: (line: string) => void;
    /** Checked before each request: throws TimingStopped (or anything) to end the run, which then returns what it has. */
    checkStop?: () => void;
}
/**
 * Time every case: a warm-up per side (discarded), then `samples` pairs,
 * alternating which side goes first. A sampler that throws ends the run
 * (complete: false); a failed request is a sample, not a throw.
 */
export declare function runTiming(cases: readonly TimingCase[], opts: RunTimingOptions): Promise<TimingResult>;
/** How long a minted token lives (Shopify's own live one minute). */
export declare const MINTED_TOKEN_SECONDS = 60;
/**
 * Mints Shopify session tokens for exactly one Shop, named when it is made:
 * HS256 with the App's client secret, `aud` the client id, `iss`
 * `https://<shop>/admin`, `dest` `https://<shop>`, `nbf` 5 s back (the Kit
 * allows 5 s of skew each way), `exp` 60 s ahead, a fresh `jti`. No `sub` or
 * `sid`: there is no staff user behind it. `mint()` refuses any other Shop.
 * The secret is held in a private field and never rendered: inspecting or
 * serialising a minter shows the Shop only.
 */
export declare class SessionTokenMinter {
    #private;
    readonly shop: string;
    constructor(opts: {
        shop: string;
        apiKey: string;
        secret: string;
        now?: () => number;
    });
    /** A fresh token for `shop`, which must be the Shop this minter was made for. */
    mint(shop: string): string;
    /** Text with the secret and anything shaped like a JWT taken out. */
    scrub(text: string): string;
    toJSON(): unknown;
    [inspect.custom](): string;
}
/** `text` with each secret, and every JWT-shaped string, replaced. */
export declare function scrubSecrets(text: string, secrets: readonly string[]): string;
export interface PlatformSamplerOptions {
    /** `<App URL>/_kit/rpc`. */
    url: string;
    /** The RPC request body, as the browser's client sends it. */
    body: string;
    /** A fresh session token per request. */
    token: () => string;
    fetch: typeof fetch;
    timeoutMs: number;
}
/** One `POST /_kit/rpc` per sample, a fresh token each time. A 2xx with a JSON `data` is a success. */
export declare function platformSampler(o: PlatformSamplerOptions): Sampler;
/** A thrown fetch as a code: `timeout` for an abort by the timeout, else `network`. Never the message (it could quote a URL). */
export declare function failureCode(e: unknown): string;
/** The Platform's base URL, checked: https (http only for this machine), no path, query or login. Returns the origin. */
export declare function platformOrigin(raw: string): string;
