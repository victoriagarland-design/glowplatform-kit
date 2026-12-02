export declare const RECORD_OF_SHOP = "$recordOfShop";
export declare const READ_METHODS: readonly ["findMany", "findFirst", "findOne", "maybeFindFirst", "maybeFindOne"];
export type ReadMethod = (typeof READ_METHODS)[number];
/** Hook options that are not part of the read. */
export declare const HOOK_ONLY_OPTIONS: readonly ["live", "pause", "suspense", "requestPolicy"];
export interface CompareCase {
    /** Where the admin makes the call: `web/routes/<file>:<line>`. */
    site: string;
    model: string;
    method: ReadMethod;
    /** The call's arguments: `[options]`, or `[id, options]` for findOne / maybeFindOne. */
    args: unknown[];
}
export interface SkippedCall {
    site: string;
    /** The call, as written (`api.fetchProductData`, `useAction(api.csvUpload.update)`). */
    call: string;
    reason: string;
}
export interface CasesFile {
    cases: CompareCase[];
    skipped: SkippedCall[];
}
export declare class CasesError extends Error {
    name: string;
}
/** One read, ready for both sides: the id (findOne) and the options without hook-only keys. */
export interface ReadCall {
    model: string;
    method: ReadMethod;
    id?: string;
    options: Record<string, unknown>;
}
/** A case's call as a ReadCall: validated, hook-only options dropped. */
export declare function readCallOf(c: CompareCase): ReadCall;
/** Validate a loaded cases module (`cases` and `skipped` exports). */
export declare function checkCasesFile(mod: {
    cases?: unknown;
    skipped?: unknown;
}): CasesFile;
