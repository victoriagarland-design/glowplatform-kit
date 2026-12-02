import type { Database } from "../db/database.js";
import type { Manifest } from "../codegen/types.js";
/** The rows the App's `port-schema` manifest describes. Its `manifest.ts` export, unchanged. */
export type ExportManifest = Pick<Manifest, "models" | "importOrder"> & {
    /** shop/redact's plan: which rows the purge deletes (deleteOrder), and the file prefixes. */
    redaction?: {
        filePrefixes: Manifest["redaction"]["filePrefixes"];
        deleteOrder?: Manifest["redaction"]["deleteOrder"];
    };
};
/** The database the export writes: the App's own, through the Kit's pool. */
export type ExportDatabase = Pick<Database, "query" | "transaction">;
/** One page of a model, in id order. */
export interface SourcePage {
    /** Raw records as the source stores them: ids as strings, belongsTo as the parent's id. */
    rows: Array<Record<string, unknown>>;
    /** Pass as `after` for the next page. */
    endCursor: string | null;
    hasNextPage: boolean;
}
/** Where a file field's bytes can be fetched right now. */
export interface SourceFile {
    /** A signed URL. It carries a credential: never log it or store its query string. */
    url: string;
    fileName?: string | null;
    mimeType?: string | null;
    byteSize?: number | null;
    /** When the URL stops working, if known (read from the URL's own signature fields otherwise). */
    expiresAt?: Date | null;
}
export interface ExportSource {
    /** What the source reads, for reports (e.g. `priceglow development`). */
    readonly label: string;
    /** Row counts per model, one cheap call; null where the source cannot count a model. */
    count(models: string[]): Promise<Record<string, number | null>>;
    /** One page in id order, `first` at most 250, reading only `select` fields. */
    listPage(model: string, opts: {
        first: number;
        after: string | null;
        select: string[];
    }): Promise<SourcePage>;
    /** Fresh URLs for the file fields of these records (record id -> field -> file, null when unset). */
    fileUrls(model: string, fields: string[], ids: string[]): Promise<Map<string, Record<string, SourceFile | null>>>;
    /** Requests made so far, per model (plus `_count` and `_schema` for the calls that are not a model's). */
    requests(): Record<string, number>;
    /** Database reads Gadget billed so far, as far as the source can tell (one per list page, file-URL query and counted model). */
    dbReads?(): number;
    /**
     * The run's request limit: called before every request the source sends,
     * retries included, and throws to stop. Unset (undefined) after the run.
     */
    setRequestGate?(gate: (() => void) | undefined): void;
}
/** What one model's run did. */
export interface ModelReport {
    model: string;
    /** Pages read and rows seen by this run (a resumed model counts only what this run read). */
    pages: number;
    rows: number;
    inserted: number;
    updated: number;
    unchanged: number;
    /**
     * Rows not written because the Kit's copy is newer and Gadget has nothing
     * newer: a Shopify row whose stored `shopifyUpdatedAt` is newer (a webhook
     * got there first), or a row the Kit changed (its file pointers included)
     * while Gadget's copy is still the one the export last wrote. The Kit's row
     * stands.
     */
    keptNewer: number;
    /**
     * Rows refused and recorded in kit.export_conflict: the Kit changed
     * (kit_changed) or deleted (kit_deleted) the row since the export last
     * wrote it while Gadget changed or still holds it, holds a different record
     * under the same id (id_collision), or the row is another Shop's
     * (other_shop). The Kit's row (or its absence) is kept; an operator decides.
     */
    conflicts: number;
    /** Of `conflicts`, the rows the Kit deleted since the export wrote them: not re-inserted. */
    kitDeleted: number;
    /**
     * Gadget rows the Kit redacted (kit.gdpr_requests), skipped: never written,
     * never counted as conflicts. A shop/redact Shop's rows (all of them while
     * the Shop is not installed again; after a reinstall, those Gadget created
     * before the request), and a customers/redact customer's rows by the App's
     * gdpr.redaction map (its customer keys, and cascade children).
     */
    redacted: number;
    /**
     * When the model finished its pass: the Kit's rows this pass did not see in
     * Gadget (deleted there, or created by the Kit). Counted only, never
     * deleted; their ids go to `onNotSeen`, never to a log. Null while the pass
     * is unfinished.
     */
    notSeen: number | null;
    /** Rows whose belongsTo parent is missing: refused (orphans: "fail") or recorded and skipped ("skip"). */
    orphans: number;
    files: FileTally;
    /** The source's requests for this model during this run. */
    requests: number;
    /** True when this run started from a saved cursor. */
    resumed: boolean;
    done: boolean;
}
export interface FileTally {
    /** Planned in kit.file_migration by this run. */
    planned: number;
    /** Copied and verified by this run. */
    copied: number;
    /** Already copied and verified: left alone. */
    skipped: number;
    /** Refused or failed (status crc_mismatch, conflict or failed): retried by the next run. */
    failed: number;
    /** Copied, but the Kit had replaced the file since the export set it: the Kit's pointer stands. */
    kitKept: number;
    /** URL refreshes because a page's URLs had expired or were about to. */
    urlRefreshes: number;
    bytes: number;
    /** Not copied, or copied and deleted again: the row's Shop was purged for shop/redact (status `redacted`). */
    redacted: number;
    /** Not copied, or copied and deleted again: the Kit no longer holds the row (status `row_gone`). */
    rowGone: number;
    /**
     * Not copied: the row has no Shop to key the file under (status `unscoped`).
     * The row is imported without the file; the operator decides (exit 4).
     */
    unscoped: number;
    /**
     * File rows of the model still to copy in kit.file_migration when this run
     * finished the model (any status but done, redacted, row_gone, unscoped),
     * whichever run planned them. The run is complete only when this is 0 for
     * every model (glow-kit#64), whether or not the manifest still declares
     * the field. 0 for a `skipFiles` run, which copies no file.
     */
    open: number;
}
/**
 * A shop/redact or customers/redact Gadget handled during the overlap (an
 * imported shopifyGdprRequest row) that the Kit has not applied: no `done`
 * kit.gdpr_requests row for the same Shop (and customer). Gadget deleted the
 * rows; the Kit still holds what earlier passes imported.
 */
