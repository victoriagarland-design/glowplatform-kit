import type { Manifest } from "../codegen/types.js";
import { type GadgetInternalSource } from "../export/gadget.js";
import { type CasesFile } from "./cases.js";
import { type Bucket } from "./classify.js";
import { type Hasher } from "./normalise.js";
import { type Platform } from "./platform.js";
type Row = Record<string, unknown>;
type ManifestModel = Manifest["models"][string];
export type CaseStatus = "same" | "explained" | "different" | "skipped" | "failed";
export interface CaseResult {
    case: string;
    kind: "list" | "one" | "shop" | "admin" | "skip";
    model: string | null;
    site?: string;
    status: CaseStatus;
    /** Rows (or reads) compared. */
    compared: number;
    same: number;
    /** Rows that did not match, by why (classify.ts). Kept when a case fails part-way. */
    buckets: Record<Bucket, number>;
    /** Shops it ran for (shop / admin cases). */
    shops?: number;
    reason?: string;
    code?: string;
}
export interface DetailRow {
    case: string;
    model: string;
    id: string;
    field: string;
    reason: Bucket;
    gadget: string;
    platform: string;
}
export interface CompareOptions {
    /** The Kit App id the export ledger is keyed by (`--kit-app`, default the Gadget slug). */
    app: string;
    manifest: Manifest;
    models: string[];
    source: GadgetInternalSource;
    platform: Platform;
    cases?: CasesFile | null;
    /** Shops the admin cases run for: a number (a spread sample) or "all". */
    shops: number | "all";
    excludeShops: ReadonlySet<string>;
    pageSize?: number;
    onProgress?: (line: string) => void;
    /** Stop cleanly (complete: false) once the clock passes this (epoch ms): the login's expiry less a margin. */
    deadline?: number;
    /** The run's hasher (default: a fresh random key). */
    hash?: Hasher;
}
export interface LedgerReport {
    available: boolean;
    reason?: string;
    /** Per model: whether its ledger was used to explain differences, and why not. */
    models: Record<string, {
        trusted: boolean;
        reason?: string;
        checked?: number;
    }>;
}
export interface CompareResult {
    /** False when the run stopped part-way (`error` says why): the cases are what it had. */
    complete: boolean;
    error?: string;
    cases: CaseResult[];
    details: DetailRow[];
    notes: string[];
    ledger: LedgerReport;
    totals: Record<CaseStatus, number> & {
        rowsDifferent: number;
        rowsExplained: number;
    };
    /** Which Shops the admin cases could sample (installed on both sides), and how many were left out and why. Null when no admin case ran. */
    adminSample: AdminSample | null;
}
/** The admin cases' Shop sample: only Shops that read as installed on both sides (glow-kit#56). */
export interface AdminSample {
    /** Shops considered: Gadget's Shops, less --exclude-shop. */
    candidates: number;
    /** Of those, installed on both sides. */
    installed: number;
    /** Of those, sampled (--shops). */
    sampled: number;
    /** Shops left out, by why. */
    leftOut: Record<string, number>;
}
/** Why a Shop is left out of the admin sample (the first that holds). */
export declare const LEFT_OUT: {
    readonly gadgetUninstalled: "uninstalled on Gadget";
    readonly gadgetUnreadable: "state unreadable on Gadget";
    readonly platformMissing: "no row on the Platform";
    readonly platformUninstalled: "uninstalled on the Platform";
    readonly platformUnreadable: "state unreadable on the Platform";
};
/**
 * The Shops of `ids` that read as installed on both sides. A Gadget
 * RecordState arrives as `"created.installed"` or `{ created: "installed" }`;
 * both read as installed, and anything else (null, another state, a shape
 * that cannot be read) is not installed. An uninstalled Shop never opens the
 * admin, and a redacted one's tombstone row differs by design.
 */
export declare function installedOnBoth(ids: string[], gadget: ReadonlyMap<string, Row>, platform: ReadonlyMap<string, Row> | undefined): {
    installed: string[];
    leftOut: Record<string, number>;
};
/** The run stops here (the request limit, the login's expiry, a Gadget error outside any case): complete: false. */
export declare class CompareStopped extends Error {
    name: string;
}
/** What compare asks for a model: every column, a file as fileName/mimeType/byteSize (never url). */
export declare function selectOf(meta: ManifestModel): Record<string, unknown>;
/** The Shop a row belongs to, by its model's scope (null for a global model or a via scope). */
export declare function shopOfRow(meta: ManifestModel, row: Row): string | null;
/** A spread sample of `n` of `ids` (sorted numerically): the first, the last, and evenly between. */
export declare function sampleShops(ids: string[], n: number | "all"): string[];
/**
 * The schema names compare may show in an error: GraphQL type, field,
 * variable and argument names it knows from the manifest and the documents it
 * built. Not merchant data. Anything quoted that is not made only of these
 * (and list indexes) is a value, and is scrubbed.
 */
export declare function knownNames(manifest: Manifest, documents?: string[]): Set<string>;
/**
 * A Gadget or Platform error message with every quoted value taken out (a
 * message may quote what it was given); quoted schema names in `known` stay,
 * so `Field "equals" is not defined by type "ShopifyShopFilter"` still says
 * which field and type.
 */
export declare function scrubMessage(text: string, known?: ReadonlySet<string>): string;
/**
 * The Gadget-side filter that keeps one Shop's rows of a model, as Gadget's
 * filter types spell it: the Shop model by its own `id`; a Shop-scoped model
 * by its belongsTo key (`shopId: { equals }`, an IDFilter, as priceglow's own
 * Gadget-era code filters, api/utils/planLimits.ts), or through the relation
 * (`shop: { id: { equals } }`) when the key is not filterable; a model with no
 * path to a Shop (global, via) takes none. Not `shop: { equals }`: a
 * relationship filter has no `equals` (production refused it, 2026-11-21).
 */
export declare function shopFilterOf(meta: ManifestModel, shop: string): Record<string, unknown> | null;
export declare function runCompare(o: CompareOptions): Promise<CompareResult>;
export {};
