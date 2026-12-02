import { AsyncLocalStorage } from "node:async_hooks";
import { inspect } from "node:util";
import { scrubEvent, scrubText, scrubValue, secretValuesOf } from "./scrub.js";
export const SENTRY_PACKAGE = "@sentry/node";
export const SENTRY_DSN_ENV = "SENTRY_DSN";
export const FLUSH_TIMEOUT_MS = 2_000;
let on;
let status;
let captured = 0;
let inFlight = 0;
const warned = new Set();
const als = new AsyncLocalStorage();
let processHandlerInstalled = false;
let loader = () => import(SENTRY_PACKAGE);
let testTransport;
let loads = 0;
export function setSentryLoaderForTests(fn) {
    loader = fn ?? (() => import(SENTRY_PACKAGE));
}
export function setSentryTransportForTests(make) {
    testTransport = make;
}
export function sentryLoadAttempts() {
    return loads;
}
export function reportingOn() {
    return on !== undefined;
}
export function reportingStatus() {
    return status;
}
function warnOnce(logger, key, message, fields = {}) {
    if (warned.has(key))
        return;
    warned.add(key);
    try {
        logger?.warn({ module: "report", ...fields }, message);
    }
    catch {
    }
}
export function dsnLooksValid(dsn) {
    try {
        const u = new URL(dsn);
        return (u.protocol === "https:" || u.protocol === "http:") && !!u.username && !!u.hostname && /\/\d+$/.test(u.pathname);
    }
    catch {
        return false;
    }
}
const DATA_COLLECTION_OFF = {
    userInfo: false,
    cookies: false,
    httpHeaders: false,
    httpBodies: [],
    urlQueryParams: false,
    graphQL: { document: false, variables: false },
    genAI: { inputs: false, outputs: false },
    mcp: { inputs: false, outputs: false },
    databaseQueryData: false,
    queues: false,
    stackFrameVariables: false,
    frameContextLines: 0,
};
export async function initReporting(opts) {
    const dsn = opts.env[SENTRY_DSN_ENV]?.trim();
    if (!dsn)
        return undefined;
    const { logger } = opts;
    if (!dsnLooksValid(dsn)) {
        warnOnce(logger, "dsn", `${SENTRY_DSN_ENV} is set but is not a Sentry DSN (https://<key>@<host>/<project id>): error reporting is off`);
        return (status = "malformed SENTRY_DSN");
    }
    const secrets = secretValuesOf(opts.env);
    if (on) {
        on = { ...on, appId: opts.appId, logger, secrets };
        return (status = "on");
    }
    let sentry;
    try {
        loads += 1;
        const mod = (await loader());
        sentry = typeof mod.init === "function" ? mod : mod.default;
        if (typeof sentry?.init !== "function" || typeof sentry.captureException !== "function")
            throw new Error(`${SENTRY_PACKAGE} has no init()`);
    }
    catch {
        warnOnce(logger, "package", `${SENTRY_DSN_ENV} is set but ${SENTRY_PACKAGE} cannot be loaded: error reporting is off. Install it in the App: npm install ${SENTRY_PACKAGE}`);
        return (status = "package not installed");
    }
    const state = { sentry, appId: opts.appId, logger, secrets };
    const beforeSend = (event, hint) => {
        try {
            return finishEvent(event, hint?.originalException);
        }
        catch {
            return null;
        }
    };
    try {
        const existing = sentry.getClient();
        if (existing) {
            if (typeof existing.addEventProcessor !== "function")
                throw new Error("the existing client takes no event processor");
            existing.addEventProcessor(beforeSend);
            warnOnce(logger, "existing", `${SENTRY_PACKAGE} was already initialised by the App: the Kit reports through that client and scrubs every event, but leaves its other options as the App set them`);
        }
        else {
            const integrations = [sentry.linkedErrorsIntegration?.(), sentry.dedupeIntegration?.()].filter(Boolean);
            const environment = opts.env.GLOW_ENV?.trim() || "undeclared";
            sentry.init({
                dsn,
                release: opts.release,
                environment,
                defaultIntegrations: false,
                integrations,
                sendDefaultPii: false,
                dataCollection: DATA_COLLECTION_OFF,
                includeLocalVariables: false,
                attachStacktrace: false,
                maxBreadcrumbs: 0,
                skipOpenTelemetrySetup: true,
                enableOpenTelemetrySetup: false,
                registerEsmLoaderHooks: false,
                enableRuntimeChannelInjection: false,
                sendClientReports: false,
                shutdownTimeout: FLUSH_TIMEOUT_MS,
                beforeSend,
                transport: (options) => watchTransport(testTransport ? testTransport(options) : sentry.makeNodeTransport(options), logger),
            });
        }
    }
    catch {
        warnOnce(logger, "init", `${SENTRY_PACKAGE} failed to initialise: error reporting is off`);
        return (status = "init failed");
    }
    on = state;
    installProcessHandler();
    return (status = "on");
}
function watchTransport(inner, logger) {
    return {
        send(envelope) {
            inFlight += 1;
            let sent;
            try {
                sent = inner.send(envelope);
            }
            catch (error) {
                inFlight -= 1;
                warnOnce(logger, "transport", "error reporting: an event could not be sent to Sentry (further failures are not logged)");
                return Promise.resolve({});
            }
            return Promise.resolve(sent).then((response) => {
                inFlight -= 1;
                const code = response?.statusCode;
                if (typeof code === "number" && code >= 400)
                    warnOnce(logger, "transport", "error reporting: Sentry refused an event (further failures are not logged)", { statusCode: code });
                return response;
            }, () => {
                inFlight -= 1;
                warnOnce(logger, "transport", "error reporting: an event could not be sent to Sentry (further failures are not logged)");
                return {};
            });
        },
        flush: (timeout) => inner.flush(timeout),
    };
}
function tagsFor(ctx) {
    const tags = {};
    if (on)
        tags.app = on.appId;
    if (ctx?.kind)
        tags.kind = ctx.kind;
    if (ctx?.name)
        tags.name = String(ctx.name).slice(0, 200);
    const shop = ctx?.shop;
    if (shop?.id !== undefined && shop.id !== null && shop.id !== "")
        tags["shop.id"] = String(shop.id);
    if (shop?.domain)
        tags["shop.domain"] = String(shop.domain);
    return tags;
}
function finishEvent(event, original) {
    const state = on;
    if (!state)
        return null;
    const running = als.getStore();
    const resolved = running ? { ...running, shop: resolveShop(running) } : undefined;
    const ours = tagsFor(resolved);
    const theirs = event.tags && typeof event.tags === "object" ? event.tags : {};
    event.tags = { ...ours, ...theirs, app: state.appId };
    return scrubEvent(event, original, state.secrets);
}
function resolveShop(ctx) {
    if (ctx.shop)
        return ctx.shop;
    const domain = ctx.request?.shopifySession?.shop;
    return typeof domain === "string" ? { domain } : undefined;
}
export function capture(error, ctx = {}) {
    const state = on;
    if (!state)
        return;
    try {
        const running = als.getStore();
        const merged = { ...(running ? { ...running, shop: resolveShop(running) } : {}), ...stripUndefined(ctx) };
        captured += 1;
        state.sentry.captureException(error, {
            tags: tagsFor(merged),
            ...(merged.extra ? { extra: scrubValue(merged.extra, error, state.secrets) } : {}),
            level: "error",
        });
    }
    catch {
        warnOnce(state.logger, "capture", "error reporting: could not capture an error (further failures are not logged)");
    }
}
function stripUndefined(ctx) {
    const out = {};
    for (const [k, v] of Object.entries(ctx))
        if (v !== undefined)
            out[k] = v;
    return out;
}
export function reportsPending() {
    if (!on)
        return false;
    if (captured > 0 || inFlight > 0)
        return true;
    try {
        const n = on.sentry.getClient()?._numProcessing;
        return typeof n === "number" && n > 0;
    }
    catch {
        return false;
    }
}
export function flushReports(timeoutMs = FLUSH_TIMEOUT_MS) {
    const state = on;
    if (!state || !reportsPending())
        return Promise.resolve(true);
    const startedWith = captured;
    let timer;
    const bound = new Promise((resolve) => {
        timer = setTimeout(() => resolve(false), timeoutMs + 50);
        timer.unref?.();
    });
    let flushing;
    try {
        flushing = Promise.resolve(state.sentry.flush(timeoutMs)).then((ok) => ok !== false, () => false);
    }
    catch {
        flushing = Promise.resolve(false);
    }
    return Promise.race([flushing, bound]).then((ok) => {
        clearTimeout(timer);
        captured = Math.max(0, captured - startedWith);
        return ok;
    });
}
export function withReportContext(ctx, fn) {
    return on ? als.run(ctx, fn) : fn();
}
export function currentReportContext() {
    return als.getStore();
}
function installProcessHandler() {
    if (processHandlerInstalled)
        return;
    processHandlerInstalled = true;
    process.on("uncaughtException", processHandler);
}
let crashing = false;
export function onUncaught(error, origin, exit = (c) => process.exit(c), others = process.listenerCount("uncaughtException") - 1) {
    const shouldExit = others <= 0;
    if (crashing) {
        if (shouldExit)
            exit(7);
        return;
    }
    if (shouldExit)
        crashing = true;
    capture(error, { kind: "process", name: origin === "unhandledRejection" ? "unhandledRejection" : "uncaughtException" });
    if (!shouldExit)
        return;
    void flushReports().finally(() => {
        try {
            process.stderr.write(`${origin === "unhandledRejection" ? "Unhandled rejection: " : ""}${scrubText(inspect(error), error, on?.secrets ?? [])}\n`);
        }
        catch {
        }
        exit(1);
    });
}
function processHandler(error, origin) {
    onUncaught(error, origin);
}
