import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { currentReportContext } from "../report/reporter.js";
import { q } from "../compat/sql.js";
import { AdminCaller } from "./admin.js";
import { legacyIdOf, selectsField } from "./declare.js";
import { ensureSyncSchema } from "./schema.js";
export const SYNC_STEP_ACTION = "kit:sync-step";
export const SYNC_NIGHTLY_ACTION = "kit:sync-nightly";
export const SYNC_SUBSCRIPTIONS_ACTION = "kit:sync-subscriptions";
export const SYNC_QUEUE = "sync";
export const RECONCILE_OVERLAP_MS = 60 * 60 * 1000;
const STORE_TIMEOUT_MS = 30_000;
const MAX_ATTEMPTS = 12;
const STEP_OVERRUN_MS = 240_000;
export const MAX_HEALS = 3;
export const KEEP_RUNS_PER_SHOP = 20;
const BULK_IN_PROGRESS = /in progress|already|limit/i;
const KIND_RANK = { reconcile: 0, backfill: 1, sweep: 2 };
export class LeaseLost extends Error {
    constructor(runId) {
        super(`sync: run ${runId} is no longer leased to this step`);
        this.name = "LeaseLost";
    }
}
export class SyncService {
    #deps;
    #bound = new Map();
    #shop;
    #ready;
    constructor(deps) {
        this.#deps = deps;
        const shop = deps.schema.model("shopifyShop");
        const col = (m, key) => m.columns.get(key)?.column;
        if (!shop || !col(shop, "myshopifyDomain") || !col(shop, "state"))
            throw new Error("sync: the manifest needs the shopifyShop model with myshopifyDomain and state");
        this.#shop = { table: shop.table, id: col(shop, "id") ?? "id", domain: col(shop, "myshopifyDomain"), state: col(shop, "state") };
        for (const spec of deps.sync.models.values()) {
            const meta = deps.schema.model(spec.name);
            if (!meta)
                throw new Error(`sync.models.${spec.name}: no such model in the manifest`);
            if (meta.scope.scope !== "shop")
                throw new Error(`sync.models.${spec.name}: only a model with its own Shop column can be synced (this one is ${meta.scope.scope}-scoped)`);
            if (!meta.externalId)
                throw new Error(`sync.models.${spec.name}: its ids are generated, so Shopify's ids cannot be matched to rows`);
            const shopCol = meta.columns.get(meta.scope.column)?.column;
            const versionCol = meta.columns.get(spec.version)?.column;
            if (!shopCol)
                throw new Error(`sync.models.${spec.name}: scope column ${meta.scope.column} is not in the manifest`);
            if (!versionCol)
                throw new Error(`sync.models.${spec.name}: no field ${spec.version} to read the stored version from (set sync.models.${spec.name}.version)`);
            this.#bound.set(spec.name, {
                spec,
                meta,
                table: q(meta.table),
                idCol: q(meta.columns.get("id")?.column ?? "id"),
                shopCol: q(shopCol),
                versionCol: q(versionCol),
                createdCol: q(meta.columns.get("createdAt")?.column ?? "created_at"),
            });
        }
    }
    get models() {
        return [...this.#bound.keys()];
    }
    ready() {
        return (this.#ready ??= (async () => {
            await ensureSyncSchema(this.#deps.db);
            await this.#deps.inbox.ready();
            const { options, conn } = this.#stepJob("0", 0, 0);
            await this.#deps.jobs.prepare({ kind: "global", action: SYNC_STEP_ACTION }, options, conn);
        })().catch((error) => {
            this.#ready = undefined;
            throw error;
        }));
    }
    queueReconciliation(shop, opts = {}) {
        return this.queue(shop, "reconcile", { reason: opts.reason ?? "manual", ...(opts.since !== undefined ? { since: opts.since } : {}) });
    }
    async queue(shop, kind, opts = {}) {
        await this.ready();
        const domain = normaliseShop(shop);
        const models = opts.models ? this.models.filter((m) => opts.models.includes(m)) : this.models;
        if (!models.length)
            return { runId: null, queued: false };
        const now = new Date(this.#deps.jobs.now());
        const since = kind === "reconcile" && opts.since ? opts.since : null;
        return this.#deps.db.transaction(async (tx) => {
            const inserted = await tx.query(`insert into kit.sync_runs (shop_domain, kind, models, since, reason, status, created_at, updated_at)
         values ($1, $2, $3, $4, $5, 'queued', $6, $6)
         on conflict (shop_domain) where status in ('queued', 'running') do nothing
         returning id::text as id`, [domain, kind, models, since, opts.reason ?? "manual", now]);
            const id = inserted.rows[0]?.id;
            if (id) {
                await this.#enqueueStep(tx, id, 0, Math.max(0, Math.floor(opts.delayMs ?? 0)));
                return { runId: id, queued: true };
            }
            const active = await tx.query(`select id::text as id, kind, status, then_kind from kit.sync_runs where shop_domain = $1 and status in ('queued', 'running') for update`, [domain]);
            const run = active.rows[0];
            if (!run)
                throw new Error(`sync: the Shop's active run ended while queueing; try again`);
            const covered = run.status === "queued" && KIND_RANK[run.kind] >= KIND_RANK[kind];
            if (!covered && (!run.then_kind || KIND_RANK[run.then_kind] < KIND_RANK[kind])) {
                await tx.query(`update kit.sync_runs set then_kind = $2 where id = $1`, [run.id, kind]);
            }
            return { runId: run.id, queued: false };
        });
    }
    async cancel(shop, opts = {}) {
        await this.ready();
        const now = new Date(this.#deps.jobs.now());
        const domain = normaliseShop(shop);
        if (opts.runId !== undefined && !isBigintId(opts.runId))
            return null;
        const { rows } = await this.#deps.db.query(`with old as (
         select id, lease_until, bulk_id, phase from kit.sync_runs
          where shop_domain = $1 and status in ('queued', 'running') and ($3::bigint is null or id = $3::bigint) for update
       )
       update kit.sync_runs r set status = 'canceled', finished_at = $2, updated_at = $2, lease_until = null, lease_token = null, then_kind = null
         from old where r.id = old.id
       returning r.id::text as id, coalesce(old.lease_until > $2, false) as leased, old.bulk_id, old.phase`, [domain, now, opts.runId ?? null]);
        const run = rows[0];
        if (!run)
            return null;
        if (!run.leased)
            await this.#deps.db.query(`delete from kit.sync_seen where run_id = $1`, [run.id]);
        if (run.bulk_id && run.phase === "bulk-poll") {
            try {
                const r = await this.#admin(domain).call(BULK_CANCEL, { id: run.bulk_id }, 10);
                if (!r.ok)
                    this.#deps.logger.warn({ shop: domain, bulk: run.bulk_id, code: r.code, message: r.message }, "sync: could not cancel the canceled run's bulk operation");
            }
            catch (error) {
                this.#deps.logger.warn({ shop: domain, bulk: run.bulk_id, err: { message: error.message } }, "sync: could not cancel the canceled run's bulk operation");
            }
        }
        return run.id;
    }
    async run(runId) {
        if (!isBigintId(runId))
            return null;
        const { rows } = await this.#deps.db.query(`select *, id::text as id from kit.sync_runs where id = $1`, [runId]);
        return rows[0] ? present(rows[0]) : null;
    }
    async runs(shop) {
        const { rows } = await this.#deps.db.query(`select r.*, r.id::text as id from kit.sync_runs r where r.shop_domain = $1 order by r.id`, [normaliseShop(shop)]);
        return rows.map(present);
    }
    async #unreachable(shops) {
        const out = new Map();
        if (shops.length === 0)
            return out;
        const db = this.#deps.db;
        const { rows: exists } = await db.query(`select to_regclass('kit.shopify_tokens')::text as t`);
        if (!exists[0]?.t)
            return out;
        const { rows } = await db.query(`select shop, status from kit.shopify_tokens where shop = any($1::text[])`, [shops]);
        const status = new Map(rows.map((r) => [r.shop, r.status]));
        for (const shop of shops) {
            const s = status.get(shop);
            if (s === undefined)
                out.set(shop, "no_token");
            else if (s !== "active")
                out.set(shop, s);
        }
        return out;
    }
    async installedShops() {
        const s = this.#shop;
        const { rows } = await this.#deps.db.query(`select ${q(s.domain)} as domain from ${q(s.table)} where ${q(s.state)} = 'created.installed' and ${q(s.domain)} is not null order by ${q(s.id)}`);
        return rows.map((r) => r.domain);
    }
    async domainOf(shopId) {
        if (!isBigintId(shopId))
            return null;
        const s = this.#shop;
        const { rows } = await this.#deps.db.query(`select ${q(s.domain)} as domain from ${q(s.table)} where ${q(s.id)} = $1`, [shopId]);
        return rows[0]?.domain ?? null;
    }
    async nightly(kind, logger) {
        await this.ready();
        const now = this.#deps.jobs.now();
        const db = this.#deps.db;
        const idle = `status in ('queued', 'running') and updated_at < $1 and (lease_until is null or lease_until < $2)`;
        const at = [new Date(now - 60 * 60 * 1000), new Date(now)];
        const { rows: gaveUp } = await db.query(`update kit.sync_runs set status = 'failed', finished_at = $2, updated_at = $2, lease_until = null, lease_token = null,
              error = 'stalled: no step finished after ' || heals || ' nightly retries' || coalesce('; last error: ' || error, '')
        where ${idle} and heals >= $3
        returning id::text as id, shop_domain, heals, error`, [...at, MAX_HEALS]);
        for (const r of gaveUp)
            logger.error({ shop: r.shop_domain, run: r.id, heals: r.heals, error: r.error }, "sync: a run kept stalling; marked failed (alert)");
        const { rows: stale } = await db.query(`update kit.sync_runs set heals = heals + 1 where ${idle} and heals < $3 returning id::text as id, steps`, [...at, MAX_HEALS]);
        for (const r of stale)
            await this.#enqueueStep(db, r.id, r.steps, 0, `heal-${now}`);
        await db.query(`delete from kit.sync_seen s where not exists (select 1 from kit.sync_runs r where r.id = s.run_id and r.status in ('queued', 'running'))`);
        const trimmed = await db.query(`delete from kit.sync_runs where id in (
         select id from (select id, row_number() over (partition by shop_domain order by id desc) as n from kit.sync_runs where status not in ('queued', 'running')) x
          where x.n > $1)`, [KEEP_RUNS_PER_SHOP]);
        let queued = 0;
        let failed = 0;
        const installed = await this.installedShops();
        const unreachableBy = await this.#unreachable(installed);
        const reachable = installed.filter((shop) => !unreachableBy.has(shop));
        const byReason = {};
        for (const reason of unreachableBy.values())
            byReason[reason] = (byReason[reason] ?? 0) + 1;
        logger.info({ kind, installed: installed.length, unreachable: unreachableBy.size, by: byReason }, "sync: shops unreachable");
        const { rows: synced } = await db.query(`select shop_domain, array_agg(model) as models from kit.sync_models group by shop_domain`);
        const done = new Map(synced.map((r) => [r.shop_domain, r.models]));
        const spread = this.#deps.sync.spreadMs;
        for (const [i, shop] of reachable.entries()) {
            const delayMs = reachable.length > 1 ? Math.floor((i * spread) / reachable.length) : 0;
            const k = done.get(shop)?.some((m) => this.#bound.has(m)) ? kind : "backfill";
            try {
                const r = await this.queue(shop, k, { reason: k === "backfill" ? "first sync" : kind === "sweep" ? "weekly" : "nightly", delayMs });
                if (r.queued)
                    queued++;
            }
            catch (error) {
                failed++;
                logger.error({ shop, kind: k, err: { message: error.message } }, "sync: could not queue this Shop's run");
            }
        }
        const result = {
            shops: installed.length,
            queued,
            healed: stale.length,
            abandoned: gaveUp.length,
            failed,
            trimmed: trimmed.rowCount ?? 0,
            unreachable: unreachableBy.size,
            unreachableBy: byReason,
        };
        logger.info({ kind, ...result }, "sync: nightly pass queued");
        return result;
    }
    async step(runId, logger) {
        await this.ready();
        const budget = this.#deps.sync.stepBudgetMs;
        const startedAt = this.#deps.jobs.now();
        const leased = await this.#deps.db.query(`update kit.sync_runs
          set lease_until = $2, lease_token = $4, status = 'running', started_at = coalesce(started_at, $3), steps = steps + 1, updated_at = $3
        where id = $1 and status in ('queued', 'running') and (lease_until is null or lease_until < $3)
        returning *, id::text as id`, [runId, new Date(startedAt + budget + 60_000), new Date(startedAt), randomUUID()]);
        const run = leased.rows[0];
        if (!run)
            return;
        const reportContext = currentReportContext();
        if (reportContext)
            reportContext.shop = { domain: run.shop_domain };
        try {
            let outcome;
            try {
                outcome = await this.#work(run, startedAt + budget, logger);
            }
            catch (error) {
                if (error instanceof LeaseLost)
                    throw error;
                await this.#save(run, { lease_until: null, error: String(error?.message ?? error).slice(0, 1000) }).catch(() => { });
                throw error;
            }
            if ("finish" in outcome)
                await this.#finish(run, outcome.finish, outcome.error ?? null, logger);
            else {
                await this.#deps.db.transaction(async (tx) => {
                    await this.#save(run, { lease_until: null, ...(run.heals ? { heals: 0 } : {}) }, tx);
                    await this.#enqueueStep(tx, run.id, run.steps, outcome.next);
                });
            }
        }
        catch (error) {
            if (!(error instanceof LeaseLost))
                throw error;
            logger.warn({ shop: run.shop_domain, run: run.id }, "sync: the run was canceled or taken over mid-step; this step stopped without writing");
            await this.#deps.db.query(`delete from kit.sync_seen where run_id = $1 and not exists (select 1 from kit.sync_runs r where r.id = $1 and r.status in ('queued', 'running'))`, [run.id]);
        }
    }
    async #work(run, deadline, logger) {
        const shop = await this.#installed(run.shop_domain);
        if (!shop)
            return { finish: "stopped", error: "the Shop is not installed" };
        const admin = this.#admin(run.shop_domain);
        const { rows: done } = await this.#deps.db.query(`select model, completed_at from kit.sync_models where shop_domain = $1`, [run.shop_domain]);
        const state = { done: new Map(done.map((r) => [r.model, r.completed_at])) };
        for (;;) {
            const name = run.models[run.model_index];
            if (name === undefined) {
                const failed = Object.entries(run.stats).filter(([, s]) => s.error);
                return failed.length ? { finish: "failed", error: failed.map(([m, s]) => `${m}: ${s.error}`).join("; ") } : { finish: "done" };
            }
            const model = this.#bound.get(name);
            if (!model) {
                await this.#nextModel(run, name, { error: "no longer declared" });
                continue;
            }
            if (this.#deps.jobs.now() >= deadline)
                return { next: 0 };
            const r = await this.#phase(run, model, shop.id, admin, deadline, logger, state);
            if (r === "continue") {
                if (run.attempts)
                    await this.#save(run, { attempts: 0 });
                continue;
            }
            if ("call" in r) {
                const failure = r.call;
                if (failure.stop)
                    return { finish: "stopped", error: `${failure.code}: ${failure.message}` };
                if (failure.later) {
                    if (run.attempts + 1 >= MAX_ATTEMPTS)
                        return { finish: "failed", error: `${failure.code}: ${failure.message}` };
                    await this.#save(run, { attempts: run.attempts + 1 });
                    return { next: Math.min(600_000, this.#deps.sync.pollIntervalMs * 2 ** run.attempts) };
                }
                logger.warn({ shop: run.shop_domain, model: name, code: failure.code, message: failure.message }, "sync: model failed; moving on");
                await this.#nextModel(run, name, { error: `${failure.code}: ${failure.message}` });
                continue;
            }
            return r;
        }
    }
    async #phase(run, m, shopId, admin, deadline, logger, state) {
        const sync = this.#deps.sync;
        const name = m.spec.name;
        switch (run.phase) {
            case "list": {
                if (run.pages >= sync.bulkAbovePages) {
                    await this.#save(run, { phase: "bulk-start", cursor: null });
                    return "continue";
                }
                const full = this.#full(run, m, state);
                const r = await admin.call(listQuery(m.spec, full, await this.#boundsSeen(run, m, state)), { first: sync.pageSize, after: run.cursor, query: this.#search(run, m.spec, state) }, sync.pageSize + 2);
                if (!r.ok)
                    return { call: r };
                const conn = r.data?.[m.spec.connection];
                if (!conn || !Array.isArray(conn.nodes))
                    return { call: { ok: false, code: "invalid_response", message: `${m.spec.connection} answered without nodes`, stop: false, later: false } };
                const consumed = await this.#consume(run, m, shopId, conn.nodes, full, admin, state);
                if (consumed !== true)
                    return { call: consumed };
                const more = conn.pageInfo?.hasNextPage === true && !!conn.pageInfo.endCursor;
                this.#bump(run, name, { pages: 1, listed: conn.nodes.length });
                this.#describe(run, m, state);
                await this.#save(run, { pages: run.pages + 1, cursor: more ? conn.pageInfo.endCursor : null, stats: run.stats });
                if (!more)
                    await this.#afterFetch(run, m, state);
                return "continue";
            }
            case "bulk-start": {
                const query = bulkQuery(m.spec, this.#search(run, m.spec, state), await this.#boundsSeen(run, m, state));
                const cur = await admin.call(BULK_CURRENT, {}, 1);
                if (!cur.ok)
                    return { call: cur };
                const op = cur.data?.currentBulkOperation;
                if (op && (op.status === "CREATED" || op.status === "RUNNING") && op.query === query) {
                    const startedHere = run.started_at && op.createdAt && Date.parse(op.createdAt) >= run.started_at.getTime();
                    if (startedHere) {
                        logger.info({ shop: run.shop_domain, model: name, bulk: op.id }, "sync: adopted the bulk operation this run started");
                        this.#bump(run, name, { bulk: op.id });
                        await this.#save(run, { phase: "bulk-poll", bulk_id: op.id, stats: run.stats });
                        return { next: sync.pollIntervalMs };
                    }
                    await admin.call(BULK_CANCEL, { id: op.id }, 10);
                    return { call: { ok: false, code: "bulk_busy", message: `canceled bulk operation ${op.id}, left by an earlier run`, stop: false, later: true } };
                }
                const r = await admin.call(BULK_RUN, { query }, 10);
                if (!r.ok)
                    return { call: r };
                const payload = r.data?.bulkOperationRunQuery;
                const errors = payload?.userErrors ?? [];
                if (errors.length || !payload?.bulkOperation) {
                    const busy = errors.some((e) => e.code === "OPERATION_IN_PROGRESS" || e.code === "LIMIT_REACHED" || BULK_IN_PROGRESS.test(e.message));
                    const message = errors.map((e) => e.message).join("; ") || "no bulk operation returned";
                    return { call: { ok: false, code: busy ? "bulk_busy" : "bulk_refused", message, stop: false, later: busy } };
                }
                logger.info({ shop: run.shop_domain, model: name, bulk: payload.bulkOperation.id }, "sync: bulk operation started");
                this.#bump(run, name, { bulk: payload.bulkOperation.id });
                await this.#save(run, { phase: "bulk-poll", bulk_id: payload.bulkOperation.id, stats: run.stats });
                return { next: sync.pollIntervalMs };
            }
            case "bulk-poll": {
                const r = await admin.call(BULK_POLL, { id: run.bulk_id }, 1);
                if (!r.ok)
                    return { call: r };
                const op = r.data?.node;
                if (!op)
                    return { call: { ok: false, code: "bulk_missing", message: `bulk operation ${run.bulk_id} not found`, stop: false, later: false } };
                if (op.status === "CREATED" || op.status === "RUNNING")
                    return { next: sync.pollIntervalMs };
                if (op.status !== "COMPLETED") {
                    await this.#save(run, { phase: "bulk-start", bulk_id: null });
                    return { call: { ok: false, code: `bulk_${op.status.toLowerCase()}`, message: `bulk operation ${op.status}${op.errorCode ? ` (${op.errorCode})` : ""}`, stop: false, later: false } };
                }
                if (!op.url) {
                    if (!isZeroCount(op.objectCount)) {
                        await this.#save(run, { phase: "bulk-start", bulk_id: null });
                        return { call: { ok: false, code: "bulk_no_url", message: `bulk operation ${op.id} COMPLETED with objectCount ${JSON.stringify(op.objectCount ?? null)} but no url`, stop: false, later: false } };
                    }
                    await this.#afterFetch(run, m, state);
                    return "continue";
                }
                await this.#save(run, { phase: "bulk-read", bulk_url: op.url, cursor: "0" });
                return "continue";
            }
            case "bulk-read": {
                const done = await this.#readJsonl(run, m, shopId, admin, deadline, state);
                if (done !== true)
                    return done === false ? { next: 0 } : { call: done };
                await this.#afterFetch(run, m, state);
                return "continue";
            }
            case "diff": {
                if (run.cursor === null) {
                    const guard = await this.#countGuard(run, m, admin, logger);
                    if (guard !== true)
                        return guard;
                    await this.#save(run, { cursor: "c0", stats: run.stats });
                }
                const pass = /^([cd])(\d{1,20})$/.exec(run.cursor ?? "");
                if (!pass || pass[1] === "c")
                    return this.#confirm(run, m, shopId, pass?.[2] ?? "0", admin, logger);
                const deleted = await this.#diff(run, m, shopId, pass[2]);
                if (deleted === null)
                    await this.#nextModel(run, name);
                return "continue";
            }
        }
    }
    #full(run, m, state) {
        return run.kind === "backfill" || !state.done.has(m.spec.name);
    }
    #since(run, m, state) {
        if (run.kind !== "reconcile" || this.#full(run, m, state))
            return null;
        if (run.since)
            return run.since;
        const done = state.done.get(m.spec.name);
        return done ? new Date(done.getTime() - RECONCILE_OVERLAP_MS) : null;
    }
    #search(run, spec, state) {
        const parts = [];
        if (spec.query)
            parts.push(`(${spec.query})`);
        const since = this.#since(run, this.#bound.get(spec.name), state);
        if (since && spec.updatedAtFilter)
            parts.push(`updated_at:>'${since.toISOString()}'`);
        return parts.length ? parts.join(" AND ") : null;
    }
    async #sweeps(run, m, state) {
        if (run.kind !== "sweep")
            return "not a sweep";
        const rule = m.spec.sweep;
        if (rule === true)
            return true;
        if (rule === false)
            return m.spec.query ? "query" : !m.spec.count ? "no count" : m.spec.count.lowerBound ? "lower-bound count" : "sweep: false";
        state.scopes ??= (async () => {
            const raw = this.#deps.scopes ? await this.#deps.scopes(run.shop_domain).catch(() => null) : null;
            return new Set(String(raw ?? "").split(",").map((x) => x.trim()).filter(Boolean));
        })();
        return (await state.scopes).has(rule) ? true : rule;
    }
    async #boundsSeen(run, m, state) {
        return m.spec.count?.createdAt === true && (await this.#sweeps(run, m, state)) === true;
    }
    #describe(run, m, state) {
        const s = (run.stats[m.spec.name] ??= {});
        s.mode = this.#full(run, m, state) ? "backfill" : run.kind;
        const since = this.#since(run, m, state);
        if (since)
            s.since = since.toISOString();
    }
    async #consume(run, m, shopId, nodes, haveFields, admin, state) {
        if (!nodes.length)
            return true;
        const bounded = await this.#boundsSeen(run, m, state);
        if ((await this.#sweeps(run, m, state)) === true) {
            if (!m.spec.nodeType) {
                const s = (run.stats[m.spec.name] ??= {});
                s.nodeType ??= gidTypeOf(nodes[0].id) ?? undefined;
            }
            const seen = nodes.map((n) => [legacyIdOf(n.id), bounded ? createdAtOf(n) : null]).filter((x) => x[0] !== null);
            const { rows } = await this.#deps.db.query(`with held as (select 1 from kit.sync_runs r where r.id = $1 and r.status = 'running' and r.lease_token = $4),
              ins as (insert into kit.sync_seen (run_id, model, id, created_at) select $1, $2, x.id, x.created_at from held, unnest($3::text[], $5::timestamptz[]) as x(id, created_at) on conflict do nothing returning 1)
         select exists (select 1 from held) as held`, [run.id, m.spec.name, seen.map(([id]) => id), run.lease_token, seen.map(([, c]) => c)]);
            if (!rows[0]?.held)
                throw new LeaseLost(run.id);
        }
        let store = bounded && !selectsField(m.spec.fields, "createdAt") ? nodes.map(withoutCreatedAt) : nodes;
        if (!this.#full(run, m, state)) {
            store = await this.#stale(m, shopId, store);
            if (store.length && !haveFields) {
                const fetched = await this.#refetch(m, store, admin);
                if (!Array.isArray(fetched))
                    return fetched;
                store = fetched;
            }
        }
        for (const node of store)
            await this.#store(run, m, node);
        this.#bump(run, m.spec.name, { stored: store.length });
        return true;
    }
    async #stale(m, shopId, nodes) {
        const ids = nodes.map((n) => legacyIdOf(n.id)).filter((x) => x !== null);
        const { rows } = await this.#deps.db.query(`select ${m.idCol}::text as id, ${m.versionCol} as v from ${m.table} where ${m.shopCol} = $1 and ${m.idCol} = any($2::bigint[])`, [shopId, ids]);
        const stored = new Map(rows.map((r) => [r.id, r.v]));
        return nodes.filter((n) => {
            const id = legacyIdOf(n.id);
            if (id === null)
                return false;
            if (!stored.has(id))
                return true;
            const v = stored.get(id);
            const incoming = Date.parse(String(n.updatedAt));
            return !v || Number.isNaN(incoming) || new Date(v).getTime() < incoming;
        });
    }
    async #refetch(m, nodes, admin) {
        const type = gidTypeOf(nodes[0].id);
        if (!type)
            return { ok: false, code: "invalid_response", message: `cannot read the type of ${String(nodes[0].id)}`, stop: false, later: false };
        const out = [];
        for (let i = 0; i < nodes.length; i += 250) {
            const ids = nodes.slice(i, i + 250).map((n) => n.id);
            const r = await admin.call(`query KitSyncNodes($ids: [ID!]!) { nodes(ids: $ids) { ... on ${type} { ${m.spec.fields} } } }`, { ids }, ids.length + 1);
            if (!r.ok)
                return r;
            for (const n of r.data?.nodes ?? [])
                if (n && typeof n.id === "string")
                    out.push(n);
        }
        return out;
    }
    async #store(run, m, node) {
        const payload = JSON.stringify(m.spec.toPayload(node));
        const updatedAt = typeof node.updatedAt === "string" ? node.updatedAt : null;
        await this.#deps.inbox.store({
            webhookId: `sync:${run.id}:${m.spec.name}:${legacyIdOf(node.id) ?? node.id}:${updatedAt ?? ""}`,
            eventId: null,
            topic: m.spec.topic,
            shopDomain: run.shop_domain,
            apiVersion: this.#deps.sync.apiVersion,
            triggeredAt: updatedAt ? new Date(updatedAt) : null,
            door: "reconcile",
            payload,
        }, STORE_TIMEOUT_MS);
    }
    async #readJsonl(run, m, shopId, admin, deadline, state) {
        const fetchFn = this.#deps.fetch ?? fetch;
        let res;
        try {
            res = await fetchFn(run.bulk_url);
        }
        catch (error) {
            return { ok: false, code: "bulk_download", message: error.message, stop: false, later: true };
        }
        if (!res.ok || !res.body) {
            if (res.status === 403 || res.status === 404)
                await this.#save(run, { phase: "bulk-start", bulk_id: null, bulk_url: null, cursor: null });
            return { ok: false, code: "bulk_download", message: `the bulk result answered HTTP ${res.status}`, stop: false, later: true };
        }
        const skip = Number(run.cursor ?? "0");
        const input = Readable.fromWeb(res.body);
        const lines = createInterface({ input, crlfDelay: Infinity });
        let line = 0;
        let batch = [];
        const flush = async () => {
            const r = await this.#consume(run, m, shopId, batch, true, admin, state);
            if (r !== true)
                return r;
            this.#bump(run, m.spec.name, { listed: batch.length });
            await this.#save(run, { cursor: String(line), stats: run.stats });
            batch = [];
            return true;
        };
        try {
            for await (const text of lines) {
                line++;
                if (line <= skip || !text.trim())
                    continue;
                const node = JSON.parse(text);
                if (node.__parentId === undefined)
                    batch.push(node);
                if (batch.length >= this.#deps.sync.pageSize) {
                    const r = await flush();
                    if (r !== true)
                        return r;
                    if (this.#deps.jobs.now() >= deadline)
                        return false;
                }
            }
            const r = await flush();
            if (r !== true)
                return r;
            return true;
        }
        finally {
            lines.close();
            input.destroy();
        }
    }
    #unseen(m, gone) {
        return `select t.${m.idCol} as id from ${m.table} t
        where t.${m.shopCol} = $1 and t.${m.createdCol} < $2 and t.${m.idCol} > $3::bigint
          and not exists (select 1 from kit.sync_seen s where s.run_id = $4 and s.model = $5 and s.id = t.${m.idCol}::text)${gone ? `\n          and exists (select 1 from kit.sync_seen g where g.run_id = $4 and g.model = $7 and g.id = t.${m.idCol}::text)` : ""}
          and exists (select 1 from kit.sync_runs r where r.id = $4 and r.status = 'running' and r.lease_token = $6)
        order by t.${m.idCol} limit 250`;
    }
    async #confirm(run, m, shopId, after, admin, logger) {
        const name = m.spec.name;
        const { rows } = await this.#deps.db.query(`select id::text as id from (${this.#unseen(m, false)}) batch`, [
            shopId,
            run.started_at,
            after,
            run.id,
            name,
            run.lease_token,
        ]);
        const s = (run.stats[name] ??= {});
        if (!rows.length) {
            if (s.kept)
                logger.warn({ run: run.id, model: name, kept: s.kept, seen: s.seen, counted: s.counted }, "sync: the sweep's listing left out records Shopify still has by id; kept them");
            await this.#save(run, { cursor: "d0", stats: run.stats });
            return "continue";
        }
        const refuse = async (why, code) => {
            logger.error({ run: run.id, model: name, candidates: rows.length, code }, "sync: the sweep could not confirm by id that unlisted records are gone; deleted nothing (alert)");
            await this.#nextModel(run, name, { error: `confirm_by_id: ${why}; nothing deleted` });
            return "continue";
        };
        const type = m.spec.nodeType ?? s.nodeType ?? null;
        if (!type)
            return refuse(`the node type of ${m.spec.connection} is not known (the listing returned no ids)`, "no_type");
        const ids = rows.map((r) => `gid://shopify/${type}/${r.id}`);
        const r = await admin.call(SYNC_CONFIRM_QUERY, { ids }, ids.length + 1);
        if (!r.ok)
            return r.stop || r.later ? { call: r } : refuse(`${r.code}: ${r.message}`, r.code);
        const answer = r.data?.nodes;
        const aligned = Array.isArray(answer) &&
            answer.length === ids.length &&
            answer.every((n, i) => n === null || (typeof n === "object" && n.id === ids[i]));
        if (!aligned)
            return refuse(`the nodes(ids:) answer does not match the ${ids.length} ids asked`, "partial");
        const gone = rows.filter((_, i) => answer[i] === null).map((x) => x.id);
        if (gone.length) {
            const { rows: held } = await this.#deps.db.query(`with held as (select 1 from kit.sync_runs r where r.id = $1 and r.status = 'running' and r.lease_token = $4),
              ins as (insert into kit.sync_seen (run_id, model, id) select $1, $2, x.id from held, unnest($3::text[]) as x(id) on conflict do nothing returning 1)
         select exists (select 1 from held) as held`, [run.id, goneKey(name), gone, run.lease_token]);
            if (!held[0]?.held)
                throw new LeaseLost(run.id);
        }
        this.#bump(run, name, { kept: rows.length - gone.length });
        const last = rows.reduce((a, x) => (BigInt(x.id) > BigInt(a) ? x.id : a), rows[0].id);
        await this.#save(run, { cursor: `c${last}`, stats: run.stats });
        return "continue";
    }
    async #diff(run, m, shopId, after) {
        const unseen = this.#unseen(m, true);
        const args = [shopId, run.started_at, after, run.id, m.spec.name, run.lease_token, goneKey(m.spec.name)];
        const viaHandler = m.spec.deleteTopic && this.#deps.handlerFor(m.spec.deleteTopic) ? m.spec.deleteTopic : null;
        if (!viaHandler) {
            const { rows } = await this.#deps.db.query(`with batch as (${unseen}) delete from ${m.table} d using batch where d.${m.idCol} = batch.id and d.${m.shopCol} = $1 returning d.${m.idCol}::text as id`, args);
            if (!rows.length)
                return null;
            const last = rows.reduce((a, r) => (BigInt(r.id) > BigInt(a) ? r.id : a), rows[0].id);
            this.#bump(run, m.spec.name, { deleted: rows.length });
            await this.#save(run, { cursor: `d${last}`, stats: run.stats });
            return rows.length;
        }
        const { rows } = await this.#deps.db.query(`select id::text as id from (${unseen}) batch`, args);
        if (!rows.length)
            return null;
        for (const { id } of rows) {
            const n = Number(id);
            await this.#deps.inbox.store({
                webhookId: `sync:${run.id}:${m.spec.name}:${id}:deleted`,
                eventId: null,
                topic: viaHandler,
                shopDomain: run.shop_domain,
                apiVersion: this.#deps.sync.apiVersion,
                triggeredAt: new Date(this.#deps.jobs.now()),
                door: "reconcile",
                payload: JSON.stringify({ id: Number.isSafeInteger(n) ? n : id }),
            }, STORE_TIMEOUT_MS, { fence: (tx) => this.#fence(run, tx) });
        }
        this.#bump(run, m.spec.name, { deleted: rows.length });
        const last = rows.reduce((a, r) => (BigInt(r.id) > BigInt(a) ? r.id : a), rows[0].id);
        await this.#save(run, { cursor: `d${last}`, stats: run.stats });
        return rows.length;
    }
    async #countGuard(run, m, admin, logger) {
        const count = m.spec.count;
        const query = countQuery(m.spec);
        if (!count || !query)
            return true;
        const bound = new Date(Math.floor((run.started_at ?? new Date(this.#deps.jobs.now())).getTime() / 1000) * 1000);
        const variables = count.createdAt ? { query: `created_at:<'${bound.toISOString()}'` } : {};
        const r = await admin.call(query, variables, 1);
        if (!r.ok)
            return { call: r };
        const answer = r.data?.[count.field];
        const counted = typeof answer?.count === "number" && Number.isSafeInteger(answer.count) && answer.count >= 0 ? answer.count : null;
        const precision = typeof answer?.precision === "string" ? answer.precision : null;
        const { rows } = await this.#deps.db.query(`select count(*)::int as n from kit.sync_seen where run_id = $1 and model = $2 and ($3::timestamptz is null or created_at < $3)`, [run.id, m.spec.name, count.createdAt ? bound : null]);
        const seen = rows[0]?.n ?? 0;
        const s = (run.stats[m.spec.name] ??= {});
        s.seen = seen;
        if (counted !== null)
            s.counted = counted;
        if (counted === null || precision !== "EXACT" || seen < counted) {
            logger.error({ run: run.id, model: m.spec.name, seen, counted, precision }, "sync: the sweep listed fewer records than Shopify counts; deleted nothing (alert)");
            await this.#nextModel(run, m.spec.name, { error: `count_guard: listed ${seen} of ${counted ?? "?"} (${count.field}${precision && precision !== "EXACT" ? `, ${precision}` : ""}); nothing deleted` });
            return "continue";
        }
        return true;
    }
    async #afterFetch(run, m, state) {
        if (run.kind === "sweep") {
            const sweeps = await this.#sweeps(run, m, state);
            if (sweeps === true)
                return this.#save(run, { phase: "diff", cursor: null, pages: 0, bulk_id: null, bulk_url: null });
            (run.stats[m.spec.name] ??= {}).sweepSkipped = sweeps;
        }
        await this.#nextModel(run, m.spec.name);
    }
    async #nextModel(run, name, extra = {}) {
        if (extra.error)
            this.#bump(run, name, {}, extra.error);
        else if (run.started_at) {
            await this.#deps.db.query(`insert into kit.sync_models (shop_domain, model, completed_at)
         select $1, $2, $3 where exists (select 1 from kit.sync_runs r where r.id = $4 and r.status = 'running' and r.lease_token = $5)
         on conflict (shop_domain, model) do update set completed_at = greatest(kit.sync_models.completed_at, excluded.completed_at)`, [run.shop_domain, name, run.started_at, run.id, run.lease_token]);
        }
        await this.#save(run, { model_index: run.model_index + 1, phase: "list", cursor: null, pages: 0, bulk_id: null, bulk_url: null, attempts: 0, stats: run.stats });
    }
    async #fence(run, tx) {
        const { rows } = await tx.query(`select 1 from kit.sync_runs where id = $1 and status = 'running' and lease_token = $2 for share`, [run.id, run.lease_token]);
        if (!rows.length)
            throw new LeaseLost(run.id);
    }
    #admin(domain) {
        return new AdminCaller(this.#deps.auth(), domain, {
            apiVersion: this.#deps.sync.apiVersion ?? undefined,
            ...(this.#deps.sleep ? { sleep: this.#deps.sleep } : {}),
            now: () => this.#deps.jobs.now(),
        });
    }
    #bump(run, name, add, error) {
        const s = (run.stats[name] ??= {});
        for (const k of ["pages", "listed", "stored", "deleted", "kept"])
            if (add[k])
                s[k] = (s[k] ?? 0) + add[k];
        if (add.bulk)
            s.bulk = add.bulk;
        if (error)
            s.error = error;
    }
    async #save(run, patch, tx = this.#deps.db) {
        Object.assign(run, patch);
        const keys = Object.keys(patch);
        const sets = keys.map((k, i) => `${q(k)} = $${i + 3}${k === "stats" ? "::jsonb" : ""}`);
        const values = keys.map((k) => (k === "stats" ? JSON.stringify(patch[k]) : patch[k]));
        const r = await tx.query(`update kit.sync_runs set ${[...sets, `updated_at = $${keys.length + 3}`].join(", ")} where id = $1 and status = 'running' and lease_token = $2`, [run.id, run.lease_token, ...values, new Date(this.#deps.jobs.now())]);
        if (!r.rowCount)
            throw new LeaseLost(run.id);
    }
    async #finish(run, status, error, logger) {
        const now = new Date(this.#deps.jobs.now());
        const followUp = await this.#deps.db.transaction(async (tx) => {
            const { rows } = await tx.query(`update kit.sync_runs set status = $2, error = $3, finished_at = $4, updated_at = $4, lease_until = null, lease_token = null, stats = $5::jsonb
          where id = $1 and status = 'running' and lease_token = $6 returning then_kind`, [run.id, status, error, now, JSON.stringify(run.stats), run.lease_token]);
            if (!rows[0])
                throw new LeaseLost(run.id);
            await tx.query(`delete from kit.sync_seen where run_id = $1`, [run.id]);
            return rows[0].then_kind;
        });
        const log = status === "done" ? logger.info.bind(logger) : logger.warn.bind(logger);
        log({ shop: run.shop_domain, run: run.id, kind: run.kind, status, error, stats: run.stats }, `sync: ${run.kind} ${status}`);
        if (followUp && status !== "stopped")
            await this.queue(run.shop_domain, followUp, { reason: `after run ${run.id}` });
    }
    async #installed(domain) {
        const s = this.#shop;
        const { rows } = await this.#deps.db.query(`select ${q(s.id)}::text as id, ${q(s.state)} as state from ${q(s.table)} where ${q(s.domain)} = $1`, [domain]);
        const row = rows[0];
        return row && row.state === "created.installed" ? { id: row.id } : null;
    }
    #stepJob(runId, steps, delayMs, tag) {
        return {
            options: {
                id: `sync:${runId}:${steps}${tag ? `:${tag}` : ""}`,
                onDuplicateID: "ignore",
                retries: { retryCount: 5, initialInterval: 30_000, maxInterval: 600_000 },
                queue: { name: SYNC_QUEUE },
                ...(delayMs > 0 ? { startAt: new Date(this.#deps.jobs.now() + delayMs) } : {}),
            },
            conn: { internal: true, unlimited: true, timeoutMs: this.#deps.sync.stepBudgetMs + STEP_OVERRUN_MS },
        };
    }
    async #enqueueStep(db, runId, steps, delayMs, tag) {
        const { options, conn } = this.#stepJob(runId, steps, delayMs, tag);
        await this.#deps.jobs.enqueue({ kind: "global", action: SYNC_STEP_ACTION }, { runId }, options, { ...conn, db });
    }
}
export function isZeroCount(count) {
    if (typeof count === "number")
        return count === 0;
    return typeof count === "string" && /^\s*0+\s*$/.test(count);
}
export function isBigintId(id) {
    return typeof id === "string" && /^\d{1,18}$/.test(id);
}
export function normaliseShop(shop) {
    const s = String(shop ?? "").trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(s))
        throw new Error(`sync: ${JSON.stringify(shop)} is not a myshopify.com domain`);
    return s;
}
function present(r) {
    return {
        id: r.id,
        shopDomain: r.shop_domain,
        kind: r.kind,
        models: r.models,
        since: r.since,
        status: r.status,
        reason: r.reason,
        stats: r.stats,
        error: r.error,
        createdAt: r.created_at,
        finishedAt: r.finished_at,
    };
}
export function listQuery(spec, full, createdAt = false) {
    const sel = withCreatedAtField(full ? spec.fields : "id updatedAt", createdAt);
    const extra = spec.connectionArgs ? `, ${spec.connectionArgs}` : "";
    return `query KitSyncList($first: Int!, $after: String, $query: String) { ${spec.connection}(first: $first, after: $after, query: $query${extra}) { nodes { ${sel} } pageInfo { hasNextPage endCursor } } }`;
}
export function countQuery(spec) {
    if (!spec.count)
        return null;
    return spec.count.createdAt
        ? `query KitSyncCount($query: String) { ${spec.count.field}(query: $query, limit: null) { count precision } }`
        : `query KitSyncCount { ${spec.count.field}(limit: null) { count precision } }`;
}
export function bulkQuery(spec, search, createdAt = false) {
    const parts = [...(search ? [`query: ${JSON.stringify(search)}`] : []), ...(spec.connectionArgs ? [spec.connectionArgs] : [])];
    const args = parts.length ? `(${parts.join(", ")})` : "";
    return `{ ${spec.connection}${args} { edges { node { ${withCreatedAtField(spec.fields, createdAt)} } } } }`;
}
function withCreatedAtField(sel, createdAt) {
    return createdAt && !selectsField(sel, "createdAt") ? `${sel} createdAt` : sel;
}
function createdAtOf(node) {
    return typeof node.createdAt === "string" && !Number.isNaN(Date.parse(node.createdAt)) ? node.createdAt : null;
}
function withoutCreatedAt(node) {
    const copy = { ...node };
    delete copy.createdAt;
    return copy;
}
const BULK_RUN = `mutation KitSyncBulk($query: String!) { bulkOperationRunQuery(query: $query) { bulkOperation { id status } userErrors { code field message } } }`;
const BULK_POLL = `query KitSyncBulkPoll($id: ID!) { node(id: $id) { ... on BulkOperation { id status errorCode objectCount url } } }`;
const BULK_CURRENT = `query KitSyncBulkCurrent { currentBulkOperation(type: QUERY) { id status query createdAt } }`;
const BULK_CANCEL = `mutation KitSyncBulkCancel($id: ID!) { bulkOperationCancel(id: $id) { bulkOperation { id status } userErrors { field message } } }`;
export const SYNC_BULK_QUERIES = Object.freeze({ run: BULK_RUN, poll: BULK_POLL, current: BULK_CURRENT, cancel: BULK_CANCEL });
export const SYNC_CONFIRM_QUERY = `query KitSyncConfirm($ids: [ID!]!) { nodes(ids: $ids) { id } }`;
function goneKey(model) {
    return `${model}:gone`;
}
function gidTypeOf(gid) {
    return /^gid:\/\/shopify\/([A-Za-z]+)\/\d+(?:\?.*)?$/.exec(String(gid))?.[1] ?? null;
}
