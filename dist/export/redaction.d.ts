import { type CustomerHashKey } from "../gdpr/customer-hash.js";
import type { RedactionPlan } from "../gdpr/map.js";
import { type ImportColumn, type ModelPlan } from "./rows.js";
import type { ExportDatabase, ExportManifest, UnappliedRedaction } from "./types.js";
type Tx = Pick<ExportDatabase, "query">;
/** The Kit's Shop table: its id, install state and myshopify domain columns. */
export interface ShopRoot {
    table: string;
    id: string;
    idType: string;
    state?: string;
    domain?: string;
}
/** How one model's rows are matched against the Kit's redactions. */
export interface ModelRedaction {
    root: ShopRoot;
    /** shop/redact applies: the model is in the purge's deleteOrder (or Shop-scoped), or is the Shop model. */
    shopRedact: boolean;
    /** The Shop model itself: a row's own id is its Shop's. */
    self: boolean;
    /** The column holding the Shop's id (shop/redact's `by.column`, else the model's Shop column). */
    by?: ImportColumn;
    /** Columns holding the Shop's domain, compared lower-cased (shop/redact's `alsoMatch`). */
    also: ImportColumn[];
    /** Gadget's createdAt: after a reinstall, rows created before the shop/redact stay out. */
    createdAt?: ImportColumn;
    /** customers/redact's rule for this model, from the App's gdpr map; null when it has none. */
    customer: CustomerRule | null;
}
export interface CustomerRule {
    id?: ImportColumn;
    orderId?: ImportColumn;
    email?: ImportColumn;
    phone?: ImportColumn;
    /** A cascade child: rows whose `column` holds the id of a matched parent row. */
    parents: Array<{
        model: string;
        column: ImportColumn;
        byOrder: boolean;
        byCustomer: boolean;
    }>;
}
/** The Kit's Shop table, from the manifest's root model; null when the App has none. */
export declare function shopRootOf(db: Tx, manifest: ExportManifest): Promise<ShopRoot | null>;
/**
 * The model's redaction rules. shop/redact: the manifest's
 * redaction.deleteOrder (its `by` column and `alsoMatch` domains), and the
 * Shop row itself; without a deleteOrder, a Shop-scoped model's Shop column.
 * Retained and global models export as usual. A model reached only through a
 * parent (`via`) needs no rule: the purge deleted its parents and the export
 * does not bring them back, so the orphan check refuses its rows.
 * customers/redact: the App's map (`gdpr`), resolved to this model's columns.
 */
export declare function redactionOf(db: Tx, manifest: ExportManifest, plan: ModelPlan, gdpr: RedactionPlan | undefined): Promise<ModelRedaction | null>;
/** A Shop row's state reads as installed. Read through #15's one reader: anything else (unreadable included) is not. */
export declare function shopInstalled(state: unknown): boolean;
export interface PageRedactions {
    /** Rows of a shop/redact Shop. */
    shop: Set<string>;
    /** Rows of a customers/redact customer (and cascade children of their rows): marked `redacted` in kit.export_row. */
    customer: Set<string>;
}
interface KitShop {
    id: string;
    state: string | null;
    domain: string | null;
}
/**
 * Lock the Kit's Shop rows for these ids and domains (FOR NO KEY UPDATE, in
 * id order) and return them. The purge reads its Shop FOR SHARE before every
 * batch, so it waits for the caller's commit, and the caller sees a purge
 * that got there first. FOR NO KEY UPDATE does not block the App's
 * foreign-key checks (FOR KEY SHARE) on the same rows.
 */
export declare function lockShops(tx: Tx, root: ShopRoot, ids: Iterable<string>, domains: Iterable<string>): Promise<KitShop[]>;
/**
 * This page's rows the Kit redacted. Locks the page's Shop rows (and, for a
 * model with a customers/redact rule, the Shops' request locks), then reads
 * kit.gdpr_requests. Nothing to do before the GDPR module has made its table.
 */
export declare function redactedRows(tx: Tx, ctx: {
    app: string;
    model: string;
    rule: ModelRedaction | null;
    gdpr: boolean;
    hashKeys: readonly CustomerHashKey[];
}, rows: Array<Record<string, unknown>>): Promise<PageRedactions>;
/**
 * The Shop of one file, checked under its row lock: redacted when a
 * shop/redact that was not refused names it and the Kit's Shop row does not
 * read as installed. Used after a file's bytes land, before its pointer is
 * written.
 */
export declare function shopRedactedForFile(tx: Tx, root: ShopRoot, shopId: string): Promise<boolean>;
/** Of these Shop ids, the ones a shop/redact (not refused) names while the Kit's Shop row does not read as installed. No lock: the copy checks again under one. */
export declare function redactedShopIds(tx: Tx, root: ShopRoot, shopIds: string[]): Promise<Set<string>>;
/**
 * shop/redact and customers/redact requests Gadget handled (the imported
 * shopifyGdprRequest rows) with no `done` kit.gdpr_requests row for the same
 * Shop (and, for customers/redact, the same customer and orders; a done
 * shop/redact of the Shop covers it too). Gadget deleted those rows; the Kit
 * still holds what earlier passes imported until its own handler applies the
 * request.
 *
 * Fails closed by design (glow-platform#137 G): a Gadget customers/redact
 * with no customer id, and no email the export can match against a Kit
 * request's hash (none in Gadget's copy, none in the Kit's, or a hash under a
 * secret the run was not given), cannot be tied to a Kit request, so it stays
 * reported until a `done` shop/redact covers its Shop.
 */
export declare function unappliedGadgetRedactions(db: Tx, manifest: ExportManifest, hashKeys: readonly CustomerHashKey[]): Promise<UnappliedRedaction[]>;
export {};
