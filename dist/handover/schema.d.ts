export declare const HANDOVER_TABLE = "kit.token_handover";
export declare const HANDOVER_STATES: readonly ["pending", "imported", "refreshed", "verified", "failed", "needs_exchange"];
export type HandoverState = (typeof HANDOVER_STATES)[number];
export declare const HANDOVER_SCHEMA_SQL = "\ncreate schema if not exists kit;\ncreate table if not exists kit.token_handover (\n  app text not null,\n  shop text not null check (shop ~ '^[a-z0-9][a-z0-9-]*\\.myshopify\\.com$'),\n  gadget_environment text not null,\n  gadget_shop_id text,\n  state text not null default 'pending' check (state in ('pending', 'imported', 'refreshed', 'verified', 'failed', 'needs_exchange')),\n  refreshes smallint not null default 0 check (refreshes between 0 and 10),\n  attempts integer not null default 0,\n  failure_step text,\n  failure_code text,\n  failure_message text,\n  verified_at timestamptz,\n  created_at timestamptz not null default now(),\n  updated_at timestamptz not null default now(),\n  primary key (app, shop)\n);\ncomment on table kit.token_handover is 'glow-kit handover-tokens: per-Shop progress of the Gadget token handover. No token or ciphertext; the truth about the tokens is kit.shopify_tokens.';\n";
/** Every column the CLI reads or writes; it refuses a database that lacks one. */
export declare const HANDOVER_SCHEMA_COLUMNS: readonly string[];
/**
 * SQL answering one boolean `present`: the table and every column exist. Read from the catalog (pg_attribute), not
 * information_schema, which hides a table the role has no privilege on: the runtime role would read "missing" and try the DDL.
 */
export declare const HANDOVER_PRESENT_SQL: string;
