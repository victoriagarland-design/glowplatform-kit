import { ensureKitSchema } from "../db/kit-schema.js";
export const INBOX_TABLE = "kit.webhook_inbox";
export const USAGE_TABLE = "kit.usage_daily";
export const QUARANTINE_TABLE = "kit.webhook_quarantine";
export const EVENTS_TABLE = "kit.webhook_events";
export const CLAIM_RESOURCE_SQL = `coalesce(nullif(regexp_replace(i.resource_gid, '^gid://shopify/[A-Za-z]+/', ''), ''), i.payload ->> 'id', '')`;
export const WEBHOOKS_SCHEMA_SQL = `
create schema if not exists kit;
create table if not exists kit.webhook_inbox (
  id bigint generated always as identity primary key,
  webhook_id text not null,
  event_id text,
  topic text not null,
  shop_domain text not null,
  api_version text,
  triggered_at timestamptz,
  resource_gid text,
  door text not null check (door in ('pubsub', 'https', 'reconcile')),
  payload jsonb not null,
  status text not null default 'received' check (status in ('received', 'processed', 'ignored', 'dead')),
  attempts integer not null default 0,
  replays integer not null default 0,
  last_error text,
  received_at timestamptz not null,
  queued_at timestamptz not null,
  processed_at timestamptz,
  dead_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint webhook_inbox_webhook_id_key unique (webhook_id)
);
create index if not exists webhook_inbox_queued on kit.webhook_inbox (queued_at) where status = 'received';
create index if not exists webhook_inbox_done on kit.webhook_inbox (processed_at) where status in ('processed', 'ignored');
create index if not exists webhook_inbox_dead on kit.webhook_inbox (dead_at) where status = 'dead';
comment on table kit.webhook_inbox is 'glow-kit webhook inbox: one row per unique X-Shopify-Webhook-Id. processed/ignored rows are trimmed after 7 days; received rows are kept; dead rows 90 days, compliance topics until replayed.';
create table if not exists kit.usage_daily (
  day date not null,
  shop_domain text not null,
  events bigint not null default 0 check (events >= 0),
  updated_at timestamptz not null default now(),
  primary key (day, shop_domain)
);
comment on table kit.usage_daily is 'glow-kit metering: unique webhooks stored per Shop per UTC day. Duplicates, rejects, compliance topics and reconcile are not counted.';
create table if not exists kit.webhook_quarantine (
  day date not null,
  door text not null check (door in ('pubsub', 'https')),
  reason text not null,
  events bigint not null default 0 check (events >= 0),
  updated_at timestamptz not null default now(),
  primary key (day, door, reason)
);
create table if not exists kit.webhook_events (
  topic text not null,
  event_id text not null,
  resource text not null default '',
  shop_domain text not null,
  inbox_id bigint not null,
  received_at timestamptz not null,
  body_sha256 text,
  constraint webhook_events_claim primary key (topic, event_id, resource)
);
do $upgrade$
begin
  if to_regclass('kit.webhook_events_claim') is null then
    alter table kit.webhook_events add column if not exists resource text not null default '';
    alter table kit.webhook_events add column if not exists body_sha256 text;
    update kit.webhook_events e set resource = ${CLAIM_RESOURCE_SQL}
      from kit.webhook_inbox i where i.id = e.inbox_id;
    alter table kit.webhook_events drop constraint if exists webhook_events_pkey;
    alter table kit.webhook_events add constraint webhook_events_claim primary key (topic, event_id, resource);
  end if;
end
$upgrade$;
create index if not exists webhook_events_received on kit.webhook_events (received_at);
comment on table kit.webhook_events is 'glow-kit webhook events: the first inbox row of each (topic, X-Shopify-Event-Id, resource), with the sha256 of its body. A later delivery with the same key and the same body is stored ignored; one with another body is processed. Either way it is not counted. Trimmed after 8 days.';
comment on column kit.webhook_events.resource is 'The resource the delivery is about: admin_graphql_api_id without its gid://shopify/<Type>/ prefix, else the body''s id, else the empty string.';
comment on column kit.webhook_events.body_sha256 is 'Hex sha256 of the claiming delivery''s raw body. Null only on claims made before the body hash was recorded, which then match no body.';
comment on table kit.webhook_quarantine is 'glow-kit webhook quarantine: deliveries a door acked but did not store, counted per UTC day, door and reason. Counts only, never a message. Trimmed after 90 days.';
`;
const PRESENT = `select to_regclass('kit.webhook_inbox') is not null and to_regclass('kit.usage_daily') is not null and to_regclass('kit.webhook_quarantine') is not null and to_regclass('kit.webhook_events_claim') is not null as present`;
export async function ensureWebhooksSchema(db) {
    await ensureKitSchema(db, PRESENT, WEBHOOKS_SCHEMA_SQL);
}
