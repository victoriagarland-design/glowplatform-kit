import type { Readable } from "node:stream";
export { crc32c, crc32cBase64 } from "./crc32c.js";
/** What `put` takes: bytes, a string (UTF-8), or a Node stream of bytes. */
export type FileBody = Uint8Array | string | Readable;
export interface PutOptions {
    /** Stored with the object and served back. Default `application/octet-stream`. */
    contentType?: string;
    /**
     * Refuse with FileExistsError when the key already holds an object (GCS `ifGenerationMatch=0`).
     * Not a lock: after a retried attempt (a lost reply, a 5xx), an object already at the key with the
     * CRC32C and size that were sent is taken as this put's own and returned, whoever stored it. So
     * whether a second writer of the same bytes is refused depends on whether a retry happened.
     */
    ifNotExists?: boolean;
}
export interface FileInfo {
    key: string;
    /** Bytes. */
    size: number;
    contentType: string;
    /** CRC32C of the content, base64 of the big-endian 4 bytes: the same form Cloud Storage reports. */
    crc32c: string;
    updated: Date;
    /**
     * Which version of the object this is: it changes whenever the key is
     * written again. Cloud Storage's `generation`; the local store's inode and
     * mtime. Opaque: only compare it for equality.
     */
    generation: string;
}
/** What `copy` takes. */
export interface CopyOptions {
    /**
     * Refuse with FileExistsError when `to` already holds an object. As with a put, not a lock: after
     * a retried attempt, a `to` with the source's CRC32C and size is taken as this copy's own result.
     */
    ifNotExists?: boolean;
    /**
     * Copy only that version of `from` (a `generation` from stat): refuse with
     * FileChangedError, copying nothing, when `from` has been written since.
     * (GCS `ifSourceGenerationMatch`.) Claiming a direct upload sets it, so a
     * re-PUT through the still-valid upload URL between the size check and the
     * copy cannot swap in another file.
     */
    ifSourceGeneration?: string;
    /** The copy's type, in place of the source's (a claim stores the upload's type normalised: servableType). */
    contentType?: string;
}
export interface ListOptions {
    /** The `cursor` of the previous page. */
    cursor?: string;
    /** At most this many per page (default and ceiling: the store's page size, 1000 on both). */
    limit?: number;
}
export interface ListPage {
    /** In key order (byte order of the UTF-8 key). */
    files: FileInfo[];
    /** Pass to the next `list` call; null on the last page. */
    cursor: string | null;
}
/** How long each kind of signed URL lives (the spec's File storage section). */
export declare const SIGNED_URL_TTL_SECONDS: {
    /** A browser fetching a private file it is shown. */
    readonly download: number;
    /** A data export the merchant downloads. */
    readonly export: number;
    /** A browser PUTting a direct upload. */
    readonly upload: number;
};
export type SignedUrlOptions = {
    action: "read";
    /** `download` (5 minutes, the default) or `export` (1 hour). */
    purpose?: "download" | "export";
    /** Sets Content-Disposition on the response (`attachment` unless `inline`). */
    fileName?: string;
    inline?: boolean;
} | {
    action: "write";
    /** The upload is refused unless its size is in [minBytes, maxBytes]. */
    maxBytes: number;
    minBytes?: number;
    /** When set, the PUT must send exactly this Content-Type. */
    contentType?: string;
};
export interface SignedUrl {
    url: string;
    method: "GET" | "PUT";
    /**
     * Headers the request MUST send, exactly as given. For an upload this
     * carries the signed size range: a PUT without it, or with it changed, is
     * refused. (Cloud Storage only enforces `x-goog-content-length-range` as a
     * signed header; as a query parameter it is ignored. Measured in dev, #14.)
     */
    headers: Record<string, string>;
    expiresAt: Date;
}
export interface FileStore {
    /** Store `body` under `key`, replacing any existing object unless `ifNotExists`. */
    put(key: string, body: FileBody, opts?: PutOptions): Promise<FileInfo>;
    /** The whole object, or null when there is none. For large objects use getStream. */
    get(key: string): Promise<Uint8Array | null>;
    /** The object as a stream, or null when there is none. */
    getStream(key: string): Promise<Readable | null>;
    /** Size, type and checksum, or null when there is no object. */
    stat(key: string): Promise<FileInfo | null>;
    exists(key: string): Promise<boolean>;
    /** Delete one object; a missing key is not an error. */
    delete(key: string): Promise<void>;
    /** One page of the objects whose key starts with `prefix` ("" or ending in "/"). */
    list(prefix: string, opts?: ListOptions): Promise<ListPage>;
    /**
     * Delete every object under `prefix` (non-empty, ending in "/"), page by
     * page with no ceiling, and return how many were deleted.
     */
    deletePrefix(prefix: string): Promise<number>;
    /** Server-side copy. FileNotFoundError when `from` is missing. */
    copy(from: string, to: string, opts?: CopyOptions): Promise<FileInfo>;
    /** A V4-style signed URL for one object (see SignedUrl). */
    getSignedUrl(key: string, opts: SignedUrlOptions): Promise<SignedUrl>;
    /** The URL the Kit serves a `public/` key at: `<GLOW_APP_URL>/_files/public/<rest>`. Throws for any other key. */
    publicUrl(key: string): string;
}
export declare class FileExistsError extends Error {
    readonly key: string;
    readonly code = "FILE_EXISTS";
    constructor(key: string);
}
export declare class FileChangedError extends Error {
    readonly key: string;
    readonly code = "FILE_CHANGED";
    constructor(key: string);
}
export declare class FileNotFoundError extends Error {
    readonly key: string;
    readonly code = "FILE_NOT_FOUND";
    constructor(key: string);
}
/** What a file whose stored type is not one well-formed MIME type is treated as. */
export declare const OPAQUE_TYPE = "application/octet-stream";
/**
 * The type a file is stored and served with, from what an uploader sent (#76).
 * A file's Content-Type is the uploader's word (a direct upload's PUT, or
 * `mimeType` beside `{ base64 }`), and Cloud Storage keeps it as sent. A
 * browser reading a comma-joined header takes the LAST type (Fetch, "extract
 * a MIME type"), so `image/png, text/html` renders as HTML: anything other
 * than exactly one well-formed type (no comma, no parameter but `charset`, no
 * stray whitespace or control characters) becomes `application/octet-stream`.
 * The result is lower case, with the charset as `; charset=<value>`.
 */
