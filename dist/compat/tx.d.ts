import type pg from "pg";
import type { Logger } from "pino";
import { type Database } from "../db/database.js";
import { type ShopSlots } from "./shop-slots.js";
export declare const MAX_TRANSACTION_MS = 8000;
/** What a rollback hook is told about the transaction it undoes. */
export interface RollbackOutcome {
    /**
     * True when the work ran to the end and the COMMIT itself failed (a dropped
     * connection after COMMIT was sent): the transaction may have committed.
     * Always false for a savepoint rolling back.
     */
    commitUnknown: boolean;
}
export type RollbackHook = (outcome: RollbackOutcome) => Promise<void> | void;
export declare const HOOK_AFTER_END = "this transaction (or savepoint) has already ended; an onRollback or afterCommit hook registered now would never run";
export declare class Runner {
    #private;
    readonly db: Database;
    readonly maxTransactionMs: number;
    readonly onAfterCommitError: (error: unknown) => void;
    /** The per-Shop share of the pool; without it, nothing is capped. */
    readonly shopSlots?: ShopSlots | undefined;
    readonly logger?: Pick<Logger, "warn"> | undefined;
    readonly now: () => number;
    constructor(db: Database, maxTransactionMs?: number, onAfterCommitError?: (error: unknown) => void, 
    /** The per-Shop share of the pool; without it, nothing is capped. */
    shopSlots?: ShopSlots | undefined, logger?: Pick<Logger, "warn"> | undefined, now?: () => number);
    /** Run `fn` for `shopId`'s session: every connection it checks out takes one of the Shop's slots first. */
    forShop<T>(shopId: string, fn: () => Promise<T>): Promise<T>;
    /**
     * Run a query on the current transaction, or on the pool when there is none. A bare query stays bare (no BEGIN:
     * a pg_xact_status read after an unknown COMMIT and a hook's statements need that) and is bounded at
     * maxTransactionMs + SERVER_BACKSTOP_MS, the bound a transaction's server-side backstop gives (it has no
     * in-process timer in front of it). Past it, it fails with GGT_TRANSACTION_TIMEOUT and the server is told to
     * stop it, so it holds a pool connection for 10 s at most, not the pool's 35 s query_timeout. A hook's
     * statement can still outlive the hook's lease (armed at maxTransactionMs), which keeps its slot until it ends
     * (glow-kit#261, glow-platform#120 item 6).
     */
    query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
    /**
     * Run writes: inside the current transaction when there is one, else in one short transaction of their
     * own, bounded like a read and failing with GGT_TRANSACTION_TIMEOUT past it. `api.internal` writes use
     * it, so a create and its read-back commit together (glow-platform#120, item 6).
     */
    write<T>(fn: () => Promise<T>): Promise<T>;
    /**
     * Run a read: inside the current transaction when there is one, else in a
     * short transaction of its own with the same 8 s bound (statement_timeout
     * plus the timer), failing with GGT_READ_TIMEOUT past it.
     */
    read<T>(fn: () => Promise<T>): Promise<T>;
    get inTransaction(): boolean;
    /**
     * Run `fn` in a transaction: a new one, or a savepoint of the current one.
     * `afterCommit` hooks registered inside run once the outermost transaction
     * has committed (immediately, when `fn` ran without one).
     */
    transaction<T>(fn: () => Promise<T>, options?: {
        signal?: AbortSignal;
    }): Promise<T>;
    /** Run `fn` outside any current transaction (used for onSuccess and non-transactional actions). */
    outside<T>(fn: () => Promise<T>): Promise<T>;
    /**
     * Queue `hook` for after the outermost commit, or run it now when no
     * transaction is open. Queued in a savepoint, it runs only if that savepoint
     * is released and the transaction then commits. Throws once the current
     * transaction (or savepoint) has ended.
     */
    afterCommit(hook: () => Promise<void> | void): Promise<void>;
    /**
     * Queue `hook` to undo work done outside the database if the current
     * transaction (or savepoint) rolls back. Returns false, queueing nothing,
     * when no transaction is open: the caller's own failure handling is all
     * there is. Throws once the current transaction (or savepoint) has ended.
     */
    onRollback(hook: RollbackHook): boolean;
}
