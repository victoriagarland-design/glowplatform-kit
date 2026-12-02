import type { Logger } from "pino";
import { type FileStore } from "../files/index.js";
import type { ValidationError } from "./client/errors.js";
import { GadgetRecord } from "./client/records.js";
import { type ReadContext, type Row } from "./read.js";
import type { ModelMeta } from "./schema.js";
import { type UploadHooks } from "./files.js";
export type { UploadHooks } from "./files.js";
/** The advisory lock a direct-upload claim holds for its transaction, per token. */
export declare const DIRECT_UPLOAD_LOCK = "glow-kit:direct-upload:";
/** Which row column values are for: an update's id, or a create (`id` set once one is reserved). */
export interface WriteTarget {
    id?: string;
}
export interface WriteContext extends ReadContext {
    files?: () => FileStore;
    /** Where a failed after-commit file delete is reported. */
    logger?: Pick<Logger, "error">;
    uploads?: UploadHooks;
}
/** The Gadget field name a column is known by (`shopId` → `shop`). */
export declare function apiIdentifierOf(model: ModelMeta, key: string): string;
export declare function validate(model: ModelMeta, values: Record<string, unknown>, creating: boolean): ValidationError[];
/**
 * Field values (record or params shape) → column values, keyed by column key.
 * File fields get their final value here, but the files themselves are only
 * stored by insertRow/updateRow (PENDING_FILES).
 */
export declare function columnValues(ctx: WriteContext, model: ModelMeta, fields: Record<string, unknown>, only?: Set<string>, target?: WriteTarget): Promise<Record<string, unknown>>;
export declare function shopProtectedKeys(model: ModelMeta): ReadonlySet<string> | null;
/** How long the commit-unknown hook waits for a COMMIT still in flight to finish before keeping its files. */
export declare const COMMIT_IN_FLIGHT_WAIT_MS = 2000;
/** True when `key` is one of this record's own files (`[public/]<model>/<shop>/<id>/<uuid>-<name>`), not a `{ key }` naming another's. */
export declare function isRecordFileKey(key: string, model: ModelMeta, id: string): boolean;
/** INSERT a row from column values; returns its id. */
/**
 * INSERT one row. `opts.callerId`: the row takes `values.id` even in a model
 * whose ids the Kit numbers itself (api.internal's create, as Gadget's
 * Internal API allows), and the model's id sequence is moved past it so the
 * next numbered insert cannot collide with it.
 */
export declare function insertRow(ctx: WriteContext, model: ModelMeta, values: Record<string, unknown>, opts?: {
    callerId?: boolean;
}): Promise<string>;
/** UPDATE one row (limited to what the principal may see); false when there was no such row. */
export declare function updateRow(ctx: WriteContext, model: ModelMeta, id: string, values: Record<string, unknown>): Promise<boolean>;
/** DELETE one row (limited to what the principal may see); false when there was no such row. */
export declare function deleteRow(ctx: WriteContext, model: ModelMeta, id: string): Promise<boolean>;
/**
 * `api.internal.<model>.deleteMany({ filter, search })`: delete every row the
 * filter matches, in bounded 250-row chunks, running none of the model's actions.
 * Gadget's semantics: no filter deletes every row of the model.
 *
 * The principal's tenancy condition is part of the statement, as it is for
 * findMany: a Shop principal deletes only its own Shop's rows, whatever the
 * filter says. The internal principal (what `api.internal` is) has no
 * condition, so an unfiltered internal deleteMany empties the model across
 * every Shop. Files of the deleted rows go once the delete commits.
 * Returns how many rows went.
 */
export declare function deleteMany(ctx: WriteContext, model: ModelMeta, args?: {
    filter?: unknown;
    search?: unknown;
}): Promise<number>;
/** Load one row as a server-side record (all fields, DateTimes as Dates), or null. */
export declare function loadRecord(ctx: ReadContext, model: ModelMeta, id: string): Promise<GadgetRecord | null>;
export declare function recordFromRow(model: ModelMeta, row: Row, persisted: boolean): GadgetRecord;
/** A new, unsaved record with the model's defaults, as Gadget's create actions receive it. */
export declare function newRecord(model: ModelMeta): GadgetRecord;
/**
 * Gadget's `save(record)`: validate and INSERT (new record) or UPDATE (only
 * the changed fields), then refresh the record from the row so `record.id`,
 * timestamps and defaults are set.
 */
export declare function saveRecord(ctx: WriteContext, model: ModelMeta, record: GadgetRecord): Promise<void>;
/** Gadget's `deleteRecord(record)`. */
export declare function deleteRecordRow(ctx: WriteContext, model: ModelMeta, record: GadgetRecord): Promise<void>;