export declare function servableType(raw: string | null | undefined): string;
/** Keys anyone may fetch start here, and nothing else is ever served unsigned. */
export declare const PUBLIC_PREFIX = "public/";
/** The path the Kit serves public files under. */
export declare const PUBLIC_PATH = "/_files/public/";
/** Direct uploads wait here until a record claims them (and are deleted after a day: ops/files lifecycle). */
export declare const UPLOADS_PREFIX = "_uploads/";
/**
 * First key segments that mean something to the platform, so no model may be
 * named one: `public` is served unsigned (PUBLIC_PREFIX), and `_uploads`,
 * `preview` and `csv-uploads` are deleted by the bucket's lifecycle rules after
 * 1, 7 and 3 days (glow-platform ops/files/setup.sh). `csvUpload` carries a
 * 3-day rule too, but it is priceglow's own model, whose files are meant to
 * expire, so it stays a legal model name.
 *
 * Kept in step BY HAND with glow-platform `ops/files/want.py` LIFECYCLE (the
 * prefixes and their days): a new lifecycle prefix there that is not an App's
 * own model belongs here too, and its comment points back at this list.
 */
export declare const RESERVED_MODEL_NAMES: readonly string[];
/** Cloud Storage's limit on an object name. */
export declare const MAX_KEY_BYTES = 1024;
export declare function isPublicKey(key: string): boolean;
/** Rejects keys that could escape a store's root or are not portable object names. */
export declare function assertValidKey(key: string): void;
/** A prefix for list ("" allowed) or deletePrefix (not): whole path segments only, so `a/1/` never matches `a/10/x`. */
export declare function assertValidPrefix(prefix: string, opts?: {
    allowEmpty?: boolean;
}): void;
/** A file name made safe for the last key segment: ASCII letters, digits, `.`, `_`, `-`; at most 100 characters. */
export declare function safeFileName(fileName: string | undefined): string;
/**
 * The key for a record's file: `<model>/<shopId>/<recordId>/<uuid>-<filename>`,
 * under `public/` when the field is public. `shopId` must come from the
 * verified session or the row's own Shop, never from a client-supplied value.
 * Each id must be one segment (assertKeySegment); the file name is cleaned.
 */
export declare function fileKey(parts: {
    model: string;
    shopId: string;
    recordId: string;
    fileName?: string;
    public?: boolean;
    uuid?: string;
}): string;
/**
 * A store that serves its own signed URLs through the Kit (the local store's
 * `/_files/local/<key>`), where Cloud Storage would serve them itself. The
 * files module mounts those routes only for such a store.
 */
export interface SignedRequestServer {
    /** Check a request against the signature in its query; on success, the size range an upload must respect. */
    checkSignedRequest(request: {
        method: "GET" | "PUT";
        key: string;
        query: Record<string, unknown>;
        headers: Record<string, string | string[] | undefined>;
    }): {
        ok: true;
        minBytes?: number;
        maxBytes?: number;
        contentType?: string;
        fileName?: string;
        inline?: boolean;
    } | {
        ok: false;
        status: number;
        code: string;
        message: string;
    };
    /** Learn the origin the App listens on, when GLOW_APP_URL does not say (tests on port 0). */
    bindOrigin?(origin: string): void;
}
export declare function servesSignedRequests(store: FileStore): store is FileStore & SignedRequestServer;
/**
 * A manifest column whose files are public: `allowPublicAccess` (what
 * port-schema writes for a Gadget file field declared `allowPublicAccess: true`),
 * or the `flags.file.allowPublicAccess` an App added to its manifest by hand
 * before port-schema wrote the flag (Kit 0.6.1 and earlier).
 */
export declare function isPublicFileColumn(column: object): boolean;
