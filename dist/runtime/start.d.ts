import type { AppDefinition, KitApi } from "../app/types.js";
import type { Env, HostAdapter } from "../host/types.js";
import { type Jobs } from "../jobs/jobs.js";
export declare const ADAPTER_NAMES: string[];
export declare function pickAdapter(name: string | undefined): HostAdapter;
export declare const DEFAULT_ENTRIES: string[];
/** The App module's file: `entry`, or the first of DEFAULT_ENTRIES that exists in `cwd`. */
export declare function appModulePath(entry: string | undefined, cwd?: string): string;
/** Find and import the App module; its default export must come from defineApp. */
export declare function loadAppModule(entry: string | undefined, cwd?: string): Promise<AppDefinition>;
/**
 * The interface to bind: GLOW_BIND_HOST when set, else HOST, else 0.0.0.0.
 * The Shopify CLI (`shopify app dev`) sets HOST to the App's public URL, which
 * is not an interface and makes listen fail with getaddrinfo ENOTFOUND, so a
 * HOST that looks like a URL (contains "://") is ignored. GLOW_BIND_HOST is
 * taken as given: it is the explicit way to say where to bind.
 */
export declare function bindHostFromEnv(env: Env): string;
export interface StartOptions {
    /** The App, or the path of its module (default: app.js / app.mjs / app.ts / dist/app.js in cwd). */
    app?: AppDefinition | string;
    /** Default: env.GLOW_ADAPTER, else `local`. */
    adapter?: string;
    env?: Env;
    /** Default: env.PORT, else 3000. 0 picks a free port. */
    port?: number;
    /** Default: env.GLOW_BIND_HOST, else env.HOST (unless it is a URL), else 0.0.0.0. */
    host?: string;
}
export interface RunningApp {
    app: AppDefinition;
    adapter: string;
    release: string;
    /** Base URL, e.g. http://127.0.0.1:43123 */
    url: string;
    port: number;
    /** The App's public `api` (a placeholder until #6). */
    api: KitApi;
    close(): Promise<void>;
}
export declare function startApp(opts?: StartOptions): Promise<RunningApp>;
export interface RunningWorker {
    app: AppDefinition;
    adapter: string;
    release: string;
    api: KitApi;
    jobs: Jobs;
    close(): Promise<void>;
}
/**
 * `glow-kit worker`: the App with JOBS_MODE=worker and no HTTP listener (a
 * Cloud Run worker pool). The same server is built, so modules, the api and
 * the database are exactly those of `start`; it just never listens.
 */
export declare function startWorker(opts?: Omit<StartOptions, "port" | "host">): Promise<RunningWorker>;
