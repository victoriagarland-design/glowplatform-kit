import type { Manifest } from "../codegen/types.js";
import type { Queryable } from "../db/database.js";
import type { FileStore } from "../files/index.js";
export interface StrayFile {
    key: string;
    kind: "unscoped" | "moved" | "missing" | "orphan";
    model: string;
    recordId: string;
    /** The key's Shop segment: `unscoped`, or the Shop the row was in when the file was written. */
    keyShop: string;
    /** The row's Shop now, or null (no row, or the row has none). */
    rowShop: string | null;
    /** The row's file field that names the key, or null when no row names it. */
    field: string | null;
    /** What to do about it. */
    action: string;
}
/**
 * The row's Shop id as SQL against alias `t`, following a via path with
 * scalar subqueries, or null for a model that is not tenant data.
 */
export declare function shopExpression(manifest: Manifest, name: string): string | null;
/**
 * Every file an earlier Kit left outside its row's Shop prefix: all keys
 * under `<model>/unscoped/` and `public/<model>/unscoped/` for every model
 * (with the row each belongs to, if any), then every row whose own file sits
 * under another Shop's prefix.
 */
export declare function listStrayFiles(deps: {
    db: Queryable;
    files: FileStore;
    manifest: Manifest;
}): Promise<StrayFile[]>;
/** The listing as tab-separated lines with a header (the CLI's output). */
export declare function formatStrayFiles(strays: StrayFile[]): string;
