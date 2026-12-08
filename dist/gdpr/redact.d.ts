import type { Logger } from "pino";
import type { Database, Queryable } from "../db/database.js";
import type { FileStore } from "../files/index.js";
import type { PlannedModel, RedactionPlan } from "./map.js";
export interface PurgeSettings {
    /** Rows per delete statement (default 5000). */
    batchSize: number;
    /** A pass stops starting batches after this long and hands over to the next pass (default 240 000). */
    passMs: number;
    /** A pass's claim on its request; renewed every batch (default passMs + 60 000). */
    leaseMs: number;
}
export declare const PURGE_DEFAULTS: PurgeSettings;
export interface RunnerDeps {
    db: Database;
    files: () => FileStore;
    plan: RedactionPlan;
    logger: Logger;
    settings: PurgeSettings;
    /** The jobs schema the Shop's background jobs live in (JOBS_SCHEMA when not given). */
    jobsSchema?: string;
}
/** The SQL predicate that keeps a statement inside one Shop, against the model's own table. */
export declare function shopPredicate(pm: PlannedModel, shopParam: string, domainParam: string | null): string;
/** The compliance topics. Their inbox rows are the requests themselves: shop/redact keeps them, reduced to the Shop's ids. */
export declare const COMPLIANCE_TOPICS: readonly string[];
/**
 * A per-Shop lock, held by shop/redact's last step and by every customers/*
 * request as it is recorded: a request recorded while the purge finishes
 * waits for it, then sees it done and is stored already reduced.
 *
 * Two lock orders take it with the Shop row (glow-kit#171). The export page
 * (src/export/redaction.ts) and the purge take the Shop row first, then this.
 * cutLateDelivery (module.ts) takes this first, then the Shop row for share.
 * On one Shop the two can deadlock, and Postgres aborts one with 40P01. Both
 * recover: the export retries the page (retryTransient), and the inbox retries
 * the delivery (40P01 is not a final UpsertError). That costs a delay, not lost
 * work, and seam tests pin both (gdpr-lock-order, export-customers-redact). A
 * new caller that cannot retry must take the Shop row first, then this.
 */
export declare const SHOP_REQUEST_LOCK = "select pg_advisory_xact_lock(hashtext('glow-kit:gdpr-shop:' || lower($1::text)))";
/**
 * Topics outside `customers/*` whose top-level `id` is the customer (marketing
 * consent, tags). `customer_account_settings/update` stays out (#99): in
 * Shopify's 2026-10 webhook reference its payload (a CustomerSettingsRecord:
 * `url`, `customer_accounts_version`, `login_required_at_checkout`,
 * `login_links_visible_on_storefront_and_checkout`) is the Shop's customer
 * account settings, with no `id` and no customer in it.
 */
export declare const CUSTOMER_ID_TOPICS: readonly string[];
/** A compliance request's payload reduced to the Shop's ids (and the data request's id). */
export declare const REDUCED_PAYLOAD: (col: string) => string;
interface KitTable {
    /** The table that must exist (another module creates it). */
    table: string;
    /** Deletes up to $2 of the Shop's rows ($1 = the lowercased domain). */
    sql: string;
}
/** The Shop's rows in the Kit's own tables, in delete order (sync_seen before the runs that name it). */
export declare const KIT_SHOP_TABLES: readonly KitTable[];
export type PurgeStep = {
    key: string;
    kind: "rows";
    pm: PlannedModel;
} | {
    key: string;
    kind: "cascade";
    pm: PlannedModel;
    child: PlannedModel["cascade"][number];
} | {
    key: string;
    kind: "files";
    prefix: string;
} | {
    key: "root";
    kind: "root";
};
/** shop/redact's steps, in order: rows (children first), then every file prefix of the Shop, then the Shop row's tombstone. */
export declare function purgeSteps(plan: RedactionPlan, shopId: string): PurgeStep[];
export type PassOutcome = "done" | "continue" | "halted" | "busy" | "finished-already";
export interface PassResult {
    outcome: PassOutcome;
    /** When busy: the claim held by another pass runs out then. */
    leaseUntil?: Date;
    pass?: number;
    batches?: number;
    rows?: number;
}
/**
 * One pass of a shop/redact purge. Claims the request (a lease another pass
 * cannot take until it lapses), re-checks the Shop is uninstalled, then runs
 * batches until the plan is done or `passMs` is spent. Each batch's delete,
 * install check and progress write commit together.
 */
