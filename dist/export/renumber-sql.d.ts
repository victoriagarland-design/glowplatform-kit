import type { ExportManifest } from "./types.js";
export interface RenumberChild {
    model: string;
    table: string;
    column: string;
    self: boolean;
}
/** The child columns of `model`: other models first (in the manifest's order), then its own self-references. */
export declare function renumberChildren(manifest: ExportManifest, model: string): RenumberChild[];
export declare function renumberSql(manifest: ExportManifest, model: string): string;
