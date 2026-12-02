import { Readable } from "node:stream";
import { type CopyOptions, type FileBody, type FileInfo, type FileStore, type ListOptions, type ListPage, type PutOptions, type SignedRequestServer, type SignedUrl, type SignedUrlOptions } from "../../files/index.js";
export declare const LOCAL_SIGNED_PATH = "/_files/local/";
export declare const LOCAL_RANGE_HEADER = "x-glow-content-length-range";
export interface LocalFileStoreOptions {
    /** The App's origin, for signed and public URLs (GLOW_APP_URL). */
    baseUrl?: string;
    /** HMAC key for signed URLs (KIT_FILES_SECRET). Default: random per process. */
    secret?: string;
    /** Clock, in ms (tests sign "in the past" to watch a URL expire on time). */
    now?: () => number;
    /** Default and largest list page (default 1000, as Cloud Storage). */
    pageSize?: number;
}
export declare class LocalFileStore implements FileStore, SignedRequestServer {
    #private;
    readonly root: string;
    constructor(root: string, opts?: LocalFileStoreOptions);
    bindOrigin(origin: string): void;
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
    checkSignedRequest(request: Parameters<SignedRequestServer["checkSignedRequest"]>[0]): ReturnType<SignedRequestServer["checkSignedRequest"]>;
}
