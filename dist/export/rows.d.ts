import type { ExportManifest } from "./types.js";
type ManifestModel = ExportManifest["models"][string];
type ManifestColumn = ManifestModel["columns"][string];
export interface ImportColumn {
    /** The manifest key (`shopId`). */
    key: string;
    /** The source field it is read from (`shop` for a belongsTo). */
    source: string;
    column: string;
    pg: ManifestColumn["pg"];
    gadgetType: string;
    notNull: boolean;
    encrypted: boolean;
    /** belongsTo: the parent model. */
    parent?: string;
}
export interface ModelPlan {
    model: string;
    table: string;
    /** Imported by the row upsert (everything but files). */
    columns: ImportColumn[];
    /** File fields: copied by the file pass. */
    files: Array<{
        field: string;
        column: string;
        public: boolean;
    }>;
    /** Fields to ask the source for. */
    select: string[];
    scope: ManifestModel["scope"];
}
export declare class ExportPlanError extends Error {
    constructor(message: string);
}
export declare function planModel(manifest: ExportManifest, model: string): ModelPlan;
/**
 * A RecordState in either shape Gadget hands out, as the dotted string:
 * `"created.installed"` as is, or `{created: "installed"}` (nested to any
 * depth up to 8) joined with dots. Anything else is refused, never guessed:
 * every level an object with exactly one key, the last a non-empty string,
 * and no segment empty or holding a dot. So `{created: null}`, `{created: {}}`,
 * `{created: 5}`, `{created: {a, b}}`, arrays and empty strings all throw, and
 * the row fails with its model and id (upsertRows) rather than landing as
 * `created`.
 */
export declare function dottedState(v: unknown): string | null;
/** One column's value as a pg parameter. */
export declare function columnValue(c: ImportColumn, raw: unknown): unknown;
export declare function quoteIdent(id: string): string;
/**
 * The md5 of a row's imported columns (everything but files) as text. Fixed
 * output settings make it stable: the page transaction sets them.
 */
export declare function rowDigest(plan: ModelPlan, alias: string): string;
/**
 * The md5 of a row's file pointer columns as the Kit holds them, or null for a
 * model without file fields. Kept apart from rowDigest because the source row
 * has no pointer to compare (the file pass writes it after the copy).
 */
export declare function filesDigest(plan: ModelPlan, alias: string): string | null;
/** The parameter cast for a column, so the whole VALUES list types cleanly. */
export declare function castOf(c: ImportColumn, sqlType: string | undefined): string;
export {};
