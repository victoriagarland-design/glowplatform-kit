import type { FileStore } from "../files/index.js";
import type { CustomerHashKey } from "../gdpr/customer-hash.js";
import type { RedactionPlan } from "../gdpr/map.js";
import type { ExportDatabase, ExportEvent, ExportManifest, ExportReport, ExportSource, NotSeenRow } from "./types.js";
export declare const DEFAULT_PAGE_SIZE = 250;
export interface ExportOptions {
    /** The Kit App id (one export_progress row set per App). */
    app: string;
    manifest: ExportManifest;
    db: ExportDatabase;
    source: ExportSource;
    /** Where file fields' bytes go. Required when a model has file fields, unless `skipFiles`. */
    store?: FileStore | null;
    skipFiles?: boolean;
    /** Only these models (still in import order). Default: all of the manifest's. */
    models?: string[];
    pageSize?: number;
    orphans?: "fail" | "skip";
    /** Stop once this many source rows have been read in this run. */
    maxRows?: number;
    /** Stop once the source has made this many requests in this run. */
    maxRequests?: number;
    fileConcurrency?: number;
    /** Tries per file on a network failure (default 3). */
    fileAttempts?: number;
    /** Waits between those tries (tests pass a fake). */
    sleep?: (ms: number) => Promise<void>;
    /** For downloading file URLs (default global fetch). */
    fetch?: typeof fetch;
    now?: () => number;
    refreshMarginMs?: number;
    /** Failed URL refreshes per page before its remaining files are left for the next run (default 2). */
    maxRefreshFailures?: number;
    /** Retries per download answered 429/500/502/503/504 (default 4). */
    downloadRetries?: number;
    onEvent?: (e: ExportEvent) => void;
    /**
     * A finished model's Kit rows this pass did not see in Gadget, with why
     * (kit_created or gadget_deleted). For a local file the operator reviews:
     * never log them.
     */
    onNotSeen?: (model: string, rows: NotSeenRow[]) => void | Promise<void>;
    /**
     * Runs once the run lock is held, before anything else touches the database
     * or the source (the CLI counts and checks its estimate here, so a run that
     * refuses busy has asked Gadget nothing). A throw ends the run.
     */
    preflight?: () => Promise<void>;
    /**
     * The App's resolved gdpr.redaction map (resolveRedaction), so a
     * customers/redact customer's rows stay out. Without it a run refuses once
     * kit.gdpr_requests holds a customers/redact that was not refused.
     */
    redaction?: RedactionPlan;
    /**
     * The keys a customers/redact request's email and phone hashes were made
     * with (customerHashKeys of the App's SHOPIFY_API_SECRET, and _PREVIOUS).
     * Needed when the map matches a model by email or phone.
     */
    customerHashKeys?: readonly CustomerHashKey[];
    /** Tries per page (and per file's finishing transaction) on a deadlock or serialization failure. Default 4. */
    transientAttempts?: number;
}
/** Another run of the same App holds the export lock on this database. */
export declare class ExportBusyError extends Error {
    constructor(message: string);
}
export declare class ExportOrphanError extends Error {
    readonly orphans: Array<{
        model: string;
        recordId: string;
        field: string;
        parentModel: string;
        parentId: string;
    }>;
    constructor(message: string, orphans: Array<{
        model: string;
        recordId: string;
        field: string;
        parentModel: string;
        parentId: string;
    }>);
}
export declare class ExportLimitError extends Error {
    constructor(message: string);
}
export declare function isTransient(error: unknown): boolean;
/**
 * Run `fn` (a whole transaction) again when Postgres rolled it back on a
 * deadlock or a serialization failure: up to `attempts` tries in all, waiting
 * about 50 ms, 100 ms, 200 ms (plus jitter) between them. Any other error, or
 * the last try's, is thrown.
 */
export declare function retryTransient<T>(fn: () => Promise<T>, opts?: {
    attempts?: number;
    sleep?: (ms: number) => Promise<void>;
    onRetry?: (error: unknown, attempt: number) => void;
}): Promise<T>;
export declare function runExport(opts: ExportOptions): Promise<ExportReport>;
/**
 * Copy every file of the model left unfinished (not done, redacted, row_gone
 * or unscoped), 250 records at a time, with URLs fetched fresh. Before
 * asking for them: a file whose row the Kit no longer holds is `row_gone`,
 * and one whose Shop the Kit redacted is `redacted`, each with anything a
 * crashed run left at its key deleted. The copy checks both again after the
 * put (files.ts finishCopy).
 */
export interface OpenFileRow {
    record_id: string;
    field: string;
    shop_id: string | null;
    dest_key: string | null;
    file_name: string | null;
    mime_type: string | null;
    expected_size: string | null;
}
/**
 * The model's unfinished file rows in kit.file_migration, `pageSize` at a time,
 * in (record_id, field) order. The cursor is the whole sort key: a record whose
 * rows straddle a page boundary keeps its later fields (glow-kit#64; continuing
 * on record_id alone skipped them). Rows the caller finishes meanwhile do not
 * move the cursor, which only ever goes forward.
 */
export declare function openFilePages(db: Pick<ExportDatabase, "query">, app: string, model: string, pageSize?: number): AsyncGenerator<OpenFileRow[]>;
/** Unfinished file rows the sweep reads at a time. */
export declare const SWEEP_PAGE = 250;
