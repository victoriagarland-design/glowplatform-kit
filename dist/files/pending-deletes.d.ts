import type { Logger } from "pino";
import type { Database, Queryable } from "../db/database.js";
import type { FileStore } from "./index.js";
import type { Schema } from "../compat/schema.js";
export declare const PENDING_FILE_DELETES = "kit.pending_file_deletes";
export declare const FILES_SCHEMA_SQL = "\ncreate schema if not exists kit;\ncreate table if not exists kit.pending_file_deletes (\n  id bigint generated always as identity primary key,\n  key text not null,\n  model text not null,\n  record_id text not null,\n  old_shop text,\n  new_shop text,\n  attempts integer not null default 0,\n  last_error text,\n  created_at timestamptz not null default now(),\n  next_at timestamptz not null default now() + interval '1 minute'\n);\ncreate index if not exists pending_file_deletes_due on kit.pending_file_deletes (next_at);\ncomment on table kit.pending_file_deletes is 'glow-kit: a file key a committed write dropped (a replaced file, or the old key after a Shop move), written in that write''s transaction and deleted once the store has deleted the key. The Kit''s upkeep drains rows whose after-commit delete failed or never ran.';\n\ncreate schema if not exists kit;\ncreate table if not exists kit.file_refs (\n  key text not null,\n  model text not null,\n  record_id text not null,\n  field text not null,\n  created_at timestamptz not null default now(),\n  primary key (key, model, record_id, field)\n);\ncomment on table kit.file_refs is 'glow-kit: a row whose file field names a stored file another row owns (a backend { key }). Written and removed in the transaction of the write that sets or drops it; a file is deleted only once neither its owner row nor any row here names it.';\n";
export declare function ensureFilesSchema(db: Pick<Database, "query" | "transaction">): Promise<void>;
/**
 * The table, on the connection of the write that needs it, inside that write's transaction
 * (compat/write.ts, dropsAtomically). Never on start, so a Kit whose database is down still starts
 * and answers 503; never on a second connection, so a write holding the pool's only connection does
 * not wait for another (Vera, glow-kit#148 round 2). Present (the Platform's migrator made it): one
 * catalog read per database once a transaction that saw it commits, then none. Absent: KIT_SCHEMA_LOCK, look again, and the DDL, all in the
 * write's transaction, so it commits or rolls back with the write; it is taken as made only once
 * that commits. A role that may not CREATE fails the write rather than drop a file unrecorded.
 * `key` is what the answer is kept for (the database); `afterCommit` is the write's runner's.
 */
export declare function filesTableInTransaction(q: Pick<Queryable, "query">, key: object, afterCommit: (hook: () => void) => Promise<void>): Promise<void>;
export interface PendingFileDelete {
    key: string;
    model: string;
    recordId: string;
    oldShop: string | null;
    newShop: string | null;
}
/** Record a dropped key on `q` (the write's own transaction, when one is open); returns the row's id. */
export declare function recordPendingDelete(q: Pick<Queryable, "query">, d: PendingFileDelete): Promise<string>;
/** The row of a key the store has deleted. */
export declare function forgetPendingDelete(q: Pick<Queryable, "query">, id: string): Promise<void>;
/** The most rows one drain takes. */
export declare const DRAIN_LIMIT = 200;
export interface DrainResult {
    deleted: number;
    failed: number;
    /** Rows forgotten without a delete: a row still names the key (its owner again, or a share; #151). */
    kept: number;
}
/**
 * Delete the keys of due rows, then the rows. Each row is claimed by pushing
 * its next_at out first (a claim commits on its own), so two drains at once
 * never take the same row, and a drain that dies mid-way leaves the row due
 * again after its back-off. A delete that fails records the error and backs off.
 */
export declare function drainPendingDeletes(deps: {
    db: Pick<Database, "query" | "transaction">;
    files: () => FileStore;
    logger: Pick<Logger, "error" | "info">;
    limit?: number;
    schema?: Schema;
}): Promise<DrainResult>;
/** An error's message, never throwing (a null-prototype rejection has no toString). */
export declare function safeMessage(error: unknown): string;
