import { ensureKitSchema } from "../db/kit-schema.js";
export const GDPR_TABLE = "kit.gdpr_requests";
export const GDPR_SCHEMA_SQL = `
create schema if not exists kit;
create table if not exists kit.gdpr_requests (
  id bigint generated always as identity primary key,
  webhook_id text not null,
  topic text not null check (topic in ('customers/data_request', 'customers/redact', 'shop/redact')),
  shop_domain text not null,
  shop_id text,
  payload jsonb not null,
  status text not null check (status in ('received', 'running', 'done', 'refused', 'halted', 'awaiting_export')),
  reason text,
  progress jsonb not null default '{}'::jsonb,
  passes integer not null default 0,
  batches integer not null default 0,
  rows_deleted bigint not null default 0,
  rows_anonymised bigint not null default 0,
  files_deleted bigint not null default 0,
  lease_until timestamptz,
  lease_token text,
  received_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint gdpr_requests_webhook_id_key unique (webhook_id)
);
create index if not exists gdpr_requests_running on kit.gdpr_requests (updated_at) where status = 'running';
create index if not exists gdpr_requests_shop on kit.gdpr_requests (shop_domain, received_at);
comment on table kit.gdpr_requests is 'glow-kit compliance requests: one row per customers/data_request, customers/redact and shop/redact delivery, with what was done. Kept after the redaction as its record.';
create table if not exists kit.shop_uninstall_stamps (
  shop_domain text primary key,
  token_generation integer,
  token_created_at text,
  uninstalled_at timestamptz not null default now()
);
comment on table kit.shop_uninstall_stamps is 'glow-kit: per Shop, the Admin token its last app/uninstalled judged (generation and created_at as auth info() reads them), written in the uninstall transaction. shop/redact copies it at admission and removes only that token, never one a reinstall stored since. Null when the Shop had no token then.';
`;
const PRESENT = `select to_regclass('kit.gdpr_requests') is not null and to_regclass('kit.shop_uninstall_stamps') is not null as present`;
export async function ensureGdprSchema(db) {
    await ensureKitSchema(db, PRESENT, GDPR_SCHEMA_SQL);
}