export declare function runPurgePass(deps: RunnerDeps, requestId: string): Promise<PassResult>;
/** The marks one shop/redact file page takes, from performance.now(): asked for a connection, began, locked, listed, checked, deleted, saved. */
interface FilePageMarks {
    asked: number;
    began: number;
    locked: number;
    listed: number;
    checked: number;
    deleted: number;
    saved: number;
}
/** The fields of one file page's log line (glow-kit#78): counts and whole milliseconds, nothing that names an object. */
export declare function filePageTimings(page: number, counts: {
    listed: number;
    kept: number;
    deleted: number;
}, t: FilePageMarks, committed: number): {
    listed: number;
    kept: number;
    deleted: number;
    page: number;
    /** Waiting for a pool connection and BEGIN. */
    connectMs: number;
    /** The `for share` on the Shop row (waits while a reinstall's lifecycle transaction holds it). */
    lockWaitMs: number;
    listMs: number;
    /** The query for keys another Shop's rows still name. */
    checkMs: number;
    deleteMs: number;
    /** The progress write. */
    saveMs: number;
    commitMs: number;
    /** From the lock granted to the commit: how long a reinstall waits behind this page at most. */
    lockHeldMs: number;
    /** From BEGIN (returned) to the commit: how long the page held one of the pool's connections inside its transaction. */
    connectionHeldMs: number;
};
/**
 * The Shop segment of one of a record's own file keys
 * (`[public/]<model>/<shop>/<id>/<uuid>-<name>`), or null for any other key
 * (a `{ key }` the backend pointed at another record's file is that record's).
 */
export declare function ownFileKeyShop(key: string, model: string, id: string): string | null;
/**
 * Of these keys under a Shop's prefix, the ones a row now in ANOTHER Shop names in its own file
 * column, mapped to `<model>/<id>` (for the log: a key embeds the upload's name). Such a row moved
 * after an earlier Kit stored its file, which stayed under the old Shop's prefix (glow-platform#126
 * item 5). The row's Shop must read as a different, known Shop: a row whose Shop reads null, or
 * this Shop, does not keep its file. A model the plan has no Shop for keeps nothing.
 */
export declare function namedElsewhere(db: Queryable, plan: RedactionPlan, shopId: string, domain: string, keys: string[]): Promise<Map<string, string>>;
/** The `key` of a file column's value (a StoredFile as jsonb or JSON text), or null. */
export declare function fileKeyOf(value: unknown): string | null;
export interface CustomerRef {
    id: string | null;
    email: string | null;
    phone: string | null;
    orders: string[];
}
/** The payload's customer, normalised: ids as strings, blanks dropped. */
export declare function customerOf(payload: any, ordersKey: "orders_to_redact" | "orders_requested"): CustomerRef;
/** The customer predicate for one model (params start at $3), or null when none of its keys has a value. */
export declare function customerPredicate(pm: PlannedModel, who: CustomerRef, params: unknown[]): string | null;
export interface CustomerRedactResult {
    deleted: Record<string, number>;
    anonymised: Record<string, number>;
    files: number;
    batches: number;
}
/** customers/redact: delete (or anonymise) the customer's rows in every mapped model, within the Shop. */
export declare function redactCustomer(deps: RunnerDeps, shopId: string, domain: string, who: CustomerRef): Promise<CustomerRedactResult>;
/**
 * A phone number as its E.164 digits: every digit, with the `+`, spaces,
 * dashes, dots and brackets dropped (`+1 (555) 010-0000` is `15550100000`).
 * An extension at the end (`ext. 45`, `extension 45`, `x45`, `#45`) is
 * dropped first. Null for a value with fewer than 7 digits, which is no phone number.
 */
export declare function phoneDigits(phone: string | null): string | null;
/**
 * Matches the phone as a whole number in text, written with or without
 * separators, and not inside a longer number (a digit before or after it,
 * separators allowed in between, means a longer number: kept). A North
 * American number (`1` and 10 digits) also matches its 10-digit national
 * form, and a bare 10-digit one its `1` form: both are the same E.164 number.
 */
export declare function phonePattern(phone: string | null): string | null;
/**
 * customers/redact: the Shop's deliveries still waiting in kit.webhook_inbox
 * (dead, or `received` and not yet handled) that name the customer, deleted.
 * A delivery names the customer when its payload holds the customer's id
 * (`customer_id` or `customer.id` at any depth, the Customer gid, or the
 * top-level id of a customers/* topic), the email as a whole address
 * anywhere, the phone as a whole number anywhere (#99, `phonePattern`), or an
 * order in `orders_to_redact` (`order_id` at any depth, the Order gid, or the
 * top-level id of an orders/* topic). Compliance deliveries
 * are the requests themselves and stay, as does the delivery being handled
 * (`keepInboxId`). Processed and ignored rows are not touched: the inbox trims
 * them 7 days after processing, inside Shopify's 30 days.
 */
export declare function purgeCustomerDeliveries(db: Queryable, domain: string, who: CustomerRef, keepInboxId: string | null): Promise<number>;
/** customers/data_request: how many rows each mapped model holds for the customer, within the Shop. */
export declare function countCustomerRows(deps: Pick<RunnerDeps, "db" | "plan">, shopId: string, domain: string, who: CustomerRef): Promise<Record<string, number>>;
/** The customer's rows per mapped model (for an App's export hook), at most `limit` per model. */
export declare function collectCustomerRows(deps: Pick<RunnerDeps, "db" | "plan">, shopId: string, domain: string, who: CustomerRef, limit?: number): Promise<Record<string, Record<string, unknown>[]>>;
export {};
