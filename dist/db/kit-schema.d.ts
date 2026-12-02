import type { Database, Queryable } from "./database.js";
/** The advisory lock every bootstrap of the `kit` schema takes, in the transaction that runs its DDL. */
export declare const KIT_SCHEMA_LOCK = "select pg_advisory_xact_lock(hashtext('glow-kit:kit-schema'))";
/** A catalog collision from a concurrent CREATE ... IF NOT EXISTS: unique_violation, duplicate_table, duplicate_schema, duplicate_object. */
export declare const CATALOG_RACE: ReadonlySet<string>;
/**
 * Run `ddl` in one transaction under KIT_SCHEMA_LOCK. With `present`, it is
 * asked again under the lock and the DDL runs only when it answers false (the
 * process that waited finds what the other one made). A catalog collision is
 * retried once; any other error (the role may not CREATE, the database is
 * down) is thrown as it is.
 */
export declare function applyKitSchema(db: Pick<Database, "transaction">, ddl: string, present?: (tx: Queryable) => Promise<boolean>): Promise<void>;
/**
 * Look first, with no lock (`presentSql` selects one boolean column,
 * `present`), and when something is missing apply `ddl` with applyKitSchema,
 * asking `presentSql` again under the lock. So the runtime role, which may not
 * CREATE, never runs DDL against tables the owner role made.
 */
export declare function ensureKitSchema(db: Pick<Database, "query" | "transaction">, presentSql: string, ddl: string): Promise<void>;
