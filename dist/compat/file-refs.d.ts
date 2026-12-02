import type { Queryable } from "../db/database.js";
import type { FileStore } from "../files/index.js";
import type { Schema } from "./schema.js";
export declare const FILE_REFS_SQL = "\ncreate schema if not exists kit;\ncreate table if not exists kit.file_refs (\n  key text not null,\n  model text not null,\n  record_id text not null,\n  field text not null,\n  created_at timestamptz not null default now(),\n  primary key (key, model, record_id, field)\n);\ncomment on table kit.file_refs is 'glow-kit: a row whose file field names a stored file another row owns (a backend { key }). Written and removed in the transaction of the write that sets or drops it; a file is deleted only once neither its owner row nor any row here names it.';\n";
/** Hold `key` against a delete until this transaction ends: a write that sets a `{ key }`. */
export declare function lockKeyShared(q: Pick<Queryable, "query">, key: string): Promise<void>;
/** Hold `key` against new references until this transaction ends: a delete. */
export declare function lockKeyExclusive(q: Pick<Queryable, "query">, key: string): Promise<void>;
export interface FileShare {
    key: string;
    model: string;
    recordId: string;
    field: string;
}
export declare function recordShare(q: Pick<Queryable, "query">, s: FileShare): Promise<void>;
export declare function dropShare(q: Pick<Queryable, "query">, s: FileShare): Promise<void>;
/** The model name and record id a row file's key names, or null for a key of any other shape. */
export declare function keyOwner(key: string): {
    model: string;
    recordId: string;
} | null;
/** The `key` of a file column's value (a StoredFile, as JSON text or parsed), or null. */
export declare function fileKeyOfValue(value: unknown): string | null;
/** True when the row `key` names as its owner still has `key` in one of its file fields. */
export declare function ownerNames(q: Pick<Queryable, "query">, schema: Schema, key: string): Promise<boolean>;
/** True when any row other than the owner names `key` (an absent table: none can, since writes make it first). */
export declare function sharedBy(q: Pick<Queryable, "query">, key: string): Promise<boolean>;
export type DeleteOutcome = "deleted" | "referenced";
/**
 * Delete `key` from the store unless a row still names it. Call inside a transaction of its own (`tx`
 * runs on it): the exclusive key lock is held until that ends, so no share can commit between the
 * check and the delete. `schema` absent: only the shares are checked (an App without compat models).
 * A store error propagates, and the caller's transaction rolls back (it wrote nothing).
 */
export declare function deleteIfUnreferenced(tx: Pick<Queryable, "query">, schema: Schema | undefined, store: Pick<FileStore, "delete">, key: string): Promise<DeleteOutcome>;
