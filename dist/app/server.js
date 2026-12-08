import Fastify from "fastify";
import { CORE_REQUIRED_ENV, releaseOf } from "../config/env.js";
import { createDatabase } from "../db/database.js";
import { filesModule } from "../files/module.js";
import { healthModule } from "../health/index.js";
import { HealthRegistry } from "../health/registry.js";
import { Jobs, jobsModeFromEnv } from "../jobs/jobs.js";
import { jobsModule } from "../jobs/module.js";
import { cancelShopJobs } from "../jobs/shop-jobs.js";
import { webhooksModule } from "../webhooks/module.js";
import { upkeepSchedule } from "../webhooks/upkeep.js";
import { resolveSync } from "../sync/declare.js";
import { compatSyncHook, syncModule, syncSchedules } from "../sync/module.js";
import { resolveWebhooks, selectDoors } from "../webhooks/declare.js";
import { adminModule } from "./admin.js";
import { frameAncestorsModule } from "./frame-ancestors.js";
import { placeholderApi } from "./api-placeholder.js";
import { genericServerErrorHandler, isServerFault, RedactingLogController, redactLogger, serializeError, serializeRequest } from "./request-log.js";
import { capture, flushReports, initReporting, reportingOn, reportingStatus, reportsPending, withReportContext } from "../report/reporter.js";
import { createCompat, DEFAULT_ACTION_TIMEOUT_MS, inProcessTransport, mountRpc } from "../compat/index.js";
import { shopDomainIndexCheck } from "../compat/shop-domain-index.js";
import { clientErrorOf, isDatabaseText } from "../compat/client/errors.js";
import { errors as kitErrors } from "../compat/errors.js";
import { installStateAdmit, shopJobGate } from "../lifecycle/admit.js";
import { lifecycleModule } from "../lifecycle/module.js";
import { ShopLifecycle } from "../lifecycle/service.js";
import { INTERNAL } from "../tenancy/index.js";
import { installBodyBudget } from "./body-budget.js";
import { routesModule } from "./routes.js";
export const REQUEST_TIMEOUT_MS = 60_000;
export function assertPushCredentials(app, host, env, jobsMode) {
    if (!app.webhooks || jobsMode === "worker")
        return undefined;
    const resolved = resolveWebhooks(app.webhooks, { appId: app.id });
    if (!selectDoors(resolved, env).doors.includes("pubsub"))
        return undefined;
    const missing = (host.serviceEnv?.("push") ?? []).filter((name) => !env[name]?.trim());
    if (!missing.length)
        return undefined;
    if (host.name === "local" && resolved.declaredDelivery.size === 0) {
        return (`no webhooks.delivery is declared, so every door is mounted, and ${missing.join(" and ")} is not set: on the local adapter the Pub/Sub door refuses every push` +
            `${resolved.doors.includes("https") ? " (the HTTPS door is unaffected)" : ""}. Declare webhooks.delivery.<env> in defineApp before deploying (README, "One door per App")`);
    }
    throw new Error(`the Pub/Sub webhook door on the ${host.name} adapter needs ${missing.join(" and ")} to accept a push; without it every push is refused ` +
        `(or deliver over HTTPS in this environment: webhooks.delivery.<env> = { door: "https" })`);
}
function rpcJobs(jobs) {
    return {
        prepare: (shopId, action) => jobs.prepare({ kind: "global", action }, {}, { shop: { shopId } }),
        enqueue: (shopId, action, params, options, db) => jobs.enqueue({ kind: "global", action }, params, options, { shop: { shopId }, db }),
        queued: (shopId, limit, db) => jobs.queuedShopJobs(shopId, limit, db),
        read: (shopId, id, db) => jobs.shopJob(id, shopId, db),
        kick: () => jobs.kick(),
    };
}
export async function buildServer(app, host, env, opts = {}) {
    const release = releaseOf(env);
    const jobsMode = opts.jobsMode ?? jobsModeFromEnv(env);
    const ctx = { appId: app.id, release, env };
    const logger = redactLogger(host.createLogger(ctx));
    const reporting = await initReporting({ env, appId: app.id, release, logger });
    const fastify = Fastify({
        loggerInstance: logger,
        childLoggerFactory: (parent, bindings, opts, rawReq) => parent.child({ ...bindings, ...host.requestLogBindings(rawReq.headers, ctx) }, { ...opts, serializers: { ...opts.serializers, req: serializeRequest, err: serializeError } }),
        logController: new RedactingLogController(),
        trustProxy: true,
        return503OnClosing: true,
        requestTimeout: REQUEST_TIMEOUT_MS,
    });
    installBodyBudget(fastify, opts.bodyBudgetBytes);
    fastify.setErrorHandler(reportingOn()
        ? function (error, request, reply) {
            if (isServerFault(error))
                capture(error, { kind: "route", name: request.routeOptions?.url ?? "unmatched route" });
            return genericServerErrorHandler.call(this, error, request, reply);
        }
        : genericServerErrorHandler);
    if (reportingOn()) {
        fastify.addHook("onRequest", (request, _reply, done) => {
            withReportContext({ kind: "route", name: request.routeOptions?.url ?? "unmatched route", request }, done);
        });
        fastify.addHook("onSend", async (_request, _reply, payload) => {
            if (reportsPending())
                await flushReports();
            return payload;
        });
    }
    const syncResolved = app.sync && app.webhooks ? resolveSync(app.sync, { webhooks: resolveWebhooks(app.webhooks, { appId: app.id }), appId: app.id }) : null;
    const db = await createDatabase(host, ctx, logger);
    const health = new HealthRegistry();
    let jobs;
    try {
        if (jobsMode === "tick") {
            const missing = (host.serviceEnv?.("tick") ?? []).filter((name) => !env[name]?.trim());
            if (missing.length)
                throw new Error(`JOBS_MODE=tick on the ${host.name} adapter needs ${missing.join(" and ")} to accept the tick; without it every tick is refused`);
        }
        const pushWarning = assertPushCredentials(app, host, env, jobsMode);
        if (pushWarning)
            logger.warn(pushWarning);
        jobs = new Jobs({
            appId: app.id,
            db,
            logger,
            env,
            mode: jobsMode,
            ...(app.jobs ? { options: app.jobs } : {}),
            ...(app.webhooks ? { kitSchedules: [upkeepSchedule(app.id), ...(syncResolved ? syncSchedules(syncResolved) : [])] } : {}),
        });
    }
    catch (error) {
        await db.end().catch(() => { });
        throw new Error(`glow-kit: jobs failed to start: ${error.message}`, { cause: error });
    }
    const closers = [];
    if (reportingOn())
        closers.push(() => flushReports().then(() => undefined));
    let fileStore;
    const files = () => (fileStore ??= host.createFileStore(ctx));
    let compat;
    let sync;
    if (app.compat) {
        try {
            const auth = app.compat.shopifyAuth;
            if (auth && !(app.modules ?? []).some((m) => m === auth)) {
                throw new Error("compat.shopifyAuth is not in the App's modules: pass the same shopifyAuth() object in both, `defineApp({ modules: [auth], compat: { shopifyAuth: auth, … } })`");
            }
            compat = await createCompat({
                enqueue: (target, params, options) => jobs.enqueue(target, params, options, { db: compat.runner }),
                ...app.compat,
                ...(syncResolved ? { sync: compatSyncHook(() => sync.service, logger), syncModels: [...syncResolved.models.keys()] } : {}),
            }, { root: app.root, env, db, logger, files });
            const actions = compat.actions;
            jobs.attachApi(compat.api, {
                timeoutMs: (t) => (t.kind === "global" ? actions.global(t.action) : actions.model(t.model, t.action))?.options?.timeoutMS ?? DEFAULT_ACTION_TIMEOUT_MS,
            });
            const engine = compat.engine;
            const gate = shopJobGate(compat.schema);
            const runner = compat.runner;
            jobs.attachShopRunner(async (shopId, action, params) => {
                if (gate) {
                    const state = await gate(runner, shopId);
                    if (state !== "installed") {
                        const body = {
                            kind: "operation",
                            errors: [{ message: `the Shop is not installed (it reads ${state}): its background job does not run`, extensions: { code: "GGT_PERMISSION_DENIED", statusCode: 403, fromSandbox: false } }],
                        };
                        return { ok: false, status: 403, body, error: clientErrorOf(body) };
                    }
                }
                const res = await inProcessTransport(engine, { kind: "shop", shopId }).send({ op: "globalAction", action, params });
                if (res.ok)
                    return { ok: true, body: res.body };
                return { ok: false, status: res.status, body: isDatabaseText(res.body) ? kitErrors.databaseFailed().body : res.body, error: clientErrorOf(res.body) };
            });
        }
        catch (error) {
            await db.end().catch(() => { });
            throw new Error(`glow-kit: compat failed to start: ${error.message}`, { cause: error });
        }
    }
    const api = compat?.api ?? placeholderApi({ enqueue: (target, params, options) => jobs.enqueue(target, params, options) });
    const kit = {
        app,
        release,
        env,
        fastify: fastify,
        logger,
        db,
        health,
        api,
        connections: () => compat?.connectionsFor(INTERNAL) ?? {},
        jobs,
        verifyServiceRequest: (caller, headers) => host.verifyServiceRequest(caller, headers, ctx),
        files,
        onClose: (fn) => void closers.push(fn),
        onShutdown: (fn) => void fastify.addHook("preClose", async () => {
            try {
                await fn();
            }
            catch (error) {
                logger.error({ err: error?.message ?? String(error) }, "glow-kit: a shutdown hook failed");
            }
        }),
        get sync() {
            return sync?.service;
        },
    };
    const extra = app.modules ?? [];
    const requiredEnv = [
        ...CORE_REQUIRED_ENV,
        ...host.requiredEnv,
        ...(app.requiredEnv ?? []),
        ...extra.flatMap((m) => m.requiredEnv ?? []),
    ];
    const rpc = compat
        ? [{ name: "compat-rpc", register: (k) => mountRpc(k.fastify, compat.engine, compat.resolveShop, { preHandler: compat.rpcPreHandler, jobs: rpcJobs(jobs) }) }]
        : [];
    const shopAuth = app.compat?.shopifyAuth;
    const lifecycle = compat && shopAuth && ShopLifecycle.supports(compat.schema)
        ? new ShopLifecycle({
            schema: compat.schema,
            runner: compat.runner,
            engine: compat.engine,
            actions: compat.actions,
            api: compat.api,
            auth: () => shopAuth.service,
            env,
            logger,
            cancelShopJobs: (db, shopId) => cancelShopJobs(db, shopId, jobs.schema),
        })
        : undefined;
    if (app.sync && app.webhooks && compat && app.compat?.shopifyAuth) {
        const auth = app.compat.shopifyAuth;
        sync = syncModule({ sync: app.sync, webhooks: app.webhooks, schema: compat.schema, auth: () => auth.service });
    }
    else if (app.sync) {
        await db.end().catch(() => { });
        throw new Error("glow-kit: sync needs webhooks and compat.shopifyAuth");
    }
    const webhooks = app.webhooks
        ? [
            webhooksModule({
                webhooks: app.webhooks,
                reconcileHandlers: sync?.handlers,
                mountDoors: jobsMode !== "worker",
                compat: compat ? { runner: compat.runner, schema: compat.schema, shops: compat.shops, connectionsFor: compat.connectionsFor } : undefined,
                admit: compat ? installStateAdmit(compat.schema) : undefined,
            }),
        ]
        : [];
    const domainIndex = compat ? shopDomainIndexCheck(compat.schema, db) : undefined;
    if (domainIndex)
        health.register("shopDomainIndex", domainIndex);
    const modules = [
        filesModule(),
        frameAncestorsModule(),
        healthModule({ adapterName: host.name, requiredEnv }),
        jobsModule(jobs),
        ...webhooks,
        ...(sync ? [sync] : []),
        ...extra,
        lifecycleModule({ lifecycle, authModule: shopAuth, webhooks: !!app.webhooks }),
        ...rpc,
        routesModule(),
        adminModule(),
    ];
    for (const mod of modules) {
        try {
            await mod.register(kit);
        }
        catch (error) {
            await db.end().catch(() => { });
            throw new Error(`glow-kit: module "${mod.name}" failed to start: ${error.message}`, { cause: error });
        }
    }
    if (reporting !== undefined) {
        try {
            health.register("sentry", () => (reportingStatus() === "on" ? { ok: true, status: "on" } : { ok: null, status: reportingStatus() ?? reporting }));
        }
        catch {
        }
    }
    fastify.addHook("onClose", async () => {
        const reversed = closers.reverse();
        for (const [i, fn] of reversed.entries()) {
            try {
                await fn();
            }
            catch (error) {
                logger.error({ err: error, closer: i }, "glow-kit: a close hook failed; closing the rest");
            }
        }
        await db.end();
    });
    return { fastify: kit.fastify, api, logger, db, jobs, release, ...(sync ? { sync: sync.service } : {}) };
}
