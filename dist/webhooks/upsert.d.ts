import type { Schema } from "../compat/schema.js";
import type { Runner } from "../compat/tx.js";
import type { UpsertFn } from "./types.js";
export interface UpsertDeps {
    schema: Schema;
    runner: Pick<Runner, "query">;
    /** Epoch ms for createdAt / updatedAt (the jobs clock, so a TestClock drives it). */
    now(): number;
    /** The attempt's signal: once aborted (the handler's timeoutMs passed), every upsert is refused. */
    signal?: AbortSignal;
}
export declare class UpsertError extends Error {
    /**
     * True only when a later attempt can succeed (the Shop's row not recorded
     * yet, the attempt past its timeoutMs). False, the default, for a refusal no
     * retry can change: the processor marks the event dead at once.
     */
    readonly retryable: boolean;
    /**
     * The SQLSTATE, when the database refused the upsert's statement with one in
     * isFinalSqlState: final when the statement raised it, retryable when a
     * trigger it fired did (raisedByTrigger).
     */
    readonly code: string | undefined;
    /** The constraint the database named, when it named one. */
    readonly constraint: string | undefined;
    /**
     * True for the one retryable refusal that waits on another party: the
     * webhook's Shop has no shopifyShop row yet. The processor holds such an
     * event only for NO_SHOP_HOLD_MS (glow-platform#306).
     */
    readonly noShop: boolean;
    constructor(message: string, opts?: {
        retryable?: boolean;
        code?: string | undefined;
        constraint?: string | undefined;
        noShop?: boolean;
    });
}
/** The SQLSTATEs no retry can change when the upsert's own statement raises them (see the header for what is retried, and why). */
export declare const FINAL_SQLSTATES: ReadonlySet<string>;
/** True for the SQLSTATEs in FINAL_SQLSTATES and all of class 22 (data exception). */
export declare function isFinalSqlState(code: string | undefined): boolean;
export declare const SQLSTATE_NAMES: Readonly<Record<string, string>>;
/**
 * True when the refusal came from a trigger (or any function) the upsert's
 * statement fired, not from the statement itself: pg's `where` (CONTEXT) has a
 * line that names a function or a statement it ran. The test is positive,
 * because the statement's own refusals carry CONTEXT lines too, and which ones
 * depends on the server's settings: `unnamed portal parameter $2 = '...'`, the
 * same with `with parameters: $1 = ..., $2 = ...` when
 * log_parameter_max_length_on_error is set, and `JSON data, line 1: ...` for
 * a jsonb value. The error's `table` is not used: a partitioned target's own
 * refusal names the partition, not the model's table.
 */
export declare function raisedByTrigger(_table: string, error: {
    where?: unknown;
    table?: unknown;
}): boolean;
export declare const NO_SHOP_YET = "this webhook's Shop has no shopifyShop row yet";
/**
 * The conflict rule above, as the `where` of an `on conflict … do update`
 * (`t` the stored row, `excluded` the incoming one): the stored version is null
 * or not newer, and, given an owner column, the stored row is the same Shop's.
 * `version` and `owner` are quoted identifiers. Only the webhook upsert below
 * uses it in src/; the exporter (glow-platform#16) applies a similar rule in its
 * own SQL (src/export/run.ts), where its ledger decides equal or missing versions. test/seam-a/export-review2.test.ts imports
 * it to stand in for a webhook upsert racing the export (glow-platform#137 D).
 */
export declare function monotonicWhere(version: string, owner?: string): string;
/** An upsert bound to one webhook's Shop (null when the Shop has no shopifyShop row). */
export declare function createUpsert(deps: UpsertDeps, shopId: string | null): UpsertFn;
/** The `upsert` a handler gets when the App has no compat (no manifest to write through). */
export declare const noUpsert: UpsertFn;
