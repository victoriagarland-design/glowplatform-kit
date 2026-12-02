export const HANDOVER_TABLE = "kit.token_handover";
export const HANDOVER_STATES = ["pending", "imported", "refreshed", "verified", "failed", "needs_exchange"];
export const HANDOVER_SCHEMA_SQL = `
create schema if not exists kit;
create table if not exists kit.token_handover (
  app text not null,
  shop text not null check (shop ~ '^[a-z0-9][a-z0-9-]*\\.myshopify\\.com$'),
  gadget_environment text not null,
  gadget_shop_id text,
  state text not null default 'pending' check (state in ('pending', 'imported', 'refreshed', 'verified', 'failed', 'needs_exchange')),
  refreshes smallint not null default 0 check (refreshes between 0 and 10),
  attempts integer not null default 0,
  failure_step text,
  failure_code text,
  failure_message text,
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (app, shop)
);
comment on table kit.token_handover is 'glow-kit handover-tokens: per-Shop progress of the Gadget token handover. No token or ciphertext; the truth about the tokens is kit.shopify_tokens.';
`;
export const HANDOVER_SCHEMA_COLUMNS = [
    "app", "shop", "gadget_environment", "gadget_shop_id", "state", "refreshes", "attempts", "failure_step", "failure_code",
    "failure_message", "verified_at", "created_at", "updated_at",
];
export const HANDOVER_PRESENT_SQL = `select (select count(*) from pg_attribute a where a.attrelid = to_regclass('kit.token_handover') and a.attnum > 0 and not a.attisdropped and a.attname = any(array[${HANDOVER_SCHEMA_COLUMNS.map((c) => `'${c}'`).join(", ")}])) = ${HANDOVER_SCHEMA_COLUMNS.length} as present`;
