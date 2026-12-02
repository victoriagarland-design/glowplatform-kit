import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gcpAdapter } from "../adapters/gcp/index.js";
import { localAdapter } from "../adapters/local/index.js";
import { isAppDefinition } from "../app/define.js";
import { buildServer } from "../app/server.js";
import { intFromEnv } from "../config/env.js";
import { jobsModeFromEnv } from "../jobs/jobs.js";
import { egressWaitForStart, logEgressWait } from "./egress.js";
const ADAPTERS = { local: localAdapter, gcp: gcpAdapter };
export const ADAPTER_NAMES = Object.keys(ADAPTERS);
export function pickAdapter(name) {
    const key = (name ?? "local").trim() || "local";
    const adapter = ADAPTERS[key];
    if (!adapter)
        throw new Error(`GLOW_ADAPTER=${JSON.stringify(key)} is not one of ${ADAPTER_NAMES.join(", ")}`);
    return adapter;
}
export const DEFAULT_ENTRIES = ["app.js", "app.mjs", "app.ts", "dist/app.js"];
export function appModulePath(entry, cwd = process.cwd()) {
    const candidates = entry ? [entry] : DEFAULT_ENTRIES;
    const file = candidates.map((c) => path.resolve(cwd, c)).find((f) => existsSync(f));
    if (!file)
        throw new Error(`no App module found (tried ${candidates.join(", ")} in ${cwd})`);
    return file;
}
export async function loadAppModule(entry, cwd = process.cwd()) {
    const file = appModulePath(entry, cwd);
    const mod = await import(pathToFileURL(file).href);
    const app = mod.default ?? mod.app;
    if (!isAppDefinition(app))
        throw new Error(`${file} must export default defineApp({...})`);
    return app;
}
export function bindHostFromEnv(env) {
    const explicit = env.GLOW_BIND_HOST?.trim();
    if (explicit)
        return explicit;
    const host = env.HOST?.trim();
    return host && !host.includes("://") ? host : "0.0.0.0";
}
export async function startApp(opts = {}) {
    const env = opts.env ?? process.env;
    const app = isAppDefinition(opts.app) ? opts.app : await loadAppModule(opts.app);
    const adapter = pickAdapter(opts.adapter ?? env.GLOW_ADAPTER);
    if (jobsModeFromEnv(env) === "worker")
        throw new Error("JOBS_MODE=worker has no HTTP server: run `glow-kit worker` instead of `glow-kit start`");
    const egress = await egressWaitForStart(adapter.name, env);
    const server = await buildServer(app, adapter, env);
    logEgressWait(server.logger, egress);
    const port = opts.port ?? intFromEnv(env, "PORT", 3000, { min: 0, max: 65535 });
    const host = opts.host ?? bindHostFromEnv(env);
    try {
        await server.fastify.listen({ port, host });
    }
    catch (error) {
        await server.fastify.close().catch(() => { });
        throw error;
    }
    const address = server.fastify.server.address();
    const actualPort = typeof address === "object" && address ? address.port : port;
    const urlHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;
    server.logger.info({ adapter: adapter.name, port: actualPort }, `glow-kit: ${app.id} listening`);
    return {
        app,
        adapter: adapter.name,
        release: server.release,
        url: `http://${urlHost.includes(":") ? `[${urlHost}]` : urlHost}:${actualPort}`,
        port: actualPort,
        api: server.api,
        close: () => server.fastify.close(),
    };
}
export async function startWorker(opts = {}) {
    const env = opts.env ?? process.env;
    const app = isAppDefinition(opts.app) ? opts.app : await loadAppModule(opts.app);
    const adapter = pickAdapter(opts.adapter ?? env.GLOW_ADAPTER);
    const egress = await egressWaitForStart(adapter.name, env);
    const server = await buildServer(app, adapter, env, { jobsMode: "worker" });
    logEgressWait(server.logger, egress);
    try {
        await server.fastify.ready();
    }
    catch (error) {
        await server.fastify.close().catch(() => { });
        throw error;
    }
    server.logger.info({ adapter: adapter.name }, `glow-kit: ${app.id} worker running`);
    return {
        app,
        adapter: adapter.name,
        release: server.release,
        api: server.api,
        jobs: server.jobs,
        close: () => server.fastify.close(),
    };
}
