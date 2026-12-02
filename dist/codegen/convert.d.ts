import { type TypeSnapshot } from "./snapshot.js";
import type { GadgetModelFile, ModelIR, Warning } from "./types.js";
export interface ConvertOptions {
    /** Models left out entirely (default: Gadget's own sync bookkeeping, which the Kit replaces). */
    skipModels?: string[];
    /** Make `validations.required` NOT NULL (default true: it is what Gadget validates on every write). */
    requiredAsNotNull?: boolean;
    /** Emit foreign keys for belongsTo (default true). */
    foreignKeys?: boolean;
    /**
     * Relations that get no foreign key, as `"<model>.<field>"` (the Gadget
     * belongsTo field) to the reason, which goes into schema.ts and the report.
     * The column keeps its index. Usually read from the App's `port-schema.json`
     * (`foreignKeys.omit`), so a regeneration keeps it. Default: none, and the
     * output is exactly what it was without the option.
     */
    omitForeignKeys?: Readonly<Record<string, string>>;
    /** The type snapshot (introspect-types). Required when any model has Shopify-managed fields. */
    types?: TypeSnapshot;
    /** Skip fields of an unsupported type with a warning instead of failing. */
    allowUnsupported?: boolean;
}
export declare const DEFAULT_SKIP: string[];
export declare const SHOP_MODEL = "shopifyShop";
/**
 * Fields Gadget builds into a model without listing them in `shopify.fields`.
 * Their types come from the snapshot like every other Shopify field.
 *  - Shop: `state` (RecordState, dotted: `created.installed`) is what every App's
 *    GDPR and drip code gates on; the others are the install bookkeeping.
 *  - Access tokens are deliberately NOT here: they live in the auth module's own
 *    encrypted, Kit-owned table (glow-platform#9), so App code cannot select them.
 */
export declare const BUILTIN_FIELDS: Record<string, string[]>;
export declare class PortSchemaError extends Error {
}
export declare function convertModels(files: GadgetModelFile[], options?: ConvertOptions): {
    models: ModelIR[];
    warnings: Warning[];
};
