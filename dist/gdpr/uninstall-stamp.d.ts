import type { Queryable } from "../db/database.js";
import type { TokenStamp } from "../auth/store.js";
export declare const UNINSTALL_STAMPS_TABLE = "kit.shop_uninstall_stamps";
/**
 * Record what app/uninstalled judged for `domain`: the token's stamp, or null
 * when the Shop had no token. A later uninstall replaces it, except that a
 * duplicate delivery with no token left (the first one removed it) keeps the
 * stamp the first one recorded. Returns false when the table is missing or this role may not write it.
 */
export declare function recordUninstallStamp(q: Pick<Queryable, "query">, domain: string, stamp: TokenStamp | null): Promise<boolean>;
/** The recorded stamp: a stamp, null (the uninstall saw no token), or undefined (no uninstall recorded, no table, or no grant). */
export declare function readUninstallStamp(q: Pick<Queryable, "query">, domain: string): Promise<TokenStamp | null | undefined>;
