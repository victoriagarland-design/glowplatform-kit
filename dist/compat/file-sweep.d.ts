import type { Database } from "../db/database.js";
import type { FileStore } from "../files/index.js";
import type { Schema } from "./schema.js";
/** The shortest grace window the sweep accepts. */
export declare const SWEEP_MIN_AGE_FLOOR_MS: number;
/** The default grace window. */
export declare const SWEEP_MIN_AGE_DEFAULT_MS: number;
export interface OrphanFile {
    key: string;
    model: string;
    size: number;
    updated: Date;
    /** Dry run: `would-delete`. Applied: `deleted`, `kept` (a row named it by the time its lock was held) or `failed: <message>`. */
    outcome: string;
}
export interface SweepResult {
    orphans: OrphanFile[];
    /** Objects listed under the file models' prefixes. */
    listed: number;
    /** Objects younger than the grace window, left alone. */
    young: number;
    /** Shares found in the scan; with `apply`, recorded in `kit.file_refs`. */
    shares: number;
}
export declare function sweepOrphanFiles(deps: {
    db: Pick<Database, "query" | "transaction">;
    files: FileStore;
    schema: Schema;
    apply?: boolean;
    minAgeMs?: number;
    now?: () => Date;
}): Promise<SweepResult>;
/** Tab-separated, with a header: key, model, size, updated, outcome. */
export declare function formatSweep(result: SweepResult): string;
