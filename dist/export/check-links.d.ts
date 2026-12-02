import type { ExportDatabase, ExportManifest } from "./types.js";
export interface CrossShopLink {
    model: string;
    recordId: string;
    /** The belongsTo field (manifest key). */
    field: string;
    parentModel: string;
    parentId: string;
    shopId: string;
    parentShopId: string;
}
/** A SQL expression for the Shop of `alias`'s row of `model`, or null for a global model (no Shop to compare). */
export declare function shopExpr(manifest: ExportManifest, model: string, alias: string): string | null;
/**
 * Every belongsTo link whose child and parent both have a Shop and the two differ. One query per belongsTo
 * column (self-references included, which have no foreign key); rows are capped at `limit` per column.
 */
export declare function checkLinks(db: Pick<ExportDatabase, "query">, manifest: ExportManifest, opts?: {
    models?: string[];
    limit?: number;
}): Promise<CrossShopLink[]>;
