import type { ExportSource, SourceFile, SourcePage } from "./types.js";
export declare const GADGET_MAX_PAGE = 250;
/** The longest wait between attempts, whatever Retry-After asks. */
export declare const MAX_RETRY_WAIT_MS = 60000;
/** Each request is abandoned (and retried) after this long. */
export declare const REQUEST_TIMEOUT_MS = 60000;
/** Credits per request and per DB read, from Gadget's documented pricing (as glow-shared#35 used it). */
export declare const CREDITS_PER_REQUEST = 0.1;
export declare const CREDITS_PER_DB_READ = 0.05;
export declare const CREDITS_BASIS = "estimate: 0.1 credit per request + 0.05 per DB read, Gadget's documented pricing; not reconciled against Gadget's usage dashboard";
/** Estimated Gadget credits for this many requests and DB reads. An estimate only: Gadget's dashboard is the bill. */
export declare function estimateCredits(requests: number, dbReads: number): number;
/** True for a URL served by Gadget itself (`*.gadget.app`, `*.gadget.dev`): a download from it is a Gadget request. */
export declare function isGadgetUrl(url: string): boolean;
/**
 * The Internal API endpoint of one Gadget environment. `development` is
 * `https://<app>--development.gadget.app`; `production` is the App's own
 * `https://<app>.gadget.app`; any other named environment is
 * `https://<app>--<env>.gadget.app`. The exporter never asks for anything but
 * development; the token handover (glow-platform#87) names its environment.
 */
export declare function gadgetEndpoint(app: string, environment?: string): string;
export interface GadgetSourceOptions {
    /** The Gadget App slug (`priceglow`): the source reads `https://<app>--development.gadget.app`. */
    app: string;
    /** The Gadget environment to read (default `development`; a cutover's final export reads `production`). */
    environment?: string;
    /** A Gadget API key for that environment. Kept in memory only. */
    key: string;
    fetch?: typeof fetch;
    /** Attempts per request on 429/5xx/GGT_RATE_LIMIT/network errors. Default 6. */
    attempts?: number;
    /** Base backoff in ms (doubles each attempt). Default 500. */
    backoffMs?: number;
    /** Pause between requests in ms, to stay well inside Gadget's rate limits. Default 0. */
    spacingMs?: number;
    sleep?: (ms: number) => Promise<void>;
    /** Per-request timeout in ms. Default REQUEST_TIMEOUT_MS. */
    timeoutMs?: number;
}
export declare class GadgetSourceError extends Error {
    readonly code?: string | undefined;
    constructor(message: string, code?: string | undefined);
}
/** Refuse anything but a query document (this module writes every document itself). */
export declare function assertQueryDocument(query: string): void;
export interface GraphqlBody<T> {
    data?: T;
    errors?: Array<{
        message: string;
        path?: Array<string | number>;
        extensions?: {
            code?: string;
        };
    }>;
}
export declare class GadgetInternalSource implements ExportSource {
    #private;
    readonly label: string;
    readonly endpoint: string;
    constructor(opts: GadgetSourceOptions);
    requests(): Record<string, number>;
    /** The run's request limit, checked before every request (retries included). */
    setRequestGate(gate: (() => void) | undefined): void;
    /** DB reads, as Gadget's pricing counts them: one per list page and file-URL query answered, one per model counted. */
    dbReads(): number;
    count(models: string[]): Promise<Record<string, number | null>>;
    /**
     * One read-only query of a caller's own (`glow-kit compare`, src/compare):
     * through the same queue, backoff, request gate, key scrubbing and first-answer
     * environment check as this source's own reads. `query` must select
     * `gadgetMeta { environmentSlug }` when this source has not been verified yet
     * (count() verifies it, and compare counts first). `dbReads` is what Gadget's
     * pricing counts for it: one per root list or record read.
     */
    query<T extends Record<string, unknown>>(bucket: string, query: string, variables: Record<string, unknown> | undefined, dbReads: number): Promise<GraphqlBody<T>>;
    /**
     * One read-only query sent exactly once and timed (`glow-kit compare
     * --timing`): the same queue, request gate, read-only guard (the source's
     * fetch) and request count as query(), but no retry and no backoff, since a
     * retry would hide what the first attempt took. A non-2xx answer, a
     * GraphQL error, no data, a timeout or a network failure comes back as a
     * failed sample with a code, never as a throw; only the gate (the request
     * limit) throws. The source must have been verified (its first answer
     * reported the environment's slug) before anything is timed.
     */
    timedQuery(bucket: string, query: string, variables: Record<string, unknown> | undefined, dbReads: number, timeoutMs: number): Promise<{
        ms: number;
        ok: boolean;
        code?: string;
    }>;
    /** The key scrubbed out of `text` (for a caller's own error messages). */
    scrub(text: string): string;
    listPage(model: string, opts: {
        first: number;
        after: string | null;
        select: string[];
        ids?: string[];
    }): Promise<SourcePage>;
    fileUrls(model: string, fields: string[], ids: string[]): Promise<Map<string, Record<string, SourceFile | null>>>;
}
