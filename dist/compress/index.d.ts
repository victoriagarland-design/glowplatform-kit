/** Types worth compressing. Not woff/woff2, images, audio or video: they are compressed already. */
export declare const COMPRESSIBLE_EXTENSIONS: readonly string[];
/** Files smaller than this are left alone: a header round trip costs more than the bytes saved. */
export declare const DEFAULT_THRESHOLD_BYTES = 1024;
export interface CompressOptions {
    /** Skip files smaller than this many bytes (default 1024). */
    thresholdBytes?: number;
    /** Extensions to compress, with the dot (default COMPRESSIBLE_EXTENSIONS). */
    extensions?: readonly string[];
    /** Write `.br` (default true) and `.gz` (default true). */
    brotli?: boolean;
    gzip?: boolean;
}
export interface CompressedFile {
    /** Path relative to the directory, with forward slashes. */
    file: string;
    bytes: number;
    /** Sizes of the siblings written; absent when that encoding was not smaller and was skipped. */
    br?: number;
    gz?: number;
}
export interface CompressResult {
    files: CompressedFile[];
    bytes: number;
    brBytes: number;
    gzBytes: number;
}
/** Brotli at its best (quality 11, the whole-file size as a hint), tuned for text or fonts. */
export declare function brotliBuffer(data: Buffer, ext: string): Promise<Buffer>;
/**
 * Write `<file>.br` and `<file>.gz` next to every compressible file in `dir`
 * of at least `thresholdBytes`. A sibling is written only when it is smaller
 * than the file; a stale sibling from an earlier build is removed otherwise.
 * The top-level index.html is skipped: the Kit never serves it from disk (it
 * injects the mount marker and the App Bridge tags at start, glow-kit#54).
 */
export declare function compressDir(dir: string, opts?: CompressOptions): Promise<CompressResult>;
/** The part of Vite's plugin shape this uses; the Kit does not depend on Vite. */
export interface CompressPlugin {
    name: string;
    apply: "build";
    enforce: "post";
    writeBundle(this: unknown, output: {
        dir?: string;
        file?: string;
    }): Promise<void>;
}
/**
 * The Vite plugin: after Vite writes the client bundle, compress it
 * (compressDir on the output directory). Server (SSR) builds are skipped.
 */
export declare function compressAssets(opts?: CompressOptions & {
    log?: (line: string) => void;
}): CompressPlugin;
