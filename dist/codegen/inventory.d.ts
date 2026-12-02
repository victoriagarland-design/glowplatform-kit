import type { GadgetModelFile } from "./types.js";
export interface Inventory {
    /** Rows by type, then app, in the order of `FIELD_TYPES`, with the Shopify-managed row last. */
    counts: Record<string, Record<string, number>>;
    apps: string[];
    models: Record<string, number>;
    /** Built-in Shopify fields Gadget adds without listing them, per App. */
    builtins: {
        recordState: Record<string, number>;
        shop: Record<string, number>;
        gdpr: Record<string, number>;
    };
}
export declare function inventory(apps: Record<string, GadgetModelFile[]>): Inventory;
/** The Markdown table the README embeds (a test keeps the two equal). */
export declare function inventoryTable(inv: Inventory): string;
