import type { Database } from "../db/database.js";
export declare const GDPR_TABLE = "kit.gdpr_requests";
export declare const GDPR_SCHEMA_SQL = "\ncreate schema if not exists kit;\ncreate table if not exists kit.gdpr_requests (\n  id bigint generated always as identity primary key,\n  webhook_id text not null,\n  topic text not null check (topic in ('customers/data_request', 'customers/redact', 'shop/redact')),\n  shop_domain text not null,\n  shop_id text,\n  payload jsonb not null,\n  status text not null check (status in ('received', 'running', 'done', 'refused', 'halted', 'awaiting_export')),\n  reason text,\n  progress jsonb not null default '{}'::jsonb,\n  passes integer not null default 0,\n  batches integer not null default 0,\n  rows_deleted bigint not null default 0,\n  rows_anonymised bigint not null default 0,\n  files_deleted bigint not null default 0,\n  lease_until timestamptz,\n  lease_token text,\n  received_at timestamptz not null default now(),\n  started_at timestamptz,\n  finished_at timestamptz,\n  updated_at timestamptz not null default now(),\n  constraint gdpr_requests_webhook_id_key unique (webhook_id)\n);\ncreate index if not exists gdpr_requests_running on kit.gdpr_requests (updated_at) where status = 'running';\ncreate index if not exists gdpr_requests_shop on kit.gdpr_requests (shop_domain, received_at);\ncomment on table kit.gdpr_requests is 'glow-kit compliance requests: one row per customers/data_request, customers/redact and shop/redact delivery, with what was done. Kept after the redaction as its record.';\ncreate table if not exists kit.shop_uninstall_stamps (\n  shop_domain text primary key,\n  token_generation integer,\n  token_created_at text,\n  uninstalled_at timestamptz not null default now()\n);\ncomment on table kit.shop_uninstall_stamps is 'glow-kit: per Shop, the Admin token its last app/uninstalled judged (generation and created_at as auth info() reads them), written in the uninstall transaction. shop/redact copies it at admission and removes only that token, never one a reinstall stored since. Null when the Shop had no token then.';\n";
export declare function ensureGdprSchema(db: Pick<Database, "query" | "transaction">): Promise<void>;
export interface GdprRequestRow {
    id: string;
    webhook_id: string;
    topic: string;
    shop_domain: string;
    shop_id: string | null;
    payload: any;
    status: string;
    reason: string | null;
    progress: GdprProgress;
    passes: number;
    batches: number;
    rows_deleted: string;
    rows_anonymised: string;
    files_deleted: string;
}
export interface GdprProgress {
    /** Steps finished, by key (`rows:<model>`, `cascade:<parent>:<child>`, `files:<prefix>`, `root`). */
    done?: string[];
    /** Rows deleted (or anonymised) per model. */
    deleted?: Record<string, number>;
    anonymised?: Record<string, number>;
    /** Files deleted per prefix. */
    files?: Record<string, number>;
    /** Per-model matching row counts (customers/data_request). */
    counts?: Record<string, number>;
    /** shop/redact: the Shop's rows deleted from the Kit's own tables (webhook_inbox, sync_seen, sync_runs, sync_models). */
    kit?: Record<string, number>;
    /** customers/redact: the waiting inbox deliveries that named the customer, deleted. */
    deliveries?: number;
    /** Wall time of each pass, ms. */
    passMs?: number[];
    /**
     * shop/redact: the Admin token the Shop's last app/uninstalled judged
     * (kit.shop_uninstall_stamps), copied when the request was recorded; token
     * cleanup removes that token only. Null: the uninstall saw no token. Absent:
     * no uninstall was recorded (an older Kit, or no Kit lifecycle), and cleanup
     * is skipped (Shopify revokes the token at uninstall).
     */
    tokenStamp?: {
        generation: number;
        createdAt: string;
    } | null;
    retained?: Record<string, string>;
}
