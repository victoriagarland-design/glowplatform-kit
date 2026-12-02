import { createRequire } from "node:module";
import { intFromEnv, missingEnv } from "../config/env.js";
import { DB_UNREACHABLE, describeError, logLimiter } from "./log-limit.js";
import { HEALTH_STATEMENT_TIMEOUT_MS, openHealthSession } from "./session.js";
export { CHECK_FAILED, CHECK_TIMED_OUT, HEALTH_SLOTS, HealthRegistry, } from "./registry.js";
export { HEALTH_STATEMENT_TIMEOUT_MS } from "./session.js";
export { injectMountMarker, mountWatcherScript } from "./mount-marker.js";
export { markMounted, markMountFailed, MOUNT_ATTRIBUTE, MOUNT_CHECK_TIMEOUT_MS, MOUNT_FAILED_ATTRIBUTE, MOUNT_SELECTOR, } from "../mount/index.js";
export const KIT_VERSION = createRequire(import.meta.url)("../../package.json").version;
export const HEALTH_TIMEOUT_MS = 3_000;
export const HEALTH_CACHE_DEFAULT_MS = 5_000;
export const HEALTH_STALE_LIMIT_MS = 30_000;
export { DB_UNREACHABLE };
const DB_ERROR_LOG_INTERVAL_MS = 60_000;
export function healthModule(opts) {
    return {
        name: "health",
        register(kit) {
            for (const [name, check] of Object.entries(kit.app.healthChecks ?? {}))
                kit.health.register(name, check);
            const noStore = { "cache-control": "no-store" };
            const shouldLog = logLimiter(DB_ERROR_LOG_INTERVAL_MS);
            const logDbError = (error) => {
                const err = describeError(error);
                if (!shouldLog(err.message))
                    return;
                kit.logger.error({ err }, "/health: database unreachable");
            };
            const logCheckError = (name, error) => {
                if (!shouldLog(`check:${name}`))
                    return;
                kit.logger.error({ err: describeError(error), check: name }, "/health: a check failed");
            };
            kit.fastify.get("/livez", { logLevel: "warn" }, async (_request, reply) => {
                const body = { ok: true, app: kit.app.id, release: kit.release };
                return reply.headers(noStore).send(body);
            });
            const cacheMs = intFromEnv(kit.env, "HEALTH_CACHE_MS", HEALTH_CACHE_DEFAULT_MS, { min: 0, max: HEALTH_STALE_LIMIT_MS });
            const runOnce = async () => {
                const started = performance.now();
                let db;
                let session;
                let runSession;
                if (kit.db.connect) {
                    const connect = kit.db.connect.bind(kit.db);
                    try {
                        session = await openHealthSession(connect, { timeoutMs: HEALTH_TIMEOUT_MS, statementTimeoutMs: HEALTH_STATEMENT_TIMEOUT_MS });
                        db = { ok: true, latencyMs: session.latencyMs };
                        runSession = { db: session.db, abandon: session.abandonIfBusy };
                    }
                    catch (error) {
                        logDbError(error);
                        db = { ok: false, latencyMs: Math.round(performance.now() - started), error: DB_UNREACHABLE };
                        const cause = error;
                        runSession = { db: { query: () => Promise.reject(cause) } };
                    }
                }
                else {
                    db = await kit.db.ping(HEALTH_TIMEOUT_MS).then((latencyMs) => ({ ok: true, latencyMs }), (error) => {
                        logDbError(error);
                        return { ok: false, latencyMs: Math.round(performance.now() - started), error: DB_UNREACHABLE };
                    });
                }
                let checks;
                try {
                    checks = await kit.health.run(HEALTH_TIMEOUT_MS, logCheckError, runSession);
                }
                finally {
                    await session?.close();
                }
                const ok = db.ok && Object.values(checks).every((c) => c.ok !== false);
                return {
                    ok,
                    app: kit.app.id,
                    release: kit.release,
                    kit: { version: KIT_VERSION },
                    adapter: opts.adapterName,
                    db,
                    env: { missingRequired: missingEnv(kit.env, opts.requiredEnv) },
                    checks,
                    timestamp: new Date().toISOString(),
                };
            };
            let cached;
            let inflight;
            const refresh = () => (inflight ??= runOnce()
                .then((body) => {
                cached = { at: performance.now(), body };
                return body;
            })
                .finally(() => {
                inflight = undefined;
            }));
            const current = async () => {
                if (cacheMs > 0 && cached) {
                    const age = performance.now() - cached.at;
                    if (age < cacheMs)
                        return cached.body;
                    if (age < HEALTH_STALE_LIMIT_MS) {
                        refresh().catch((error) => kit.logger.error({ err: describeError(error) }, "/health: a background run failed"));
                        return cached.body;
                    }
                }
                return refresh();
            };
            kit.fastify.get("/health", { logLevel: "warn" }, async (_request, reply) => {
                const body = await current();
                return reply.code(body.ok ? 200 : 503).headers(noStore).send(body);
            });
        },
    };
}
