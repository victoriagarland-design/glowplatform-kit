import type { ColumnMeta } from "./schema.js";
export interface StoredFile {
    key: string;
    fileName?: string;
    mimeType?: string;
    size?: number;
}
export interface ValueHooks {
    /**
     * A URL a browser can fetch the stored file from. Compat's default (with a
     * file store): the public URL for a public field, else a 5-minute signed
     * download. May be async: read.ts awaits it, and only when `url` is selected.
     */
    fileUrl?: (file: StoredFile, ctx: {
        model: string;
        field: string;
    }) => string | null | Promise<string | null>;
}
/** The SQL expression to select a column by: `date` columns come back as text so no time zone shifts them. */
export declare function selectExpr(alias: string, c: ColumnMeta): string;
export declare function decodeValue(c: ColumnMeta, raw: unknown, sub: unknown, hooks: ValueHooks, model: string): unknown;
/** "created.installed" → { created: "installed" }; a single segment stays a string. */
export declare function stateObject(dotted: string): unknown;
/**
 * What a value is, without the value: "a string of 40 characters", "a number",
 * "an object". An encode error names the field and this, never the value: it
 * reaches logs, `last_error` and the dead-letter line, and a value written
 * into the wrong field can be anything (a token, a customer's email).
 */
export declare function describeValue(value: unknown): string;
/** { created: "installed" } → "created.installed". */
export declare function stateString(value: unknown): string;
/** Gadget's richText read shape. truncatedHTML is an approximation (README, known differences). */
export declare function richTextValue(markdown: string): {
    markdown: string;
    truncatedHTML: string;
};
/** A Gadget id (string of digits, or a safe integer), or a 400 shaped like Gadget's. */
export declare function parseId(value: unknown, variable?: string): string;
/** The id a belongsTo param refers to: `"5"`, `5`, `{ _link: "5" }`, `{ id: "5" }` or null. */
export declare function linkId(value: unknown, field: string): string | null;
/** A param value as the column stores it. Files go through `storeFile` first (see write.ts). */
export declare function encodeValue(c: ColumnMeta, value: unknown): unknown;
