import { Transform, type TransformCallback } from "node:stream";
import { type FileStore } from "../files/index.js";
import type { Queryable } from "../db/database.js";
import type { ModelPlan } from "./rows.js";
import type { ExportDatabase, ExportEvent, ExportManifest, FileTally, SourceFile } from "./types.js";
/** Refresh a URL with less than this left. */
export declare const URL_REFRESH_MARGIN_MS: number;
/** Gadget's file URLs live 3 hours; assumed when a URL does not say. */
export declare const DEFAULT_URL_TTL_MS: number;
/** A URL's identity without its credential: origin and path. */
export declare function sourceIdentity(url: string): string;
/** When a signed URL expires, from its own fields (V4 X-Goog-Date + X-Goog-Expires, V2 Expires); null when it does not say. */
export declare function urlExpiry(url: string): Date | null;
/** The CRC32C Cloud Storage sends in `x-goog-hash: crc32c=…,md5=…`, if any. */
export declare function sourceCrc32c(headers: Headers): string | null;
/** Passes bytes through, keeping their CRC32C and count. */
export declare class Crc32cStream extends Transform {
    crc: number;
    bytes: number;
    _transform(chunk: Buffer, _enc: BufferEncoding, done: TransformCallback): void;
    get base64(): string;
}
/** What a file field holds in the App's row once copied (compat's StoredFile). */
export interface StoredFileValue {
    key: string;
    fileName?: string;
    mimeType?: string;
    size: number;
}
/** What a source row's file value says: its identity (URL origin and path, or a hash of the value), its URL if it has one, and its name and type. */
export interface RawFile {
    identity: string;
    file: SourceFile | null;
    fileName: string | null;
    mimeType: string | null;
    byteSize: number | null;
}
export declare function rawFile(raw: unknown): RawFile | null;
/**
 * The Shop id a record's files are keyed under, by the model's scope rule
 * ("global" for a global model). null when the row has no Shop: such a file
 * is not copied (`unscoped`), since a key with no Shop in it is one
 * shop/redact's prefix delete would never reach.
 */
export declare function shopIdFor(db: Pick<ExportDatabase, "query">, manifest: ExportManifest, plan: ModelPlan, row: Record<string, unknown>): Promise<string | null>;
/**
 * The Shop a record's files would be keyed under now, read from the Kit's own
 * row (shopIdFor reads the source row the page carried). null when the row has
 * no Shop, or the Kit no longer holds it.
 */
export declare function kitShopIdFor(db: Pick<ExportDatabase, "query">, manifest: ExportManifest, plan: ModelPlan, recordId: string): Promise<string | null>;
/** One planned file, as the copier needs it. */
export interface PlannedFile {
    recordId: string;
    field: string;
    column: string;
    /** The Shop the file is keyed under ("global" for a global model). */
    shopId: string;
    destKey: string;
    fileName: string | null;
    mimeType: string | null;
    expectedSize: number | null;
    /** The URL the page carried, if any. */
    url: SourceFile | null;
}
/**
 * Record the page's files in kit.file_migration and return those still to
 * copy. A file whose source is unchanged keeps its row (and dest key); one
 * whose source changed is planned again under a new key, as is one a
 * redaction or a missing row stopped (`redacted`, `row_gone`) or that had no
 * Shop (`unscoped`), now that its row was written again. A file whose row has
 * no Shop is recorded `unscoped`, with no key, and not copied.
 */
export declare function planFiles(tx: Pick<ExportDatabase, "query">, opts: {
    app: string;
    manifest: ExportManifest;
    plan: ModelPlan;
    rows: Array<Record<string, unknown>>;
    shopIds: Map<string, string | null>;
    copiedBefore?: string;
}): Promise<{
    pending: PlannedFile[];
    planned: number;
    skipped: number;
    unscoped: number;
}>;
export interface CopyContext {
    app: string;
    db: ExportDatabase;
    store: FileStore;
    plan: ModelPlan;
    /** Fresh URLs for these records' file fields (the source's fileUrls). */
    refresh: (ids: string[]) => Promise<Map<string, Record<string, SourceFile | null>>>;
    fetch: typeof fetch;
    now: () => number;
    concurrency: number;
    refreshMarginMs: number;
    /** Tries per file when the network fails (a reset, a timeout); an HTTP refusal is not retried. Default 3. */
    attempts?: number;
    /** Waits between those tries (tests pass a fake). */
    sleep?: (ms: number) => Promise<void>;
    /**
     * Called before every request that reaches Gadget: each URL refresh, and
     * each download from a Gadget host. It throws (the run's ExportLimitError)
     * to stop the page there.
     */
    gadgetRequest?: (kind: "refresh" | "download") => void;
    /** Failed URL refreshes a page may make before its remaining files are marked failed. Default 2. */
    maxRefreshFailures?: number;
    /** Retries per download answered 429/500/502/503/504. Default 4. */
    statusRetries?: number;
    /**
     * Whether the file's Shop is redacted (shop/redact, not refused, the Kit's
     * Shop row not installed), checked inside the caller's transaction, under
     * the Shop row's lock. Absent: the App has no Shop model.
     */
    shopRedacted?: (tx: Queryable, shopId: string) => Promise<boolean>;
    /**
     * The Shop the Kit's row belongs to now (kitShopIdFor), read inside the
     * caller's transaction after the row is locked. A row the Kit moved to
     * another Shop since the file was planned is not pointed at a copy keyed
     * under the old one (glow-platform#137 B).
     */
    shopOf?: (tx: Queryable, recordId: string) => Promise<string | null>;
    /** Runs a transaction again on a deadlock or serialization failure (the run's retryTransient). */
    retry?: <T>(fn: () => Promise<T>) => Promise<T>;
    onEvent?: (e: ExportEvent) => void;
}
/** The request limit refused a request: stop the page, and leave the files not yet done as they are. */
export declare class CopyStopped extends Error {
    readonly reason: unknown;
    constructor(reason: unknown);
}
/** How long to wait before retry `n` (1-based): the source's Retry-After (seconds or a date), else 1 s doubling. */
export declare function retryWaitMs(retryAfter: string | null, n: number, now: number): number;
/** Copy a page's pending files, `concurrency` at a time. URL refreshes are shared across the page. */
export declare function copyPage(ctx: CopyContext, files: PlannedFile[], tally: FileTally): Promise<void>;
