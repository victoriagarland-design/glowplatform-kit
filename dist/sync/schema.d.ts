import type { Database } from "../db/database.js";
/** Moved to src/db/kit-schema.ts, shared by every kit-schema bootstrap; re-exported here for existing imports. */
export { KIT_SCHEMA_LOCK } from "../db/kit-schema.js";
/**
 * Columns added to kit.sync_runs after its first release (4ccea4e), with their
 * types. `create table if not exists` leaves an older table as it is, so each
 * is added by an `alter table ... add column if not exists` in SYNC_SCHEMA_SQL,
 * and ensureSyncSchema checks for them on start. Add every new column here.
 */
export declare const SYNC_RUNS_ADDED_COLUMNS: ReadonlyArray<readonly [string, string]>;
/**
 * The same for kit.sync_seen. `created_at`: the listed record's createdAt at
 * Shopify, where the count guard bounds its count by created_at
 * (glow-platform#83), else null.
 */
export declare const SYNC_SEEN_ADDED_COLUMNS: ReadonlyArray<readonly [string, string]>;
export declare const SYNC_SCHEMA_SQL: string;
/**
 * Create the tables and added columns when anything is missing, under the lock
 * every kit-schema bootstrap takes, with its one retry on a catalog collision
 * (src/db/kit-schema.ts, glow-platform#83).
 */
export declare function ensureSyncSchema(db: Pick<Database, "query" | "transaction">): Promise<void>;