export interface UnappliedRedaction {
    /** The shopifyGdprRequest id. */
    id: string;
    topic: "shop/redact" | "customers/redact";
    shopId: string | null;
    shopDomain: string | null;
}
export interface ExportReport {
    app: string;
    source: string;
    /** Which pass of the export this run belonged to (a new pass starts after every model finished). */
    pass: number;
    models: ModelReport[];
    /** All requests the source made during this run, per model (`_fileDownloads`: downloads from a Gadget host). */
    requests: Record<string, number>;
    /** Gadget's side of this run, with its estimated credit cost. */
    gadget: GadgetUsage;
    /** Rows refused this run (sum of the models' `conflicts`). */
    conflicts: number;
    /** Of those, the rows the Kit deleted (sum of the models' `kitDeleted`). */
    kitDeleted: number;
    /** Rows of shop/redact-purged Shops skipped (sum of the models' `redacted`). */
    redacted: number;
    /** The finished models' not-seen counts, summed. */
    notSeen: number;
    /** Files with no Shop to key them under, not copied (sum of the models' `files.unscoped`). */
    filesUnscoped: number;
    /**
     * Redactions Gadget handled that the Kit has not applied. Each must be
     * applied through the Kit's own handler before cutover (the CLI exits 6
     * until none is left).
     */
    unappliedRedactions: UnappliedRedaction[];
    /** True when every model finished and no file is left failed. Conflicts, unscoped files, not-seen rows and unapplied redactions are for the operator, and do not change it. */
    complete: boolean;
}
/**
 * A Kit row a finished pass did not see in Gadget. `kit_created`: the export
 * never wrote it (no digest in kit.export_row), so the Kit made it.
 * `gadget_deleted`: an earlier pass wrote it, so Gadget has since deleted it.
 * `orphaned`: Gadget still has it, but this pass kept Gadget's copy out as an
 * orphan (`--orphans skip`; kit.export_orphan names the missing parent), so
 * the Kit's row is the one an earlier pass wrote, or the Kit's own
 * (glow-platform#148 item 11).
 */
export interface NotSeenRow {
    id: string;
    reason: "kit_created" | "gadget_deleted" | "orphaned";
}
/** Requests and DB reads sent to Gadget, and the credits they are estimated to cost. */
export interface GadgetUsage {
    requests: number;
    dbReads: number;
    /** 0.1 per request + 0.05 per DB read (see `estimateCredits`). An estimate: not reconciled against Gadget's usage dashboard. */
    estimatedCredits: number;
    basis: string;
}
/** Progress events, for a CLI to print. Never carries row values or URLs. */
export type ExportEvent = {
    type: "model-start";
    model: string;
    resumed: boolean;
    done: boolean;
} | {
    type: "page";
    model: string;
    page: number;
    rows: number;
    inserted: number;
    updated: number;
    unchanged: number;
} | {
    type: "file";
    model: string;
    recordId: string;
    field: string;
    status: string;
    bytes: number;
} | {
    type: "model-done";
    model: string;
    report: ModelReport;
};
