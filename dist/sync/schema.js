import { ensureKitSchema } from "../db/kit-schema.js";
export { KIT_SCHEMA_LOCK } from "../db/kit-schema.js";
export const SYNC_RUNS_ADDED_COLUMNS = Object.freeze([
    ["lease_token", "text"],
    ["heals", "integer not null default 0"],
]);
export const SYNC_SEEN_ADDED_COLUMNS = Object.freeze([["created_at", "timestamptz"]]);
export const SYNC_SCHEMA_SQL = `
create schema if not exists kit;
create table if not exists kit.sync_runs (
  id bigint generated always as identity primary key,
  shop_domain text not null,
  kind text not null check (kind in ('backfill', 'reconcile', 'sweep')),
  models text[] not null,
  since timestamptz,
  reason text not null,
  status text not null default 'queued' check (status in ('queued', 'running', 'done', 'stopped', 'failed', 'canceled')),
  model_index integer not null default 0,
  phase text not null default 'list' check (phase in ('list', 'bulk-start', 'bulk-poll', 'bulk-read', 'diff')),
  cursor text,
  pages integer not null default 0,
  bulk_id text,
  bulk_url text,
  attempts integer not null default 0,
  steps integer not null default 0,
  lease_until timestamptz,
  lease_token text,
  heals integer not null default 0,
  then_kind text check (then_kind in ('backfill', 'reconcile', 'sweep')),
  stats jsonb not null default '{}',
  error text,
  created_at timestamptz not null,
  started_at timestamptz,
  updated_at timestamptz not null,
  finished_at timestamptz
);
create unique index if not exists sync_runs_one_active on kit.sync_runs (shop_domain) where status in ('queued', 'running');
create index if not exists sync_runs_shop on kit.sync_runs (shop_domain, id desc);
${SYNC_RUNS_ADDED_COLUMNS.map(([c, t]) => `alter table kit.sync_runs add column if not exists ${c} ${t};`).join("\n")}
comment on table kit.sync_runs is 'glow-kit Shopify sync: one row per backfill, reconcile or sweep run; at most one active run per Shop.';
create table if not exists kit.sync_seen (
  run_id bigint not null,
  model text not null,
  id text not null,
  created_at timestamptz,
  primary key (run_id, model, id)
);
${SYNC_SEEN_ADDED_COLUMNS.map(([c, t]) => `alter table kit.sync_seen add column if not exists ${c} ${t};`).join("\n")}
comment on table kit.sync_seen is 'glow-kit Shopify sync: the ids a deletion sweep listed, deleted when its run ends.';
create table if not exists kit.sync_models (
  shop_domain text not null,
  model text not null,
  completed_at timestamptz not null,
  primary key (shop_domain, model)
);
comment on table kit.sync_models is 'glow-kit Shopify sync: per Shop and model, the start of the last run that fetched the model to the end.';
`;
const added = (table, cols) => `(select count(*) from pg_catalog.pg_attribute
        where attrelid = to_regclass('${table}') and not attisdropped
          and attname in (${cols.map(([c]) => `'${c}'`).join(", ")})) = ${cols.length}`;
const PRESENT = `select to_regclass('kit.sync_runs') is not null and to_regclass('kit.sync_seen') is not null and to_regclass('kit.sync_models') is not null
  and ${added("kit.sync_runs", SYNC_RUNS_ADDED_COLUMNS)}
  and ${added("kit.sync_seen", SYNC_SEEN_ADDED_COLUMNS)} as present`;
export async function ensureSyncSchema(db) {
    await ensureKitSchema(db, PRESENT, SYNC_SCHEMA_SQL);
}
