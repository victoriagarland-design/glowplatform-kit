import { devEnvironmentOf } from "../config/env.js";
import { TenancyError } from "../tenancy/index.js";
import { resolveWebhooks } from "../webhooks/declare.js";
import { DEFAULT_HANDLER_TIMEOUT_MS, Inbox } from "../webhooks/store.js";
import { ensureShopSubscriptions } from "../webhooks/subscriptions.js";
import { resolveSync } from "./declare.js";
import { isBigintId, normaliseShop, SYNC_NIGHTLY_ACTION, SYNC_QUEUE, SYNC_STEP_ACTION, SYNC_SUBSCRIPTIONS_ACTION, SyncService } from "./service.js";
export function syncSchedules(resolved) {
    const out = [];
    if (resolved.reconcileCron)
        out.push({ name: "kit.sync.nightly", action: SYNC_NIGHTLY_ACTION, cron: resolved.reconcileCron, params: { kind: "reconcile" } });
    if (resolved.sweepCron)
        out.push({ name: "kit.sync.sweep", action: SYNC_NIGHTLY_ACTION, cron: resolved.sweepCron, params: { kind: "sweep" } });
    return out;
}
function storedScopes(auth) {
    return async (shop) => {
        const a = auth();
        return typeof a.info === "function" ? ((await a.info(shop))?.scope ?? null) : null;
    };
}
export function syncModule(opts) {
    const webhooks = resolveWebhooks(opts.webhooks);
    const resolved = resolveSync(opts.sync, { webhooks });
    const handlers = new Map();
    for (const model of resolved.models.values()) {
        if (model.handler) {
            handlers.set(model.topic, {
                topic: model.topic, handler: model.handler, ordered: false, transactional: false,
                timeoutMs: DEFAULT_HANDLER_TIMEOUT_MS, subscription: "app", filter: null, includeFields: null,
            });
        }
    }
    let service;
    return {
        name: "sync",
        handlers,
        get service() {
            if (!service)
                throw new Error("sync: the App has not started");
            return service;
        },
        register(kit) {
            const logger = kit.logger.child({ module: "sync" });
            const handlerFor = (topic) => handlers.get(topic) ?? webhooks.handlers.get(topic);
            const inbox = new Inbox({ db: kit.db, jobs: kit.jobs, handlerFor, logger });
            const s = new SyncService({
                db: kit.db,
                jobs: kit.jobs,
                logger,
                sync: resolved,
                schema: opts.schema,
                auth: opts.auth,
                inbox,
                handlerFor,
                ...(opts.fetch ? { fetch: opts.fetch } : {}),
                ...(opts.sleep ? { sleep: opts.sleep } : {}),
                scopes: opts.scopes ?? storedScopes(opts.auth),
            });
            service = s;
            kit.jobs.register(SYNC_STEP_ACTION, async (params, ctx) => s.step(String(params.runId), ctx.logger));
            kit.jobs.register(SYNC_NIGHTLY_ACTION, async (params, ctx) => {
                const kind = params.kind === "sweep" ? "sweep" : "reconcile";
                const result = await s.nightly(kind, ctx.logger);
                if (resolved.subscriptions && kind === "reconcile") {
                    for (const shop of await s.installedShops()) {
                        await kit.jobs.enqueue({ kind: "global", action: SYNC_SUBSCRIPTIONS_ACTION }, { shop }, { id: `sync-subs:${shop}:${ctx.jobId}`, onDuplicateID: "ignore", queue: { name: SYNC_QUEUE }, retries: 2 }, { internal: true, unlimited: true, timeoutMs: 120_000 });
                    }
                }
                return result;
            });
            kit.jobs.register(SYNC_SUBSCRIPTIONS_ACTION, async (params, ctx) => {
                const subs = resolved.subscriptions;
                if (!subs)
                    return;
                const shop = normaliseShop(String(params.shop));
                const devEnvironment = devEnvironmentOf(kit.env) !== undefined;
                const appUrl = devEnvironment ? kit.env.SHOPIFY_APP_URL?.trim() : subs.appUrl;
                const result = await ensureShopSubscriptions(shop, {
                    auth: opts.auth(),
                    app: { id: kit.app.id, webhooks: opts.webhooks },
                    environment: subs.environment,
                    ...(appUrl ? { appUrl } : {}),
                    ...(devEnvironment ? { devEnvironment: true } : {}),
                    ...(subs.configDeployed ? { configDeployed: true } : {}),
                });
                if (result.doubled.length) {
                    ctx.logger.error({ shop, doubled: result.doubled.map((d) => ({ id: d.id, topic: d.topic, uri: d.uri })) }, "sync: this Shop has shop-level webhook subscriptions doubling the App's config subscriptions (each event arrives twice); remove them");
                }
                if (!result.ok)
                    ctx.logger.warn({ shop, results: result.results.filter((r) => r.status !== "done") }, "sync: ensureShopSubscriptions did not finish");
            });
            kit.fastify.addHook("onReady", async () => {
                void s.ready().catch((error) => logger.warn({ err: { message: error.message, code: error?.code } }, "sync not ready yet; the first run will try again"));
            });
        },
    };
}
export function compatSyncHook(service, logger) {
    return async (kind, params, record, principal) => {
        const s = service();
        const field = (name) => record?.[name] ?? nested(params, name);
        const models = asModels(field("models"));
        if (models) {
            const unknown = models.filter((m) => !s.models.includes(m));
            if (unknown.length)
                logger?.warn({ models: unknown }, "sync: models asked for that sync.models does not declare are not synced");
        }
        const since = asDate(field("syncSince"));
        if (kind === "global") {
            if (principal?.kind === "shop")
                throw new TenancyError("globalShopifySync syncs every Shop; a Shop's session cannot run it");
            const shops = await s.installedShops();
            if (models && !models.length)
                return { shops: shops.length, queued: 0 };
            let queued = 0;
            for (const shop of shops) {
                const r = await s.queue(shop, "reconcile", { ...(models ? { models } : {}), ...(since ? { since } : {}), reason: "globalShopifySync" });
                if (r.queued)
                    queued++;
            }
            return { shops: shops.length, queued };
        }
        const fn = kind === "abort" ? "abortSync" : "shopifySync";
        let domain = await shopOf(s, field("domain"), field("shopId") ?? field("shop"));
        if (principal?.kind === "shop") {
            const own = await s.domainOf(principal.shopId);
            if (!own)
                throw new TenancyError(`${fn}: this session's Shop ${principal.shopId} is not known`);
            if (domain && domain !== own)
                throw new TenancyError(`${fn} refused: this session is Shop ${principal.shopId}, not ${domain}`);
            domain = own;
        }
        const askedId = kind === "abort" && !record ? nested(params, "id") : undefined;
        if (askedId !== undefined && askedId !== null) {
            const run = isBigintId(String(askedId)) ? await s.run(String(askedId)) : null;
            if (run && (!domain || run.shopDomain === domain)) {
                const canceled = await s.cancel(run.shopDomain, { runId: run.id });
                if (canceled)
                    return { runId: canceled, status: "canceled" };
                return { runId: null, status: (await s.run(run.id))?.status ?? run.status };
            }
            return { runId: null, status: null };
        }
        if (!domain)
            throw new Error(`${fn}: no Shop: pass the shopifySync record's shop (shopifyShop id) or its myshopify.com domain`);
        if (kind === "abort")
            return { runId: await s.cancel(domain) };
        if (models && !models.length)
            return { runId: null, queued: false };
        return since ? s.queue(domain, "reconcile", { ...(models ? { models } : {}), since, reason: "shopifySync" }) : s.queue(domain, "backfill", { ...(models ? { models } : {}), reason: "shopifySync" });
    };
}
function nested(params, name) {
    const wrapped = params.shopifySync;
    if (wrapped && typeof wrapped === "object" && name in wrapped)
        return wrapped[name];
    return params[name];
}
async function shopOf(s, domain, shop) {
    const id = shop && typeof shop === "object" ? (shop._link ?? shop.id) : shop;
    if (typeof id === "string" || typeof id === "number" || typeof id === "bigint") {
        const linked = await s.domainOf(String(id));
        if (linked)
            return linked;
    }
    if (typeof domain === "string") {
        const d = domain.trim().toLowerCase();
        if (MYSHOPIFY.test(d))
            return d;
    }
    return null;
}
const MYSHOPIFY = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
function asModels(v) {
    if (Array.isArray(v))
        return v.map(String);
    return null;
}
function asDate(v) {
    if (v instanceof Date)
        return v;
    if (typeof v === "string" || typeof v === "number") {
        const d = new Date(v);
        return Number.isNaN(d.getTime()) ? null : d;
    }
    return null;
}
