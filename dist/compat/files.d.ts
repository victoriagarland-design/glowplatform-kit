import { type FileStore } from "../files/index.js";
import type { Logger } from "pino";
import type { Principal } from "../tenancy/index.js";
import type { ReadContext } from "./read.js";
import type { ColumnMeta, ModelMeta } from "./schema.js";
import type { StoredFile } from "./values.js";
/** Default largest direct upload: 50 MiB. Set `compat.directUploadMaxBytes` to change it. */
export declare const DEFAULT_DIRECT_UPLOAD_MAX_BYTES: number;
/** What `api.getDirectUploadToken()` returns. The PUT must send `headers` (the signed size range). */
export interface DirectUploadToken {
    url: string;
    token: string;
    /** Headers the PUT must carry: `fetch(url, { method: "PUT", headers: { ...headers, "Content-Type": type }, body })`. */
    headers: Record<string, string>;
    /** Largest file the URL accepts, in bytes. */
    maxBytes: number;
    expiresAt: string;
}
/** A staged upload a token names. */
export interface StagedUpload {
    key: string;
    size: number;
    mimeType: string;
    /** The version whose size was read: the claim copies exactly it (FileStore copy `ifSourceGeneration`). */
    generation: string;
}
/** Direct uploads. Default: the built-in staging described above, when the App has a file store. */
export interface UploadHooks {
    issueDirectUploadToken?: (principal: Principal) => Promise<DirectUploadToken>;
    /** The staged upload a token names, if this principal may claim it; null when there is none. */
    resolveDirectUpload?: (input: {
        token: string;
        principal: Principal;
    }) => Promise<StagedUpload | null>;
}
export declare function defaultUploadHooks(files: () => FileStore, maxBytes?: number): UploadHooks;
/**
 * The Shop id a row's files are keyed by, or null when it cannot be resolved.
 * A Shop principal: its own (the write was already held to its Shop). The
 * backend: the row's scope: the row itself for the Shop model, its Shop
 * column, or the Shop its parent chain leads to; `global` for models that are
 * not tenant data. A value the write sets wins over the row's (an explicit
 * null is "no Shop", not the row's old one); a column the write leaves alone
 * is read from the row. Null (no Shop value, a chain ending in a null or
 * missing row, or one deeper than 8 levels): the write refuses to store a
 * file there (#95), since no shop/redact would find it.
 */
export declare function fileShopId(ctx: ReadContext, model: ModelMeta, values: Record<string, unknown>, id: string | undefined): Promise<string | null>;
/** The Shop segment of one of a record's own file keys (`[public/]<model>/<shop>/<id>/<uuid>-<name>`), or null for any other key. */
export declare function ownFileKeyShop(key: string, model: string, id: string): string | null;
/** Reserve the id a new row will get, so its files can be keyed by it before the INSERT. */
export declare function reserveId(ctx: ReadContext, model: ModelMeta): Promise<string>;
/** Refuse a file outside the field's fileSizeRange before anything is stored. */
export declare function checkFileSize(model: ModelMeta, c: ColumnMeta, size: number, apiIdentifier: string): void;
export declare const isPublicField: (c: ColumnMeta) => boolean;
/** The key a file field's new file is stored at. */
export declare function fieldFileKey(model: ModelMeta, c: ColumnMeta, shopId: string, recordId: string, fileName: string): string;
/**
 * The default `url` of a file field: the public URL for public files, a 5-minute signed download otherwise.
 * A signature that cannot be had (IAM slow or failing) is `url: null`, logged, so the read still answers
 * (glow-kit#104); the store bounds how long signing may take.
 */
export declare function defaultFileUrl(files: () => FileStore, log?: Pick<Logger, "warn">): (file: StoredFile) => Promise<string | null>;
/**
 * A file param as an action's `run()` sees it: the caller's object plus a
 * readable `url`, which Gadget's action context carries and the Kit's wire
 * form (`{ base64 }`, `{ directUploadToken }`) does not. Ported code that does
 * `fetch(params.csvUpload.csvFile.url)` works on both paths:
 *
 * - `{ directUploadToken }`: a 5-minute signed download of the staged upload,
 *   when this principal may claim it; no `url` otherwise (the write that
 *   follows refuses the token with its own message). A signing failure also
 *   leaves `url` absent; `readUploadedFile` can still read the staged bytes.
 * - `{ base64 }`: a `data:` URL over the same bytes (nothing is stored until
 *   the action saves, so there is no object to sign).
 * - `{ key }` (the backend naming a stored file): the field's own `url`.
 *
 * `url` is not enumerable, so spreading, JSON and `applyParams` copying the
 * param onto the record leave it out, and a `url` the caller sent is dropped:
 * the action must never fetch an address the caller chose.
 */
export declare function withReadableUrl(file: unknown, opts: {
    principal: Principal;
    files?: () => FileStore;
    uploads?: UploadHooks;
    log?: Pick<Logger, "warn">;
}): Promise<unknown>;
/**
 * The bytes of a file param inside an action: the Kit's read that works for
 * every shape the param can take, for code that would rather not fetch a URL.
 * Read it before `save(record)`: a direct upload's staged copy is claimed (and
 * deleted) by the save, after which the file is the record's own. A Shop may
 * only read a token it staged; a stored `{ key }` is the backend's alone.
 */
export declare function readFileParam(file: unknown, opts: {
    principal: Principal;
    files?: () => FileStore;
    uploads?: UploadHooks;
}): Promise<Buffer>;
