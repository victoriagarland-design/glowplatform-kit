import { createHash } from "node:crypto";
import { POOL_DEFAULT_MAX } from "../db/database.js";
import { applyKitSchema } from "../db/kit-schema.js";
import { parseKeyring, tokenAad } from "./crypto.js";
import { AdminGuard } from "./admin-guard.js";
import { AuthSchemaError, ShopifyAuthError, TokenKeyError, scrub } from "./errors.js";
import { verifySessionToken } from "./session-token.js";
import { parseShop } from "./shop.js";
import { ShopifyClient } from "./shopify-client.js";
import { TokenGuard } from "./token-guard.js";
import { AUTH_SCHEMA_SQL, TokenStore } from "./store.js";
export const AUTH_LOCK_CLASS = 0x4b415554;
export const DEFAULT_REFRESH_MARGIN_SECONDS = 300;
export const DEFAULT_LOCK_TIMEOUT_MS = 15_000;
export const BACKGROUND_REFRESH_MIN_LIFE_MS = 60_000;
export const STALE_TOKEN_MIN_LIFE_MS = 15_000;
export const DEFAULT_ADMIN_API_VERSION = "2026-10";
export const DEFAULT_TERMINAL_BREAKER = { shops: 5, windowSeconds: 900 };
export const AUTH_SCHEMA_OUT_OF_DATE = "auth schema out of date";
const NON_EXPIRING_REJECTED = /Non-expiring access tokens are no longer accepted/i;
const LOCK_NOT_AVAILABLE = "55P03";
const isLockTimeout = (error) => error?.code === LOCK_NOT_AVAILABLE;
const SCHEMA_LOG_EVERY_MS = 60_000;
const sha = (s) => createHash("sha256").update(s).digest("hex").slice(0, 12);
export class ShopifyAuth {
    client;
    store;
    apiKey;
    #cfg;
    #log;
    #keys;
    #schema;
    #slots;
    #guard;
    #tokenGuard;
    #inflight = new Map();
    #background = new Set();
    #schemaLoggedAt = 0;
    constructor(cfg) {
        this.#cfg = cfg;
        this.apiKey = cfg.apiKey;
        this.#log = cfg.logger.child({ module: "auth" });
        this.#keys = typeof cfg.keys === "object" ? cfg.keys : undefined;
        this.store = new TokenStore(() => this.keyring(), cfg.apiKey);
        this.#slots = new Slots(Math.max(1, Math.floor(cfg.maxLockedCalls ?? POOL_DEFAULT_MAX / 2)));
        this.#guard = new AdminGuard(cfg.adminApi ?? {}, () => this.#now());
        this.#tokenGuard = new TokenGuard(cfg.tokenEndpoint ?? {}, () => this.#now());
        this.client = new ShopifyClient({
            apiKey: cfg.apiKey,
            apiSecret: cfg.apiSecret,
            ...(cfg.shopify ?? {}),
            ...(cfg.now ? { now: cfg.now } : {}),
        });
    }
    keyring() {
        return (this.#keys ??= parseKeyring(typeof this.#cfg.keys === "string" ? this.#cfg.keys : undefined));
    }
    #now() {
        return this.#cfg.now?.() ?? Date.now();
    }
    ensureSchema() {
        return (this.#schema ??= (async () => {
            const db = this.#cfg.db;
            if (!(await this.store.missingSchema(db)).length)
                return;
            let ddlError;
            try {
                await applyKitSchema(db, AUTH_SCHEMA_SQL, async (tx) => !(await this.store.missingSchema(tx)).length);
            }
            catch (error) {
                ddlError = error;
            }
            const missing = await this.store.missingSchema(db);
            if (missing.length)
                throw new AuthSchemaError(missing, ddlError);
        })().catch((error) => {
            this.#schema = undefined;
            throw error;
        }));
    }
    verifySessionToken(token) {
        return verifySessionToken(token, {
            apiKey: this.#cfg.apiKey,
            apiSecret: this.#cfg.apiSecret,
            ...(this.#cfg.clockSkewSeconds !== undefined ? { clockSkewSeconds: this.#cfg.clockSkewSeconds } : {}),
            now: this.#now(),
        });
    }
    async getAccessToken(shop) {
        const s = this.#shop(shop);
        await this.ensureSchema();
        const row = await this.store.read(this.#cfg.db, s);
        if (!row)
            throw new ShopifyAuthError("no_token", s, "no token set is stored for this shop");
        if (row.status !== "active")
            throw this.#terminalError(row);
        if (this.#usable(row.tokens))
            return row.tokens.accessToken;
        if (!row.tokens.refreshToken && this.#cfg.migrateNonExpiring === false)
            return row.tokens.accessToken;
        const cooling = this.#tokenGuard.coolingFor(s);
        if (cooling) {
            if (this.#staleUsable(row.tokens))
                return row.tokens.accessToken;
            throw new ShopifyAuthError("shopify_unreachable", s, `the last token refresh for this shop failed; not trying again for ${Math.ceil(cooling / 1000)} s`, { retryAfterMs: cooling });
        }
        try {
            if (!row.tokens.refreshToken)
                await this.#single(`migrate:${s}`, () => this.migrate(s, row.generation));
            else
                await this.#single(`refresh:${s}`, () => this.refresh(s, { ifGeneration: row.generation }));
        }
        catch (error) {
            if (!(error instanceof ShopifyAuthError) || error.terminal || error.code === "no_token")
                throw error;
            this.#tokenGuard.refreshFailed(s);
            if (!this.#staleUsable(row.tokens))
                throw error;
            this.#log.warn({ shop: s, code: error.code, shopifyStatus: error.shopifyStatus, accessTokenExpiresAt: row.tokens.accessTokenExpiresAt?.toISOString() ?? null }, "auth: token refresh failed; using the stored token while it lasts");
            return row.tokens.accessToken;
        }
        const fresh = await this.store.read(this.#cfg.db, s);
        if (!fresh)
            throw new ShopifyAuthError("no_token", s, "the token set was deleted while refreshing");
        if (fresh.status !== "active")
            throw this.#terminalError(fresh);
        return fresh.tokens.accessToken;
    }
    async info(shop) {
        await this.ensureSchema();
        return this.store.info(this.#cfg.db, this.#shop(shop));
    }
    async refresh(shop, opts = {}) {
        const s = this.#shop(shop);
        await this.ensureSchema();
        return this.#locked(s, async (tx, row) => {
            if (!row)
                return { error: new ShopifyAuthError("no_token", s, "no token set is stored for this shop") };
            if (row.status !== "active")
                return { error: this.#terminalError(row) };
            const stale = opts.ifGeneration !== undefined ? row.generation === opts.ifGeneration : opts.force || !this.#usable(row.tokens);
            if (!stale) {
                this.#log.debug({ shop: s, generation: row.generation }, "auth: already refreshed by another holder");
                return { ok: { refreshed: false, generation: row.generation } };
            }
            const refreshToken = row.tokens.refreshToken;
            if (!refreshToken)
                return { error: new ShopifyAuthError("bad_request", s, "the stored token is non-expiring; migrate it instead of refreshing") };
            const rtExp = row.tokens.refreshTokenExpiresAt;
            if (rtExp && rtExp.getTime() <= this.#now()) {
                const error = new ShopifyAuthError("reauth_required", s, `refresh token expired at ${rtExp.toISOString()}`);
                await this.store.markTerminal(tx, s, "reauth_required", null, error.message);
                return { error };
            }
            return this.#callAndStore(tx, s, "refresh", () => this.client.refresh(s, refreshToken));
        });
    }
    async migrate(shop, ifGeneration) {
        const s = this.#shop(shop);
        await this.ensureSchema();
        return this.#locked(s, async (tx, row) => {
            if (!row)
                return { error: new ShopifyAuthError("no_token", s, "no token set is stored for this shop") };
            if (row.status !== "active")
                return { error: this.#terminalError(row) };
            if (row.tokens.refreshToken || (ifGeneration !== undefined && row.generation !== ifGeneration)) {
                return { ok: { refreshed: false, generation: row.generation } };
            }
            const token = row.tokens.accessToken;
            return this.#callAndStore(tx, s, "migrate", () => this.client.migrate(s, token));
        });
    }
    async #callAndStore(tx, shop, source, call) {
        let ticket;
        try {
            ticket = this.#tokenGuard.admit(shop);
        }
        catch (error) {
            return { error: error };
        }
        let tokens;
        try {
            tokens = await call();
        }
        catch (error) {
            if (!(error instanceof ShopifyAuthError)) {
                this.#tokenGuard.release(ticket);
                throw error;
            }
            this.#reportToken(ticket, error);
            if (error.terminal)
                return { error: await this.#markTerminal(tx, shop, error, source) };
            this.#log.warn({ shop, code: error.code, shopifyStatus: error.shopifyStatus }, `auth: ${source} failed`);
            return { error };
        }
        this.#reportToken(ticket, null);
        this.#tokenGuard.refreshSucceeded(shop);
        const generation = await this.store.write(tx, shop, tokens, source);
        this.#log.info({ shop, generation, source, accessTokenExpiresAt: tokens.accessTokenExpiresAt?.toISOString() }, `auth: ${source} stored a new token set`);
        return { ok: { refreshed: true, generation }, afterCommit: () => this.#closeBreaker(`a ${source} for ${shop} succeeded`) };
    }
    #reportToken(ticket, error) {
        const was = this.#tokenGuard.state().open;
        this.#tokenGuard.report(ticket, error);
        const now = this.#tokenGuard.state();
        if (now.open && (!was || ticket.trial)) {
            this.#log.error({ shop: ticket.shop, code: error?.code, shopifyStatus: error?.shopifyStatus, shops: now.shops, openUntil: new Date(now.openUntil).toISOString() }, "auth: Shopify's token endpoint keeps failing; token calls fail at once until the breaker's trial succeeds");
        }
        else if (was && !now.open) {
            this.#log.warn({ shop: ticket.shop }, "auth: Shopify's token endpoint answered again; token-endpoint breaker closed");
        }
    }
    async #closeBreaker(why) {
        if (this.#cfg.terminalBreaker === false)
            return;
        try {
            if (!(await this.store.breaker(this.#cfg.db)).trippedAt)
                return;
            const ms = this.#cfg.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
            const closed = await this.#cfg.db.transaction(async (tx) => {
                await tx.query(`select set_config('lock_timeout', $1, true)`, [`${Math.max(1, Math.floor(ms))}ms`]);
                return this.store.closeBreaker(tx);
            });
            if (closed)
                this.#log.warn({ trippedAt: closed.trippedAt?.toISOString(), held: closed.held }, `auth: terminal-marking circuit breaker closed: ${why}`);
        }
        catch (error) {
            this.#log.warn({ code: error?.code, err: { message: error?.message } }, `auth: ${why}, but closing the terminal-marking circuit breaker failed; it stays open until the next successful token call or resetTerminalBreaker()`);
        }
    }
    async #markTerminal(tx, shop, error, source) {
        const breaker = this.#cfg.terminalBreaker;
        if (breaker !== false) {
            const shops = breaker?.shops ?? DEFAULT_TERMINAL_BREAKER.shops;
            const windowSeconds = breaker?.windowSeconds ?? DEFAULT_TERMINAL_BREAKER.windowSeconds;
            let state;
            try {
                state = await this.store.lockBreaker(tx);
            }
            catch (lockError) {
                if (!isLockTimeout(lockError))
                    throw lockError;
                const ms = this.#cfg.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
                this.#log.warn({ shop, code: error.code, shopifyStatus: error.shopifyStatus }, `auth: ${source} refused, but the circuit breaker's row stayed locked for over ${ms} ms; refusal not stored`);
                return new ShopifyAuthError("busy", shop, `Shopify refused this shop (${error.code}), but the circuit breaker stayed locked for over ${ms} ms, so it was not stored`);
            }
            const others = state.trippedAt ? null : await this.store.recentTerminal(tx, windowSeconds, shop);
            if (state.trippedAt || (others ?? 0) >= shops) {
                const held = await this.store.holdRefusal(tx);
                const why = others === null ? `the circuit breaker has been open since ${held.trippedAt.toISOString()}` : `${others} other shops were marked terminal in the last ${windowSeconds} s`;
                this.#log.error({ shop, code: error.code, shopifyStatus: error.shopifyStatus, shopifyError: error.shopifyError, trippedAt: held.trippedAt?.toISOString(), held: held.held, ...(others !== null ? { recentTerminalShops: others, windowSeconds } : {}) }, `auth: terminal-marking circuit breaker ${others === null ? "open" : "tripped"}; ${source} refusal not stored (check the client id and secret, and the IP allowlist; it closes on the next successful token call, or resetTerminalBreaker())`);
                return new ShopifyAuthError("refusal_held", shop, `Shopify refused this shop (${error.code}, HTTP ${error.shopifyStatus ?? "-"}), but ${why}, so it was not stored`, {
                    ...(error.shopifyStatus !== undefined ? { shopifyStatus: error.shopifyStatus } : {}),
                    ...(error.shopifyError ? { shopifyError: error.shopifyError } : {}),
                });
            }
        }
        await this.store.markTerminal(tx, shop, error.code, error.shopifyStatus ?? null, error.message);
        this.#log.warn({ shop, code: error.code, shopifyStatus: error.shopifyStatus, shopifyError: error.shopifyError }, `auth: ${source} refused; shop is now ${error.code}`);
        return error;
    }
    async exchangeSessionToken(session, sessionToken, opts = {}) {
        const s = session.shop;
        this.keyring();
        await this.ensureSchema();
        const skip = (row) => !opts.force && !!row && row.status === "active" && this.#usable(row.tokens);
        const row = await this.store.read(this.#cfg.db, s);
        if (row && skip(row))
            return { refreshed: false, generation: row.generation };
        const exchange = () => this.#single(`exchange:${s}${opts.force ? ":force" : ""}`, () => this.#locked(s, async (tx, locked) => {
            if (locked && skip(locked))
                return { ok: { refreshed: false, generation: locked.generation } };
            return this.#callAndStore(tx, s, "token_exchange", () => this.client.exchangeSessionToken(s, sessionToken));
        }));
        const expires = row?.tokens.accessTokenExpiresAt?.getTime();
        if (!opts.force && row && row.status === "active" && row.tokens.refreshToken && expires !== undefined && expires - this.#now() >= BACKGROUND_REFRESH_MIN_LIFE_MS) {
            if (!this.#tokenGuard.coolingFor(s))
                this.#inBackground(s, exchange);
            return { refreshed: false, generation: row.generation };
        }
        return exchange();
    }
    #inBackground(shop, call) {
        this.#log.debug({ shop }, "auth: token inside the refresh margin; exchanging in the background");
        const p = call().then(() => undefined, (error) => {
            const code = error instanceof ShopifyAuthError ? error.code : undefined;
            if (error instanceof ShopifyAuthError && !error.terminal)
                this.#tokenGuard.refreshFailed(shop);
            this.#log.warn({ shop, code, err: { message: error?.message } }, "auth: background token exchange failed; the stored token is used until it expires");
        });
        this.#background.add(p);
        void p.finally(() => this.#background.delete(p));
    }
    async settled() {
        while (this.#background.size)
            await Promise.all([...this.#background]);
    }
    async storeAcquired(shop, tokens, source) {
        const s = this.#shop(shop);
        this.keyring();
        await this.ensureSchema();
        return this.#locked(s, async (tx) => {
            const generation = await this.store.write(tx, s, tokens, source);
            return { ok: generation, afterCommit: () => this.#closeBreaker(`an ${source} for ${s} succeeded`) };
        });
    }
    async resetTerminalBreaker() {
        await this.ensureSchema();
        const closed = await this.#cfg.db.transaction((tx) => this.store.closeBreaker(tx));
        if (closed)
            this.#log.warn({ trippedAt: closed.trippedAt?.toISOString(), held: closed.held }, "auth: terminal-marking circuit breaker reset by an operator");
        return !!closed;
    }
    async terminalBreakerState() {
        await this.ensureSchema();
        return this.store.breaker(this.#cfg.db);
    }
    async clearTerminal(shop) {
        const s = this.#shop(shop);
        await this.ensureSchema();
        const cleared = await this.#lockedOk(s, async (tx) => ({ ok: await this.store.clearTerminal(tx, s) }));
        if (cleared)
            this.#log.warn({ shop: s }, "auth: terminal marking cleared by an operator");
        return cleared;
    }
    async deleteShop(shop, opts = {}) {
        const s = this.#shop(shop);
        await this.ensureSchema();
        return this.#lockedOk(s, async (tx) => ({ ok: await this.store.delete(tx, s, opts.ifToken) }), { read: false });
    }
    async probeToken(shop, opts = {}) {
        const s = this.#shop(shop);
        let token;
        try {
            token = await this.getAccessToken(s);
        }
        catch (error) {
            if (error instanceof ShopifyAuthError && (error.code === "no_token" || error.terminal))
                return "dead";
            throw error;
        }
        const version = this.#cfg.apiVersion ?? DEFAULT_ADMIN_API_VERSION;
        let status;
        let text = "";
        try {
            const res = await this.client.fetch(`https://${s}/admin/api/${version}/graphql.json`, {
                method: "POST",
                headers: { "content-type": "application/json", accept: "application/json", "x-shopify-access-token": token },
                body: JSON.stringify({ query: opts.expectShop ? "{ shop { id myshopifyDomain } }" : "{ shop { id } }" }),
            });
            status = res.status;
            text = await res.text().catch(() => "");
        }
        catch (error) {
            throw new ShopifyAuthError("shopify_unreachable", s, `Admin API probe failed: ${scrub(String(error?.message ?? error), [token])}`);
        }
        if (status >= 200 && status < 300) {
            if (opts.expectShop) {
                let domain;
                try {
                    domain = JSON.parse(text)?.data?.shop?.myshopifyDomain;
                }
                catch {
                    domain = undefined;
                }
                if (typeof domain !== "string")
                    throw new ShopifyAuthError("invalid_response", s, "the Admin API probe's answer does not say which Shop it is for");
                if (domain.trim().toLowerCase() !== s)
                    throw new ShopifyAuthError("invalid_response", s, `the Admin API answered the probe for another Shop (${scrub(domain, [token]).slice(0, 80)})`);
            }
            return "live";
        }
        if ([401, 402, 403, 404, 423].includes(status))
            return "dead";
        throw new ShopifyAuthError("shopify_unreachable", s, `Admin API probe answered HTTP ${status}`, { shopifyStatus: status });
    }
    sealTokenSet(set) {
        const shop = this.#shop(set.shop);
        const { shop: _s, ...rest } = set;
        return { shop, sealed: this.keyring().encrypt(JSON.stringify(rest), tokenAad(this.apiKey, shop, "transit")) };
    }
    async importTokenSets(sets, opts = {}) {
        await this.ensureSchema();
        const results = [];
        for await (const set of sets)
            results.push(await this.#importOne(set, opts));
        const tally = results.reduce((t, r) => ((t[r.outcome] = (t[r.outcome] ?? 0) + 1), t), {});
        this.#log.info({ shops: results.length, outcomes: tally }, "auth: token-set import finished");
        return results;
    }
    async #importOne(input, opts) {
        const shop = parseShop(input?.shop) ?? String(input?.shop ?? "").slice(0, 80);
        const result = (outcome, refreshes, error) => ({
            shop,
            outcome,
            refreshes,
            ...(error ? { code: error instanceof ShopifyAuthError ? error.code : "invalid", message: error.message } : {}),
        });
        let tokens;
        try {
            tokens = this.#parseImport(shop, input);
        }
        catch (error) {
            return result("invalid", 0, error);
        }
        const wanted = Math.max(0, Math.min(5, opts.refreshes ?? 2));
        let start;
        try {
            const w = await this.#lockedOk(shop, async (tx, row) => {
                if (row && !opts.overwrite && row.source !== "import" && row.status === "active") {
                    if (row.importStepsPending > 0)
                        return { ok: { generation: row.generation, resumed: true, migration: !row.tokens.refreshToken || row.source === "migrate" } };
                    return { ok: null };
                }
                const steps = tokens.refreshToken ? wanted : 2;
                return { ok: { generation: await this.store.write(tx, shop, tokens, "import", { importSteps: steps }), resumed: false, migration: !tokens.refreshToken } };
            });
            if (w === null)
                return result("kept", 0);
            start = w;
        }
        catch (error) {
            return this.#importFailure(shop, 0, error, result);
        }
        if (start.resumed)
            this.#log.info({ shop, generation: start.generation }, "auth: resuming a partial import");
        else
            this.#log.info({ shop, generation: start.generation, kind: start.migration ? "non_expiring" : "expiring" }, "auth: imported token set");
        let done = 0;
        let generation = start.generation;
        try {
            if (!start.resumed)
                await opts.onStep?.({ shop, kind: "imported", refreshes: 0 });
            for (let step = 0; step < 10; step++) {
                const info = await this.store.info(this.#cfg.db, shop);
                if (!info || info.importStepsPending <= 0)
                    break;
                if (info.kind === "non_expiring") {
                    generation = (await this.migrate(shop, generation)).generation;
                    await opts.onStep?.({ shop, kind: "migrated", refreshes: done });
                }
                else {
                    const r = await this.refresh(shop, { ifGeneration: generation });
                    generation = r.generation;
                    if (r.refreshed)
                        done++;
                    await opts.onStep?.({ shop, kind: "refreshed", refreshes: done });
                }
            }
            return result(start.migration ? "migrated" : "refreshed", done);
        }
        catch (error) {
            return this.#importFailure(shop, done, error, result);
        }
    }
    #importFailure(shop, done, error, result) {
        if (error instanceof ShopifyAuthError) {
            const outcome = error.code === "reauth_required" ? "reauth_required" : error.code === "shop_unavailable" ? "shop_unavailable" : "failed";
            return result(outcome, done, error);
        }
        if (error instanceof TokenKeyError)
            return result("failed", done, error);
        this.#log.error({ shop, err: { message: error?.message } }, "auth: import failed");
        return result("failed", done, new Error(`import failed: ${error?.message ?? error}`));
    }
    #parseImport(shop, input) {
        if (!input || typeof input !== "object")
            throw new Error("not an object");
        if (!parseShop(input.shop))
            throw new Error("shop is not a myshopify.com domain");
        let set;
        if ("sealed" in input && typeof input.sealed === "string") {
            try {
                set = JSON.parse(this.keyring().decrypt(input.sealed, tokenAad(this.apiKey, shop, "transit")));
            }
            catch (error) {
                throw new Error(`sealed token set does not open for ${shop}: ${error.message}`);
            }
        }
        else {
            set = input;
        }
        if (typeof set.accessToken !== "string" || !set.accessToken)
            throw new Error("accessToken is missing");
        const refreshToken = typeof set.refreshToken === "string" && set.refreshToken ? set.refreshToken : null;
        const date = (v, name) => {
            if (v === null || v === undefined || v === "")
                return null;
            const d = new Date(v);
            if (Number.isNaN(d.getTime()))
                throw new Error(`${name} is not a date`);
            return d;
        };
        const accessTokenExpiresAt = date(set.accessTokenExpiresAt, "accessTokenExpiresAt");
        const refreshTokenExpiresAt = date(set.refreshTokenExpiresAt, "refreshTokenExpiresAt");
        if (refreshToken && !accessTokenExpiresAt)
            throw new Error("an expiring set needs accessTokenExpiresAt");
        if (!refreshToken && (accessTokenExpiresAt || refreshTokenExpiresAt))
            throw new Error("expiry times without a refreshToken");
        const scope = Array.isArray(set.scope) ? set.scope.join(",") : typeof set.scope === "string" ? set.scope : "";
        return { accessToken: set.accessToken, refreshToken, scope, accessTokenExpiresAt: refreshToken ? accessTokenExpiresAt : null, refreshTokenExpiresAt: refreshToken ? refreshTokenExpiresAt : null };
    }
    async graphql(shop, query, variables, opts = {}) {
        const s = this.#shop(shop);
        const version = opts.apiVersion ?? this.#cfg.apiVersion ?? DEFAULT_ADMIN_API_VERSION;
        const send = async (token) => this.client.fetch(`https://${s}/admin/api/${version}/graphql.json`, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json", "x-shopify-access-token": token },
            body: JSON.stringify({ query, ...(variables ? { variables } : {}) }),
        });
        for (let attempt = 0;; attempt++) {
            const ticket = await this.#guard.admit(s, opts.cost);
            try {
                let token = await this.getAccessToken(s);
                const out = await this.#adminCall(s, ticket, send, () => token, (t) => (token = t), opts.sessionToken);
                if (out.retryIn === undefined)
                    return out.body;
                if (attempt > 0 || !this.#guard.mayWait(out.retryIn)) {
                    throw new ShopifyAuthError("shopify_unreachable", s, `Admin API answered HTTP 429: ${scrub(out.text, [token, this.#cfg.apiSecret])}`, { shopifyStatus: 429, retryAfterMs: out.retryIn });
                }
            }
            finally {
                this.#guard.release(ticket);
            }
        }
    }
    async #adminCall(s, ticket, send, token, setToken, sessionToken) {
        let res;
        let text;
        const request = async () => {
            try {
                res = await send(token());
                text = await res.text();
            }
            catch (error) {
                this.#guard.failed(ticket);
                throw new ShopifyAuthError("shopify_unreachable", s, `Admin API request failed: ${scrub(String(error?.message ?? error), [token()])}`);
            }
        };
        try {
            await request();
            const healed = this.#tokenRefused(res.status, text) ? await this.#recoverRefusedToken(s, token(), res.status, sessionToken) : null;
            if (healed) {
                setToken(healed);
                await request();
            }
        }
        catch (error) {
            if (error instanceof ShopifyAuthError || error instanceof TokenKeyError)
                throw error;
            throw new ShopifyAuthError("shopify_unreachable", s, `Admin API request failed: ${scrub(String(error?.message ?? error), [token()])}`);
        }
        const status = res.status;
        if (status === 429)
            return { retryIn: this.#guard.throttled(ticket, res.headers.get("retry-after")), text: text };
        if (status >= 500)
            this.#guard.failed(ticket);
        if (!res.ok) {
            if (status < 500)
                this.#guard.answered(ticket);
            const code = status >= 500 ? "shopify_unreachable" : status === 402 || status === 423 ? "shop_unavailable" : "bad_request";
            throw new ShopifyAuthError(code, s, `Admin API answered HTTP ${status}: ${scrub(text, [token(), this.#cfg.apiSecret])}`, { shopifyStatus: status });
        }
        let body;
        try {
            body = JSON.parse(text);
        }
        catch {
            this.#guard.failed(ticket);
            throw new ShopifyAuthError("shopify_unreachable", s, `Admin API answered HTTP ${status} with a body that is not JSON: ${scrub(text, [token(), this.#cfg.apiSecret], 80)}`, { shopifyStatus: status });
        }
        this.#guard.answered(ticket, body?.extensions);
        return { body };
    }
    #tokenRefused(status, text) {
        return status === 401 || (status === 403 && NON_EXPIRING_REJECTED.test(text));
    }
    async #recoverRefusedToken(shop, deadToken, status, sessionToken) {
        const row = await this.store.read(this.#cfg.db, shop);
        if (!row)
            return null;
        if (row.status === "active" && row.tokens.accessToken !== deadToken)
            return row.tokens.accessToken;
        let refusal = null;
        if (row.status !== "active") {
            refusal = this.#terminalError(row);
        }
        else if (row.tokens.refreshToken) {
            try {
                await this.#single(`refresh:${shop}`, () => this.refresh(shop, { ifGeneration: row.generation }));
                return await this.getAccessToken(shop);
            }
            catch (error) {
                if (!(error instanceof ShopifyAuthError) || !error.terminal)
                    throw error;
                refusal = error;
            }
        }
        else {
            refusal = await this.#lockedOk(shop, async (tx, locked) => {
                if (!locked || locked.status !== "active" || locked.generation !== row.generation)
                    return { ok: null };
                const error = new ShopifyAuthError("reauth_required", shop, `the Admin API refused the stored non-expiring token (HTTP ${status}); it cannot be refreshed`, { shopifyStatus: status });
                return { ok: await this.#markTerminal(tx, shop, error, "admin api") };
            });
            if (!refusal)
                return this.getAccessToken(shop);
        }
        if (!sessionToken)
            throw refusal;
        const session = this.verifySessionToken(sessionToken);
        if (session.shop !== shop)
            throw refusal;
        this.#log.info({ shop, code: refusal.code }, "auth: Admin API refused the stored token; exchanging the request's session token");
        await this.exchangeSessionToken(session, sessionToken, { force: true });
        return this.getAccessToken(shop);
    }
    async rotateKeys() {
        await this.ensureSchema();
        return this.#cfg.db.transaction((tx) => this.store.rotate(tx));
    }
    async health() {
        let keyId;
        try {
            keyId = this.keyring().activeKid;
        }
        catch (error) {
            return { ok: false, error: error.message };
        }
        try {
            await this.ensureSchema();
        }
        catch (error) {
            if (!(error instanceof AuthSchemaError))
                throw error;
            const now = Date.now();
            if (now - this.#schemaLoggedAt >= SCHEMA_LOG_EVERY_MS) {
                this.#schemaLoggedAt = now;
                this.#log.error({ missing: error.missing, err: { message: error.message } }, "auth: /health: the auth schema is out of date");
            }
            return { ok: false, error: AUTH_SCHEMA_OUT_OF_DATE };
        }
        const shops = await this.store.counts(this.#cfg.db);
        const b = this.#cfg.terminalBreaker === false ? null : await this.store.breaker(this.#cfg.db);
        const terminalBreaker = b?.trippedAt ? { open: true, trippedAt: b.trippedAt.toISOString(), lastHeldAt: b.lastHeldAt?.toISOString() ?? null, held: b.held } : null;
        return { ok: true, activeKeyId: keyId, shops, ...(terminalBreaker ? { terminalBreaker } : {}) };
    }
    #shop(shop) {
        const s = parseShop(shop);
        if (!s)
            throw new ShopifyAuthError("bad_request", String(shop).slice(0, 80), "not a myshopify.com shop domain");
        return s;
    }
    #usable(t) {
        if (!t.refreshToken)
            return !!t.accessToken && this.#cfg.migrateNonExpiring === false;
        const margin = (this.#cfg.refreshMarginSeconds ?? DEFAULT_REFRESH_MARGIN_SECONDS) * 1000;
        return !!t.accessTokenExpiresAt && t.accessTokenExpiresAt.getTime() - margin > this.#now();
    }
    #staleUsable(t) {
        if (!t.accessToken)
            return false;
        if (!t.refreshToken)
            return true;
        return !!t.accessTokenExpiresAt && t.accessTokenExpiresAt.getTime() - this.#now() >= STALE_TOKEN_MIN_LIFE_MS;
    }
    #terminalError(row) {
        const code = row.status === "shop_unavailable" ? "shop_unavailable" : "reauth_required";
        return new ShopifyAuthError(code, row.shop, `shop is ${code} (stored ${row.failureCode ?? code}); it needs the merchant to reopen the App, a new import, or clearTerminal`);
    }
    #single(key, fn) {
        const existing = this.#inflight.get(key);
        if (existing)
            return existing;
        const p = fn().finally(() => this.#inflight.delete(key));
        this.#inflight.set(key, p);
        return p;
    }
    async #locked(shop, fn, opts = {}) {
        const ms = this.#cfg.lockTimeoutMs ?? DEFAULT_LOCK_TIMEOUT_MS;
        const release = await this.#slots.take(ms);
        if (!release)
            throw new ShopifyAuthError("busy", shop, `all ${this.#slots.size} token-call slots of this process stayed taken for over ${ms} ms`);
        try {
            return await this.#lockedTx(shop, ms, fn, opts.read !== false);
        }
        finally {
            release();
        }
    }
    async #lockedTx(shop, ms, fn, read = true) {
        const out = await this.#cfg.db.transaction(async (tx) => {
            await tx.query(`select set_config('lock_timeout', $1, true)`, [`${Math.max(1, Math.floor(ms))}ms`]);
            try {
                await tx.query("select pg_advisory_xact_lock($1, hashtext($2))", [AUTH_LOCK_CLASS, shop]);
            }
            catch (error) {
                if (isLockTimeout(error)) {
                    return { error: new ShopifyAuthError("busy", shop, `another holder kept the shop's token lock for over ${ms} ms`) };
                }
                throw error;
            }
            return fn(tx, read ? await this.store.read(tx, shop) : null);
        });
        if ("error" in out)
            throw out.error;
        if (out.afterCommit)
            await out.afterCommit();
        return out.ok;
    }
    #lockedOk(shop, fn, opts = {}) {
        return this.#locked(shop, fn, opts);
    }
}
class Slots {
    size;
    #free;
    #waiting = [];
    constructor(size) {
        this.size = size;
        this.#free = size;
    }
    take(timeoutMs) {
        if (this.#free > 0) {
            this.#free--;
            return Promise.resolve(this.#releaser());
        }
        return new Promise((resolve) => {
            const grant = (release) => {
                clearTimeout(timer);
                resolve(release);
            };
            const timer = setTimeout(() => {
                const at = this.#waiting.indexOf(grant);
                if (at >= 0)
                    this.#waiting.splice(at, 1);
                resolve(null);
            }, timeoutMs);
            this.#waiting.push(grant);
        });
    }
    #releaser() {
        let done = false;
        return () => {
            if (done)
                return;
            done = true;
            const next = this.#waiting.shift();
            if (next)
                next(this.#releaser());
            else
                this.#free++;
        };
    }
}
export function tokenFingerprint(token) {
    return sha(token);
}
