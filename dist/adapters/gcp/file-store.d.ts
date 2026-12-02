import { Readable } from "node:stream";
import { type CopyOptions, type FileBody, type FileInfo, type FileStore, type ListOptions, type ListPage, type PutOptions, type SignedUrl, type SignedUrlOptions } from "../../files/index.js";
export declare const GCS_HOST = "https://storage.googleapis.com";
export declare const IAM_CREDENTIALS = "https://iamcredentials.googleapis.com/v1";
export declare const GCS_RANGE_HEADER = "x-goog-content-length-range";
/** Every chunk of a resumable upload but the last is a multiple of this. */
export declare const UPLOAD_CHUNK_GRANULE: number;
/** Cloud Storage's recommended minimum for a resumable upload's chunks. */
export declare const DEFAULT_UPLOAD_CHUNK_BYTES: number;
export declare const DEFAULT_REQUEST_TIMEOUT_MS = 30000;
export declare const DEFAULT_DEADLINE_MS = 90000;
export declare const DEFAULT_SIGN_TIMEOUT_MS = 5000;
export interface AccessTokenSource {
    token(): Promise<string>;
}
export interface GcsFileStoreOptions {
    /** The App's bucket (KIT_FILES_BUCKET). Empty: every call fails saying so. */
    bucket: string;
    /** OAuth access tokens for the runtime account (the metadata server on Cloud Run). */
    tokens: AccessTokenSource;
    /** The account URLs are signed as: the runtime account's email, or how to find it. */
    signer: string | (() => Promise<string>);
    /** The App's origin, for publicUrl (GLOW_APP_URL). */
    baseUrl?: string;
    /** Clock in ms (tests sign "in the past" to watch a URL expire on time). */
    now?: () => number;
    fetch?: typeof fetch;
    /** Objects per list page and per deletePrefix round (max 1000). */
    pageSize?: number;
    /** Parallel deletes in deletePrefix. Default 16. */
    deleteConcurrency?: number;
    /**
     * Bytes per upload request, a multiple of 256 KiB. A body up to this size
     * is one request; a longer one is a resumable upload in chunks of this size,
     * and a put holds about one chunk in memory. Default 8 MiB.
     */
    uploadChunkBytes?: number;
    /** How long one request may take, reply body included (getStream: to its headers). Default 30 s. */
    requestTimeoutMs?: number;
    /** How long one call's tries may take together, backoff included. Default 90 s. */
    deadlineMs?: number;
    /** How long signing a URL may take (the IAM signBlob and its tries). Default 5 s. */
    signTimeoutMs?: number;
}
/** A Cloud Storage or IAM request, or a call's tries, ran out of time. */
export declare class GcsTimeoutError extends Error {
    readonly what: string;
    readonly timeoutMs: number;
    constructor(what: string, timeoutMs: number);
}
export declare class GcsError extends Error {
    readonly status: number;
    constructor(status: number, message: string);
}
/**
 * Cloud Storage reported a CRC32C for a put that is not the one of the bytes
 * sent. The put deletes that object (by generation); `deleted` says whether
 * the DELETE succeeded, and when it did not, `generation` is the object left
 * behind under `key`.
 */
export declare class FileChecksumError extends Error {
    readonly key: string;
    readonly sent: string;
    readonly stored: string;
    readonly outcome: {
        deleted: boolean;
        generation: string;
        replaced?: boolean;
    };
    constructor(key: string, sent: string, stored: string, outcome?: {
        deleted: boolean;
        generation: string;
        replaced?: boolean;
    });
    get deleted(): boolean;
    get generation(): string;
}
/** RFC 6266 Content-Disposition with an ASCII fallback and the UTF-8 name. */
export declare function contentDisposition(fileName: string, inline?: boolean): string;
export declare class GcsFileStore implements FileStore {
    #private;
    constructor(opts: GcsFileStoreOptions);
    get bucket(): string;
    put(key: string, body: FileBody, opts?: PutOptions): Promise<FileInfo>;
    get(key: string): Promise<Uint8Array | null>;
    getStream(key: string): Promise<Readable | null>;
    stat(key: string): Promise<FileInfo | null>;
    exists(key: string): Promise<boolean>;
    delete(key: string): Promise<void>;
    list(prefix: string, opts?: ListOptions): Promise<ListPage>;
    deletePrefix(prefix: string): Promise<number>;
    copy(from: string, to: string, opts?: CopyOptions): Promise<FileInfo>;
    publicUrl(key: string): string;
    getSignedUrl(key: string, opts: SignedUrlOptions): Promise<SignedUrl>;
}
