import { intFromEnv } from "../config/env.js";
import { webhookSecrets } from "../webhooks/headers.js";
import { customerHashes, customerHashKeys } from "./customer-hash.js";
import { resolveRedaction } from "./map.js";
import { collectCustomerRows, countCustomerRows, customerOf, PURGE_DEFAULTS, purgeCustomerDeliveries, redactCustomer, REDUCED_PAYLOAD, SHOP_REQUEST_LOCK, runPurgePass, } from "./redact.js";
import { ensureGdprSchema } from "./schema.js";
import { readInstallState } from "./state.js";
import { readUninstallStamp } from "./uninstall-stamp.js";
export const GDPR_PURGE_ACTION = "kit:gdpr-purge";
export const GDPR_QUEUE = "gdpr";
export const GDPR_ENV = {
    GDPR_PURGE_BATCH_SIZE: "Rows per shop/redact delete statement (default 5000).",
    GDPR_PURGE_PASS_MS: "How long one shop/redact purge pass runs before the next pass takes over (default 240000).",
    GDPR_PURGE_LEASE_MS: "How long a purge pass's claim lasts without a batch renewing it; a killed pass is resumed after it (default pass + 60000).",
};
export function createGdprRuntimes() {
    return new WeakMap();
}
function runtimeFor(runtimes, ctx) {
    const rt = runtimes.get(ctx.api);
    if (!rt)
        throw new Error("gdpr: the Kit's compliance module is not running in this server");
    return rt;
}
const idString = (v) => {
    const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : "";
    return /^\d+$/.test(s) ? s : null;
};
async function shopRow(rt, domain) {
    const root = rt.plan?.root;
    if (!root)
        return null;
    const { rows } = await rt.db.query(`select "${root.idColumn}"::text as id, "${root.stateColumn}" as state from "${root.table}" where lower("${root.domainColumn}") = lower($1)`, [domain]);
    return rows.length === 1 ? rows[0] : null;
}
async function record(rt, ctx, fields) {
    await rt.ready();
    const domain = ctx.shop.domain.toLowerCase();
    const customer = ctx.topic !== "shop/redact";
    const root = rt.plan?.root;
    const rows = await rt.db.transaction(async (tx) => {
        let reduce = customer;
        if (customer) {
            await tx.query(SHOP_REQUEST_LOCK, [domain]);
            if (root) {
                const shop = await tx.query(`select "${root.stateColumn}" as state from "${root.table}" where lower("${root.domainColumn}") = $1 for share`, [domain]);
                if (shop.rows.length === 1 && readInstallState(shop.rows[0].state) === "installed")
                    reduce = false;
            }
        }
        const progress = {};
        if (ctx.topic === "shop/redact") {
            const stamp = await readUninstallStamp(tx, domain);
            if (stamp !== undefined)
                progress.tokenStamp = stamp;
        }
        const res = await tx.query(`insert into kit.gdpr_requests (webhook_id, topic, shop_domain, shop_id, payload, status, reason, finished_at, progress)
       select $1, $2, $3, $4,
              case when $8 and exists (
                select 1 from kit.gdpr_requests r
                 where r.topic = 'shop/redact' and r.status = 'done' and (r.shop_domain = $3 or ($4::text is not null and r.shop_id = $4::text))
              ) then ${REDUCED_PAYLOAD("$5::jsonb")} else $5::jsonb end,
              $6, $7, case when $6 in ('refused') then now() end, $9::jsonb
       on conflict (webhook_id) do update set updated_at = now()
       returning *, (xmax = 0) as inserted`, [ctx.webhookId, ctx.topic, domain, fields.shopId, JSON.stringify(fields.payload ?? {}), fields.status, fields.reason, reduce, JSON.stringify(progress)]);
        return res.rows;
    });
    const row = rows[0];
    return { row, inserted: row.inserted };
}
async function cutLateDelivery(rt, ctx, shopId) {
    const root = rt.plan?.root;
    if (!root || !ctx.inboxId)
        return false;
    const domain = ctx.shop.domain.toLowerCase();
    return rt.db.transaction(async (tx) => {
        await tx.query(SHOP_REQUEST_LOCK, [domain]);
        const done = await tx.query(`select exists (select 1 from kit.gdpr_requests r
                        where r.topic = 'shop/redact' and r.status = 'done' and (r.shop_domain = $1 or ($2::text is not null and r.shop_id = $2::text))) as ok`, [domain, shopId]);
        if (!done.rows[0]?.ok)
            return false;
        const shop = await tx.query(`select "${root.stateColumn}" as state from "${root.table}" where lower("${root.domainColumn}") = $1 for share`, [domain]);
        if (shop.rows.length !== 1 || readInstallState(shop.rows[0].state) !== "uninstalled")
            return false;
        const cut = await tx.query(`update kit.webhook_inbox set payload = ${REDUCED_PAYLOAD("payload")}, last_error = null, updated_at = now() where id::text = $1`, [ctx.inboxId]);
        return (cut.rowCount ?? 0) > 0;
    });
}
function customerRefusal(rt, shop, payloadShopId, domain) {
    if (!rt.plan)
        return null;
    if (!rt.plan.root)
        return "the App has no shopifyShop model, so the delivering Shop's rows cannot be found";
    if (!shop)
        return `no shopifyShop row for ${domain}, so the customer's rows cannot be scoped to a Shop`;
    if (payloadShopId && payloadShopId !== shop.id)
        return `the payload's shop_id ${payloadShopId} is not the delivering Shop's id ${shop.id}`;
    return null;
}
export function complianceHandlers(runtimes, options = {}) {
    const dataRequest = async (ctx) => {
        const rt = runtimeFor(runtimes, ctx);
        const shop = await shopRow(rt, ctx.shop.domain);
        const refusal = customerRefusal(rt, shop, idString(ctx.payload?.shop_id), ctx.shop.domain);
        const shopId = shop?.id ?? null;
        const who = customerOf(ctx.payload, "orders_requested");
        const requestId = idString(ctx.payload?.data_request?.id);
        const kept = { shop_id: ctx.payload?.shop_id ?? null, shop_domain: ctx.payload?.shop_domain ?? null, customer: { id: who.id }, orders_requested: who.orders, data_request: requestId ? { id: Number(requestId) } : null };
        const { row, inserted } = await record(rt, ctx, { shopId, payload: kept, status: refusal ? "refused" : "received", reason: refusal });
        if (refusal) {
            if (inserted)
                ctx.logger.error({ gdpr: { requestId: row.id, topic: ctx.topic, shop: ctx.shop.domain }, reason: refusal }, "gdpr: customers/data_request refused; nothing looked up");
            return;
        }
        if (row.status === "done" || row.status === "refused")
            return;
        const counts = rt.plan && shopId ? await countCustomerRows({ db: rt.db, plan: rt.plan }, shopId, ctx.shop.domain, who) : {};
        const logger = ctx.logger.child({ gdpr: { requestId: row.id, topic: ctx.topic, shop: ctx.shop.domain } });
        if (options.onDataRequest) {
            await options.onDataRequest({
                requestId: row.id,
                shop: { domain: ctx.shop.domain, id: shopId },
                customer: who,
                counts,
                collect: (o = {}) => (rt.plan && shopId ? collectCustomerRows({ db: rt.db, plan: rt.plan }, shopId, ctx.shop.domain, who, o.limit) : Promise.resolve({})),
                payload: ctx.payload,
                files: rt.files,
                api: ctx.api,
                connections: ctx.connections,
                logger,
            });
            await rt.db.query(`update kit.gdpr_requests set status = 'done', progress = $2::jsonb, finished_at = now(), updated_at = now() where id = $1`, [row.id, JSON.stringify({ counts })]);
            logger.info({ counts }, "gdpr: customers/data_request handed to the App's export hook");
        }
        else {
            await rt.db.query(`update kit.gdpr_requests set status = 'awaiting_export', reason = $3, progress = $2::jsonb, updated_at = now() where id = $1`, [row.id, JSON.stringify({ counts }), "the App has no gdpr.onDataRequest hook: export the customer's data to the merchant by hand within 30 days"]);
            logger.warn({ counts, customerId: who.id, orders: who.orders.length }, "gdpr: customers/data_request recorded; the merchant is owed this customer's data within 30 days (no export hook)");
        }
    };
    const customersRedact = async (ctx) => {
        const rt = runtimeFor(runtimes, ctx);
        const shop = await shopRow(rt, ctx.shop.domain);
        const refusal = customerRefusal(rt, shop, idString(ctx.payload?.shop_id), ctx.shop.domain);
        const shopId = shop?.id ?? null;
        const who = customerOf(ctx.payload, "orders_to_redact");
        const hash = customerHashes(rt.hashKeys, who);
        const kept = { shop_id: ctx.payload?.shop_id ?? null, shop_domain: ctx.payload?.shop_domain ?? null, customer: { id: who.id, ...(hash ? { hash } : {}) }, orders_to_redact: who.orders };
        const { row } = await record(rt, ctx, { shopId, payload: kept, status: refusal ? "refused" : "running", reason: refusal });
        const logger = ctx.logger.child({ gdpr: { requestId: row.id, topic: ctx.topic, shop: ctx.shop.domain } });
        if (await cutLateDelivery(rt, ctx, shopId))
            logger.info("gdpr: customers/redact arrived after the Shop's shop/redact; its stored delivery is cut to the Shop's ids");
        if (refusal) {
            logger.error({ reason: refusal }, "gdpr: customers/redact refused; nothing deleted");
            return;
        }
        if (row.status !== "running")
            return;
        if (!rt.plan) {
            await rt.db.query(`update kit.gdpr_requests set status = 'done', reason = 'the App has no models', finished_at = now(), updated_at = now() where id = $1`, [row.id]);
            return;
        }
        if (!shopId)
            throw new Error("gdpr: customers/redact has no Shop id after its checks");
        const deliveries = await purgeCustomerDeliveries(rt.db, ctx.shop.domain, who, ctx.inboxId);
        const result = await redactCustomer(runnerDeps(rt), shopId, ctx.shop.domain, who);
        const rows = Object.values(result.deleted).reduce((a, b) => a + b, 0);
        const anon = Object.values(result.anonymised).reduce((a, b) => a + b, 0);
        await rt.db.query(`update kit.gdpr_requests set status = 'done', progress = $2::jsonb, batches = $3, rows_deleted = $4, rows_anonymised = $5, files_deleted = $6,
              started_at = coalesce(started_at, received_at), finished_at = now(), updated_at = now() where id = $1`, [row.id, JSON.stringify({ deleted: result.deleted, anonymised: result.anonymised, ...(deliveries ? { deliveries } : {}) }), result.batches, rows, anon, result.files]);
        logger.info({ deleted: result.deleted, anonymised: result.anonymised, files: result.files, deliveries }, "gdpr: customers/redact done");
    };
    const shopRedact = async (ctx) => {
        const rt = runtimeFor(runtimes, ctx);
        const shop = await shopRow(rt, ctx.shop.domain);
        const payloadShopId = idString(ctx.payload?.shop_id);
        let refusal = null;
        let level = "error";
        if (!rt.plan?.root)
            refusal = "the App has no shopifyShop model, so the Shop's install state cannot be read";
        else if (!shop)
            refusal = `no shopifyShop row for ${ctx.shop.domain}, so the Shop's install state cannot be read`;
        else if (payloadShopId && payloadShopId !== shop.id)
            refusal = `the payload's shop_id ${payloadShopId} is not the delivering Shop's id ${shop.id}`;
        else {
            const state = readInstallState(shop.state);
            if (state !== "uninstalled") {
                refusal = `the Shop reads as ${state} (state ${JSON.stringify(shop.state)}); shop/redact deletes only for an uninstalled Shop`;
                if (state === "installed")
                    level = "warn";
            }
        }
        const { row, inserted } = await record(rt, ctx, { shopId: shop?.id ?? null, payload: ctx.payload, status: refusal ? "refused" : "running", reason: refusal });
        const logger = ctx.logger.child({ gdpr: { requestId: row.id, topic: ctx.topic, shop: ctx.shop.domain } });
        if (inserted && refusal)
            logger[level]({ reason: refusal }, "gdpr: shop/redact refused; nothing deleted");
        if (row.status !== "running")
            return;
        const retained = Object.fromEntries((rt.plan?.models ?? []).filter((m) => m.retain).map((m) => [m.model, m.retain]));
        if (inserted)
            logger.info({ shopId: row.shop_id, retained }, "gdpr: shop/redact accepted: the Shop is uninstalled; purging in the background");
        await rt.enqueuePass(row.id, `gdpr-purge:${row.id}:p1`);
    };
    return {
        "customers/data_request": { handler: dataRequest },
        "customers/redact": { handler: customersRedact },
        "shop/redact": { handler: shopRedact },
    };
}
function runnerDeps(rt) {
    return { db: rt.db, files: rt.files, plan: rt.plan, logger: rt.logger, settings: rt.settings, jobsSchema: rt.jobsSchema };
}
const TOKEN_DELETE_ATTEMPTS = 3;
export function purgeSettings(env, options = {}) {
    const batchSize = intFromEnv(env, "GDPR_PURGE_BATCH_SIZE", options.batchSize ?? PURGE_DEFAULTS.batchSize, { min: 1, max: 100_000 });
    const passMs = intFromEnv(env, "GDPR_PURGE_PASS_MS", options.passMs ?? PURGE_DEFAULTS.passMs, { min: 50, max: 3_600_000 });
    const leaseMs = intFromEnv(env, "GDPR_PURGE_LEASE_MS", options.leaseMs ?? passMs + 60_000, { min: 100, max: 7_200_000 });
    return { batchSize, passMs, leaseMs };
}
export function gdprModule(opts) {
    const plan = opts.manifest ? resolveRedaction(opts.manifest, opts.gdpr ?? {}) : null;
    return {
        name: "gdpr",
        register(kit) {
            const logger = kit.logger.child({ module: "gdpr" });
            const settings = purgeSettings(kit.env, opts.gdpr?.purge);
            let schema = null;
            const target = { kind: "global", action: GDPR_PURGE_ACTION };
            const rt = {
                db: kit.db,
                files: () => kit.files(),
                plan,
                logger,
                settings,
                jobsSchema: kit.jobs.schema,
                hashKeys: customerHashKeys(webhookSecrets(kit.env)),
                ready() {
                    schema ??= ensureGdprSchema(kit.db).catch((error) => {
                        schema = null;
                        throw error;
                    });
                    return schema;
                },
                async enqueuePass(requestId, id, startAt) {
                    await kit.jobs.enqueue(target, { requestId }, { id, onDuplicateID: "ignore", queue: GDPR_QUEUE, retries: 25, ...(startAt ? { startAt } : {}) }, { internal: true, unlimited: true });
                },
            };
            opts.runtimes.set(kit.api, rt);
            const fastify = kit.fastify;
            const auth = fastify.hasDecorator("shopifyAuth") ? fastify.shopifyAuth : undefined;
            const forgetTokens = async (requestId, jobLogger) => {
                if (!auth)
                    return;
                const { rows } = await kit.db.query(`select shop_domain, status, progress from kit.gdpr_requests where id = $1`, [requestId]);
                if (!rows[0] || rows[0].status !== "done")
                    return;
                const shop = rows[0].shop_domain;
                const stamp = rows[0].progress?.tokenStamp;
                if (!stamp) {
                    jobLogger.info({ shop, recorded: stamp === null ? "no token at uninstall" : "no uninstall recorded" }, "gdpr: shop/redact leaves token removal to the uninstall: no token stamp was recorded for this request");
                    return;
                }
                const row = await shopRow(rt, shop);
                if (row && readInstallState(row.state) === "installed")
                    return;
                for (let attempt = 1;; attempt++) {
                    try {
                        const deleted = await auth.deleteShop(shop, { ifToken: stamp });
                        jobLogger.info({ shop, deleted, attempt }, "gdpr: shop/redact removed the Shop's stored Admin tokens");
                        return;
                    }
                    catch (error) {
                        if (attempt >= TOKEN_DELETE_ATTEMPTS) {
                            jobLogger.error({ shop, attempt, err: { message: error.message } }, "gdpr: shop/redact could not remove the Shop's stored Admin tokens; the job is retried");
                            throw error;
                        }
                        await new Promise((r) => setTimeout(r, 250 * 2 ** (attempt - 1)));
                    }
                }
            };
            kit.jobs.register(GDPR_PURGE_ACTION, async (params, ctx) => {
                if (!plan?.root)
                    throw new Error("gdpr: the App has no shopifyShop model; nothing to purge");
                await rt.ready();
                const requestId = String(params.requestId);
                const result = await runPurgePass({ ...runnerDeps(rt), logger: ctx.logger.child({ module: "gdpr" }) }, requestId);
                if (result.outcome === "done" || result.outcome === "finished-already")
                    await forgetTokens(requestId, ctx.logger);
                if (result.outcome === "continue")
                    await rt.enqueuePass(requestId, `gdpr-purge:${requestId}:p${(result.pass ?? 0) + 1}`);
                if (result.outcome === "busy") {
                    const at = new Date((result.leaseUntil ?? new Date()).getTime() + 1000);
                    await rt.enqueuePass(requestId, `gdpr-purge:${requestId}:wait:${at.getTime()}`, at);
                }
            }, { timeoutMs: settings.passMs + 60_000 });
            kit.fastify.addHook("onReady", async () => {
                try {
                    await rt.ready();
                    const { rows } = await kit.db.query(`select id::text as id, passes, lease_until from kit.gdpr_requests where status = 'running' and topic = 'shop/redact'`);
                    for (const r of rows) {
                        const at = r.lease_until && r.lease_until.getTime() > Date.now() ? new Date(r.lease_until.getTime() + 1000) : undefined;
                        await rt.enqueuePass(r.id, `gdpr-purge:${r.id}:resume:${r.passes}`, at);
                        logger.info({ requestId: r.id, at }, "gdpr: resuming an unfinished shop/redact purge");
                    }
                }
                catch (error) {
                    logger.warn({ err: { message: error.message } }, "gdpr: could not check for unfinished purges; the next delivery or pass retry will");
                }
            });
        },
    };
}
