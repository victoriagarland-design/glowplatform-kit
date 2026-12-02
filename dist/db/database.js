import pg from "pg";
import { parseIntoClientConfig } from "pg-connection-string";
import { intFromEnv } from "../config/env.js";
export const POOL_DEFAULT_MAX = 5;
export const ONE_OFF_POOL_MAX = 2;
export const POOL_MAX_LIFETIME_SECONDS = 45 * 60;
export const CONNECT_TIMEOUT_MS = 5_000;
export const POOL_WARMUP_TIMEOUT_MS = 2_000;
export const QUERY_TIMEOUT_MS = 35_000;
export const KEEPALIVE_INITIAL_DELAY_MS = 10_000;
const QUERY_READ_TIMEOUT = "Query read timeout";
export function isQueryTimeout(error) {
    return error instanceof Error && error.message === QUERY_READ_TIMEOUT;
}
export const FROM_DATABASE = Symbol.for("glow-kit.fromDatabase");
export function markFromDatabase(error) {
    if (error && typeof error === "object" && !Object.hasOwn(error, FROM_DATABASE)) {
        try {
            Object.defineProperty(error, FROM_DATABASE, { value: true });
        }
        catch {
        }
    }
    return error;
}
export function isFromDatabase(error) {
    return !!error && typeof error === "object" && error[FROM_DATABASE] === true;
}
export class PoolAcquisitionError extends Error {
    constructor(cause) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
        this.name = "PoolAcquisitionError";
    }
}
export function oneOffEnv(env) {
    return {
        ...env,
        ...(env.DB_QUERY_TIMEOUT_MS?.trim() ? {} : { DB_QUERY_TIMEOUT_MS: "0" }),
        ...(env.DB_POOL_MAX?.trim() ? {} : { DB_POOL_MAX: String(ONE_OFF_POOL_MAX) }),
    };
}
export function cancelBackend(target) {
    const sender = new pg.Client({ host: target.host, port: target.port });
    sender.connection.on("error", () => { });
    const running = {};
    sender.cancel({ activeQuery: running, processID: target.processID, secretKey: target.secretKey }, running);
}
function cancelRunning(client) {
    const c = client;
    if (!c.activeQuery || c.processID == null || c.secretKey == null)
        return;
    cancelBackend({ host: c.host, port: c.port, processID: c.processID, secretKey: c.secretKey });
}
const ROLE_NAME = /^[A-Za-z_][A-Za-z0-9_$-]{0,62}$/;
export function corePoolConfig(env, appId) {
    const url = env.DATABASE_URL?.trim();
    if (!url)
        throw new Error("DATABASE_URL is not set");
    const max = intFromEnv(env, "DB_POOL_MAX", POOL_DEFAULT_MAX, { min: 1, max: 100 });
    const queryTimeout = env.DB_QUERY_TIMEOUT_MS?.trim() === "0" ? 0 : intFromEnv(env, "DB_QUERY_TIMEOUT_MS", QUERY_TIMEOUT_MS, { min: 100, max: 3_600_000 });
    let connectionString = url;
    const startupOptions = [];
    try {
        const parsed = new URL(url);
        const fromUrl = parsed.searchParams.get("options");
        if (fromUrl) {
            startupOptions.push(fromUrl);
            parsed.searchParams.delete("options");
            connectionString = parsed.toString();
        }
    }
    catch {
    }
    const role = env.DB_ROLE?.trim();
    if (role) {
        if (!ROLE_NAME.test(role))
            throw new Error(`DB_ROLE is not a valid role name: ${JSON.stringify(role)}`);
        startupOptions.push(`-c role=${role}`);
    }
    return {
        connectionString,
        max,
        min: max,
        maxLifetimeSeconds: POOL_MAX_LIFETIME_SECONDS,
        connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
        keepAlive: true,
        keepAliveInitialDelayMillis: KEEPALIVE_INITIAL_DELAY_MS,
        ...(queryTimeout ? { query_timeout: queryTimeout } : {}),
        application_name: appId.slice(0, 63),
        ...(startupOptions.length ? { options: startupOptions.join(" ") } : {}),
    };
}
export function mergePoolConfig(core, adapter) {
    if (adapter.password === undefined || !core.connectionString)
        return { ...core, ...adapter };
    const { connectionString, ...rest } = core;
    const { password: _fromUrl, ...fromUrl } = parseIntoClientConfig(connectionString);
    return { ...rest, ...fromUrl, ...adapter };
}
export const CONFIG_RETRY_MIN_MS = 1_000;
export const CONFIG_RETRY_MAX_MS = 60_000;
export async function createDatabase(host, ctx, logger) {
    let core;
    try {
        core = corePoolConfig(ctx.env, ctx.appId);
    }
    catch (error) {
        logger.error({ err: error }, "database is not configured");
        return unavailableDatabase(error);
    }
    let pool;
    let opening;
    let lastError;
    let failures = 0;
    let retryAt = 0;
    let ended = false;
    const open = () => {
        if (ended)
            return Promise.reject(new Error("the database pool is closed"));
        if (pool)
            return Promise.resolve(pool);
        if (lastError && Date.now() < retryAt)
            return Promise.reject(lastError);
        return (opening ??= (async () => {
            try {
                const config = mergePoolConfig(core, await host.databaseConfig(ctx));
                if (ended)
                    throw new Error("the database pool is closed");
                const created = new pg.Pool(config);
                created.on("error", (err) => logger.warn({ err: { message: err.message, code: err.code } }, "idle database connection lost"));
                if (failures)
                    logger.info({ attempts: failures + 1 }, "database configured after retrying");
                pool = created;
                lastError = undefined;
                failures = 0;
                return created;
            }
            catch (error) {
                failures += 1;
                lastError = error;
                const retryInMs = Math.min(CONFIG_RETRY_MAX_MS, CONFIG_RETRY_MIN_MS * 2 ** (failures - 1));
                retryAt = Date.now() + retryInMs;
                logger.error({ err: error, attempts: failures, retryInMs }, "database is not configured");
                throw error;
            }
            finally {
                opening = undefined;
            }
        })());
    };
    let warming;
    const warmPool = (timeoutMs = POOL_WARMUP_TIMEOUT_MS) => {
        if (ended)
            return Promise.resolve();
        return (warming ??= warmPoolConnections(open, timeoutMs, logger).finally(() => { warming = undefined; }));
    };
    await warmPool();
    const connect = async () => {
        const ready = await open();
        try {
            return await ready.connect();
        }
        catch (error) {
            throw markFromDatabase(new PoolAcquisitionError(error));
        }
    };
    return {
        query: (text, params, options) => runQuery(connect, text, params, options),
        ping: (timeoutMs) => ping(open, timeoutMs),
        warmPool,
        transaction: (fn, options) => runTransaction(connect, fn, options),
        connect,
        end: async () => {
            ended = true;
            await pool?.end();
        },
    };
}
async function runQuery(connect, text, params, options = {}) {
    const client = await connect();
    return new Promise((resolve, reject) => {
        let released = false;
        const finish = (error, result) => {
            if (released)
                return;
            released = true;
            if (error && options.timeoutMs && isQueryTimeout(error))
                cancelRunning(client);
            client.off("error", onError);
            client.release(error ?? undefined);
            if (error)
                reject(markFromDatabase(error));
            else
                resolve(result);
        };
        const onError = (error) => finish(error);
        client.once("error", onError);
        try {
            if (options.timeoutMs)
                client.query({ text, values: params, query_timeout: options.timeoutMs }, finish);
            else
                client.query(text, params, finish);
        }
        catch (error) {
            finish(error);
        }
    });
}
function warmPoolConnections(open, timeoutMs, logger) {
    return new Promise((resolve) => {
        const started = performance.now();
        const clients = new Map();
        const release = (client, state) => {
            if (!clients.delete(client))
                return;
            if (state.error)
                client.on("error", () => { });
            client.release(state.error);
            client.off("error", state.onError);
        };
        let settled = false;
        let target;
        let pool;
        const finish = (error) => {
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            for (const [client, state] of clients) {
                if (!state.complete && !state.error)
                    state.error = error;
                release(client, state);
            }
            const fields = { target, total: pool?.totalCount, durationMs: Math.round(performance.now() - started) };
            if (error)
                logger.warn({ ...fields, err: error }, "database pool warm-up failed");
            else
                logger.info(fields, "database pool warmed");
            resolve();
        };
        const timer = setTimeout(() => finish(new Error(`pool warm-up timed out after ${timeoutMs} ms`)), timeoutMs);
        (async () => {
            pool = await open();
            if (settled)
                return;
            target = Math.min(pool.options.min ?? 0, pool.options.max ?? POOL_DEFAULT_MAX);
            if (pool.totalCount >= target)
                return finish();
            const count = target - (pool.totalCount - pool.idleCount);
            await Promise.all(Array.from({ length: count }, async () => {
                const client = await pool.connect();
                if (settled)
                    return client.release();
                const state = { complete: false, onError: (error) => {
                        state.error = error;
                        finish(error);
                        release(client, state);
                    } };
                clients.set(client, state);
                client.on("error", state.onError);
                try {
                    await client.query("select 1");
                }
                finally {
                    state.complete = true;
                    if (settled)
                        release(client, state);
                }
            }));
            finish();
        })().catch((error) => finish(error));
    });
}
function ping(open, timeoutMs) {
    return new Promise((resolve, reject) => {
        const started = performance.now();
        let settled = false;
        let client;
        const release = (err) => {
            const c = client;
            client = undefined;
            c?.release(err);
        };
        const timer = setTimeout(() => {
            settled = true;
            release(new Error(`ping timed out after ${timeoutMs} ms`));
            reject(new Error(`timed out after ${timeoutMs} ms`));
        }, timeoutMs);
        (async () => {
            const acquired = await (await open()).connect();
            if (settled)
                return acquired.release();
            client = acquired;
            await acquired.query("select 1");
            release();
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve(Math.round(performance.now() - started));
        })().catch((error) => {
            release(error);
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            reject(error);
        });
    });
}
export async function runTransaction(connect, fn, options = {}) {
    const client = await connect();
    let broken;
    const onError = (err) => void (broken ??= markFromDatabase(err));
    client.on("error", onError);
    try {
        const setup = options.setup?.trim();
        await client.query(setup ? `begin; ${setup}` : "begin").catch((error) => {
            if (isQueryTimeout(error))
                broken ??= error;
            throw markFromDatabase(error);
        });
        const query = (text, params) => client.query(text, params).catch((error) => {
            if (isQueryTimeout(error))
                broken ??= error;
            throw markFromDatabase(error);
        });
        const out = await fn({ query, abandon: (reason) => void (broken ??= reason), cancel: () => cancelRunning(client), ...(setup ? { setupApplied: true } : {}) });
        if (broken)
            throw broken;
        await client.query("commit").catch((error) => {
            if (isQueryTimeout(error))
                broken ??= error;
            throw markFromDatabase(error);
        });
        return out;
    }
    catch (error) {
        if (!broken)
            await client.query("rollback").catch((e) => (broken = markFromDatabase(e)));
        throw error;
    }
    finally {
        client.release(broken);
        if (broken)
            client.on("error", () => { });
        client.off("error", onError);
    }
}
function unavailableDatabase(error) {
    const fail = () => Promise.reject(error);
    return { query: fail, ping: fail, transaction: fail, connect: fail, end: async () => { } };
}
export async function withTimeout(ms, fn) {
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms);
    });
    try {
        return await Promise.race([fn(), timeout]);
    }
    finally {
        clearTimeout(timer);
    }
}
