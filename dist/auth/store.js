import { tokenAad } from "./crypto.js";
export const TOKENS_TABLE = "kit.shopify_tokens";
export const BREAKER_TABLE = "kit.shopify_auth_breaker";
export const AUTH_SCHEMA_SQL = `
create schema if not exists kit;
create table if not exists kit.shopify_tokens (
  shop text primary key check (shop ~ '^[a-z0-9][a-z0-9-]*\\.myshopify\\.com$'),
  status text not null default 'active' check (status in ('active', 'reauth_required', 'shop_unavailable')),
  access_token text not null,
  refresh_token text,
  scope text not null default '',
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  source text not null check (source in ('import', 'refresh', 'migrate', 'token_exchange', 'oauth')),
  generation bigint not null default 1,
  import_steps_pending smallint not null default 0 check (import_steps_pending between 0 and 10),
  last_refreshed_at timestamptz,
  failure_code text,
  failure_status integer,
  failure_message text,
  failed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint shopify_tokens_expiring_pair check ((refresh_token is null) = (access_token_expires_at is null))
);
comment on table kit.shopify_tokens is 'glow-kit auth: one Shopify offline token set per Shop, AES-256-GCM ciphertext. Not an App model.';
create table if not exists kit.shopify_auth_breaker (
  id boolean primary key default true check (id),
  tripped_at timestamptz,
  last_held_at timestamptz,
  held integer not null default 0,
  updated_at timestamptz not null default now()
);
comment on table kit.shopify_auth_breaker is 'glow-kit auth: the terminal-marking circuit breaker. Open while tripped_at is set; closed by a successful token call or resetTerminalBreaker().';
`;
export const AUTH_SCHEMA_COLUMNS = {
    [TOKENS_TABLE]: [
        "shop", "status", "access_token", "refresh_token", "scope", "access_token_expires_at", "refresh_token_expires_at",
        "source", "generation", "import_steps_pending", "last_refreshed_at", "failure_code", "failure_status",
        "failure_message", "failed_at", "created_at", "updated_at",
    ],
    [BREAKER_TABLE]: ["id", "tripped_at", "last_held_at", "held", "updated_at"],
};
export class TokenStore {
    keys;
    clientId;
    constructor(keys, clientId) {
        this.keys = keys;
        this.clientId = clientId;
    }
    #aad(shop, field) {
        return tokenAad(this.clientId, shop, field);
    }
    async read(q, shop) {
        const { rows } = await q.query(`select * from ${TOKENS_TABLE} where shop = $1`, [shop]);
        const row = rows[0];
        if (!row)
            return null;
        const keys = this.keys();
        return {
            shop: row.shop,
            status: row.status,
            tokens: {
                accessToken: keys.decrypt(row.access_token, this.#aad(shop, "access_token")),
                refreshToken: row.refresh_token ? keys.decrypt(row.refresh_token, this.#aad(shop, "refresh_token")) : null,
                scope: row.scope,
                accessTokenExpiresAt: row.access_token_expires_at,
                refreshTokenExpiresAt: row.refresh_token_expires_at,
            },
            source: row.source,
            generation: Number(row.generation),
            importStepsPending: Number(row.import_steps_pending),
            lastRefreshedAt: row.last_refreshed_at,
            failureCode: row.failure_code,
        };
    }
    async info(q, shop) {
        const { rows } = await q.query(`select * from ${TOKENS_TABLE} where shop = $1`, [shop]);
        const row = rows[0];
        if (!row)
            return null;
        return {
            shop: row.shop,
            status: row.status,
            kind: row.refresh_token ? "expiring" : "non_expiring",
            scope: row.scope,
            accessTokenExpiresAt: row.access_token_expires_at?.toISOString() ?? null,
            refreshTokenExpiresAt: row.refresh_token_expires_at?.toISOString() ?? null,
            source: row.source,
            generation: Number(row.generation),
            importStepsPending: Number(row.import_steps_pending),
            lastRefreshedAt: row.last_refreshed_at?.toISOString() ?? null,
            failure: row.failure_code
                ? { code: row.failure_code, status: row.failure_status, message: row.failure_message, at: row.failed_at.toISOString() }
                : null,
            keyId: this.keys().kidOf(row.access_token),
            createdAt: row.created_at.toISOString(),
            updatedAt: row.updated_at.toISOString(),
        };
    }
    async write(q, shop, tokens, source, opts = {}) {
        const keys = this.keys();
        const refreshed = source === "refresh" || source === "migrate";
        const { rows } = await q.query(`insert into ${TOKENS_TABLE} as t
         (shop, status, access_token, refresh_token, scope, access_token_expires_at, refresh_token_expires_at, source, last_refreshed_at, import_steps_pending)
       values ($1, 'active', $2, $3, $4, $5, $6, $7, case when $8 then now() end, $9)
       on conflict (shop) do update set
         import_steps_pending = case
           when excluded.source = 'import' then excluded.import_steps_pending
           when excluded.source in ('refresh', 'migrate') then greatest(t.import_steps_pending - 1, 0)
           else 0 end,
         status = 'active', access_token = excluded.access_token, refresh_token = excluded.refresh_token,
         scope = excluded.scope, access_token_expires_at = excluded.access_token_expires_at,
         refresh_token_expires_at = excluded.refresh_token_expires_at, source = excluded.source,
         last_refreshed_at = coalesce(excluded.last_refreshed_at, t.last_refreshed_at),
         generation = t.generation + 1,
         failure_code = null, failure_status = null, failure_message = null, failed_at = null,
         updated_at = now()
       returning generation`, [
            shop,
            keys.encrypt(tokens.accessToken, this.#aad(shop, "access_token")),
            tokens.refreshToken ? keys.encrypt(tokens.refreshToken, this.#aad(shop, "refresh_token")) : null,
            tokens.scope,
            tokens.accessTokenExpiresAt,
            tokens.refreshTokenExpiresAt,
            source,
            refreshed,
            source === "import" ? Math.max(0, Math.min(10, opts.importSteps ?? 0)) : 0,
        ]);
        return Number(rows[0].generation);
    }
    async markTerminal(q, shop, code, status, message) {
        await q.query(`update ${TOKENS_TABLE} set status = $2, failure_code = $2, failure_status = $3, failure_message = $4, failed_at = now(), updated_at = now() where shop = $1`, [shop, code, status, message.slice(0, 500)]);
    }
    async clearTerminal(q, shop) {
        const { rowCount } = await q.query(`update ${TOKENS_TABLE} set status = 'active', failure_code = null, failure_status = null, failure_message = null, failed_at = null, updated_at = now() where shop = $1 and status <> 'active'`, [shop]);
        return (rowCount ?? 0) > 0;
    }
    async recentTerminal(q, windowSeconds, except) {
        const { rows } = await q.query(`select count(*) as n from ${TOKENS_TABLE}
        where status <> 'active' and failure_status is not null and failed_at > now() - make_interval(secs => $1) and shop <> $2`, [windowSeconds, except]);
        return Number(rows[0]?.n ?? 0);
    }
    async lockBreaker(q) {
        const { rows } = await q.query(`insert into ${BREAKER_TABLE} as b (id) values (true)
         on conflict (id) do update set id = b.id
       returning tripped_at, last_held_at, held`);
        const r = rows[0];
        return { trippedAt: r.tripped_at, lastHeldAt: r.last_held_at, held: Number(r.held) };
    }
    async holdRefusal(q) {
        const { rows } = await q.query(`update ${BREAKER_TABLE} set
         held = case when tripped_at is null then 1 else held + 1 end,
         tripped_at = coalesce(tripped_at, now()), last_held_at = now(), updated_at = now()
       where id returning tripped_at, last_held_at, held`);
        const r = rows[0];
        return { trippedAt: r.tripped_at, lastHeldAt: r.last_held_at, held: Number(r.held) };
    }
    async closeBreaker(q) {
        const { rows } = await q.query(`update ${BREAKER_TABLE} b set tripped_at = null, last_held_at = null, held = 0, updated_at = now()
         from (select tripped_at, last_held_at, held from ${BREAKER_TABLE} where id and tripped_at is not null for update) old
       where b.id returning old.tripped_at, old.last_held_at, old.held`);
        const r = rows[0];
        return r ? { trippedAt: r.tripped_at, lastHeldAt: r.last_held_at, held: Number(r.held) } : null;
    }
    async breaker(q) {
        const { rows } = await q.query(`select tripped_at, last_held_at, held from ${BREAKER_TABLE} where id`);
        const r = rows[0];
        return r ? { trippedAt: r.tripped_at, lastHeldAt: r.last_held_at, held: Number(r.held) } : { trippedAt: null, lastHeldAt: null, held: 0 };
    }
    async missingSchema(q) {
        const tables = Object.keys(AUTH_SCHEMA_COLUMNS);
        const { rows } = await q.query(`select n.nspname || '.' || c.relname as tbl, a.attname as col
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
         join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
        where c.relkind in ('r', 'p') and n.nspname || '.' || c.relname = any($1::text[])`, [tables]);
        const have = new Set(rows.map((r) => `${r.tbl}.${r.col}`));
        const present = new Set(rows.map((r) => r.tbl));
        const missing = [];
        for (const t of tables) {
            if (!present.has(t))
                missing.push(t);
            else
                for (const c of AUTH_SCHEMA_COLUMNS[t])
                    if (!have.has(`${t}.${c}`))
                        missing.push(`${t}.${c}`);
        }
        return missing;
    }
    async delete(q, shop, ifToken) {
        const { rowCount } = ifToken
            ? await q.query(`delete from ${TOKENS_TABLE} where shop = $1 and generation = $2 and date_trunc('milliseconds', created_at) = $3::timestamptz`, [
                shop,
                ifToken.generation,
                ifToken.createdAt,
            ])
            : await q.query(`delete from ${TOKENS_TABLE} where shop = $1`, [shop]);
        return (rowCount ?? 0) > 0;
    }
    async counts(q) {
        const { rows } = await q.query(`select status, count(*) as n from ${TOKENS_TABLE} group by status`);
        const out = { active: 0, reauth_required: 0, shop_unavailable: 0 };
        for (const r of rows)
            out[r.status] = Number(r.n);
        return out;
    }
    async rotate(q) {
        const keys = this.keys();
        const { rows } = await q.query(`select shop, access_token, refresh_token from ${TOKENS_TABLE} for update`);
        let n = 0;
        for (const row of rows) {
            const stale = keys.kidOf(row.access_token) !== keys.activeKid || (row.refresh_token && keys.kidOf(row.refresh_token) !== keys.activeKid);
            if (!stale)
                continue;
            const a = keys.encrypt(keys.decrypt(row.access_token, this.#aad(row.shop, "access_token")), this.#aad(row.shop, "access_token"));
            const r = row.refresh_token
                ? keys.encrypt(keys.decrypt(row.refresh_token, this.#aad(row.shop, "refresh_token")), this.#aad(row.shop, "refresh_token"))
                : null;
            await q.query(`update ${TOKENS_TABLE} set access_token = $2, refresh_token = $3, updated_at = now() where shop = $1`, [row.shop, a, r]);
            n++;
        }
        return n;
    }
}
