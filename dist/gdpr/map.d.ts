import type { Manifest } from "../codegen/types.js";
/** Fields that identify one customer's rows (customers/redact, customers/data_request). */
export interface CustomerKeys {
    /** Matches the payload's `customer.id`. */
    id?: string;
    /** Matches any of the payload's `orders_to_redact` / `orders_requested`. */
    orderId?: string;
    /** Matches `customer.email`, compared lower-cased. */
    email?: string;
    /** Matches `customer.phone` exactly. */
    phone?: string;
}
export type AnonymiseValue = string | number | boolean | null;
export interface ModelRedaction {
    /** The field that holds the Shop's id. Default: the manifest's Shop field for the model. */
    shop?: string;
    /** A text field holding the Shop's myshopify domain, also matched (lower-cased): rows stored before the Shop link. */
    shopDomain?: string;
    /** The fields customers/redact and customers/data_request match a customer on (any of them). */
    customer?: CustomerKeys;
    /**
     * What customers/redact does to the matched rows. Default "delete".
     * `{ anonymise: { field: value } }` overwrites those fields instead (the row
     * stays, for counts and history). shop/redact always deletes. Refused for a
     * model with a file field: the row's files would outlive the redaction.
     */
    action?: "delete" | {
        anonymise: Record<string, AnonymiseValue>;
    };
    /**
     * Rows of other models that reference this one's id through `field`. They
     * are deleted before this model's rows: on customers/redact for the rows it
     * matched, and on shop/redact for the Shop's rows (for a child with no Shop
     * field of its own). Only with action "delete".
     */
    cascade?: ReadonlyArray<{
        model: string;
        field: string;
    }>;
    /** Keep this model's rows on shop/redact. The reason is logged with every purge. */
    retain?: string;
}
export type RedactionMap = Readonly<Record<string, ModelRedaction>>;
/**
 * The shopifyShop fields shop/redact keeps on the row it leaves behind. Every
 * other column is cleared: set to null, jsonb included. An allowlist, so a
 * field Shopify or the App adds later is cleared too. Why each is kept:
 *
 * - `id`: the row's key, and the Shop id kit.gdpr_requests records.
 * - `myshopifyDomain`: how a redelivery (or a reinstall) finds the row.
 * - `state`: the install state, so the Shop still reads as uninstalled and a
 *   redelivered shop/redact is refused cleanly instead of finding no row.
 * - `createdAt`, `updatedAt`: NOT NULL bookkeeping, no personal data.
 * - `installedViaApiKey`: which of the App's own Shopify apps the install came
 *   through (the App's API key, not the merchant's data).
 */
export declare const SHOP_TOMBSTONE_KEEP: readonly string[];
/** One column predicate, as SQL against alias `t`. */
type Col = string;
export interface PlannedModel {
    model: string;
    table: string;
    idColumn: Col;
    /** How the Shop's rows are found: a column holding the Shop id, or a path of references to a model that has one. */
    shop: {
        column: Col;
    } | {
        via: Array<{
            column: Col;
            table: string;
            idColumn: Col;
        }>;
        column: Col;
    } | null;
    shopDomain: Col | null;
    customer: {
        id?: Col;
        orderId?: Col;
        email?: Col;
        phone?: Col;
    };
    action: "delete" | {
        anonymise: Array<[Col, AnonymiseValue]>;
    };
    cascade: Array<{
        model: string;
        table: string;
        idColumn: Col;
        column: Col;
        fileModel: boolean;
        fileColumns: Col[];
    }>;
    retain: string | null;
    /** The model has a file field: its rows' files live under `<model>/<shopId>/<id>/`. */
    files: boolean;
    /** Its file columns: the purge reads the keys of the rows it deletes, for a file left outside the Shop's prefix by an earlier Kit (#95). */
    fileColumns: Col[];
}
export interface RedactionPlan {
    /**
     * shopifyShop: the row is kept (install state) with `tombstone` nulled (every
     * nullable column not kept). `uncleared` are NOT NULL columns outside the
     * keep list: they cannot be nulled, so the purge fails loudly if one holds data.
     */
    root: {
        model: string;
        table: string;
        idColumn: Col;
        domainColumn: Col;
        stateColumn: Col;
        tombstone: Col[];
        kept: Col[];
        uncleared: Array<{
            field: string;
            column: Col;
            pg: string;
        }>;
    } | null;
    /** shop/redact's order: children before parents. Includes retained models (skipped) so the log names them. */
    models: PlannedModel[];
    /** Every manifest model, for the file prefixes `<model>/<shopId>/` and `public/<model>/<shopId>/`. */
    fileModels: string[];
}
export interface GdprMapOptions {
    redaction?: RedactionMap;
    /**
     * More shopifyShop fields to keep on shop/redact's tombstone, beyond
     * SHOP_TOMBSTONE_KEEP: `{ field: "why it is kept" }`. Each must be a field
     * of the model. Everything not kept is cleared.
     */
    shopKeep?: Readonly<Record<string, string>>;
}
export declare class GdprConfigError extends Error {
    readonly problems: string[];
    constructor(problems: string[]);
}
/**
 * Validate the App's map against its manifest and resolve it to tables and
 * columns. Throws GdprConfigError listing every problem.
 */
export declare function resolveRedaction(manifest: Manifest, options?: GdprMapOptions): RedactionPlan;
export {};
