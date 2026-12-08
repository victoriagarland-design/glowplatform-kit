import type { Env } from "../host/types.js";
/** Env the core cannot work without. */
export declare const CORE_REQUIRED_ENV: readonly ["DATABASE_URL"];
/** Every variable the core reads, for the README and for `glow-kit check-portability`. */
export declare const CORE_ENV: {
    readonly PORT: "Port to listen on (default 3000).";
    readonly HOST: "Interface to bind (default 0.0.0.0).";
    readonly GLOW_ADAPTER: "Host adapter: local (default) or gcp. Read only by `glow-kit start`.";
    readonly KIT_EGRESS_CHECK: "gcp adapter: comma-separated host[:port] that `glow-kit start` and `worker` connect to before the App starts, so a new instance's slow first outbound connections (Direct VPC egress) delay the startup probe, not a request (default shopify.com:443; off skips the wait).";
    readonly KIT_EGRESS_WAIT_MS: "gcp adapter: the longest that wait lasts before the App starts anyway, logged as a warning (default 60000, at most 90000 so it stays inside the tightest startup-probe budget, platform-api's ~120 s).";
    readonly GLOW_RELEASE: "The release id (the git SHA in production). Reported by /livez, /health and the admin mount marker.";
    readonly DATABASE_URL: "The App's one Postgres connection string.";
    readonly DB_POOL_MAX: "Pool size per process (default 5). min = max.";
    readonly DB_ROLE: "If set, sent at connect as `options=-c role=<DB_ROLE>`.";
    readonly LOG_LEVEL: "pino level (default info).";
    readonly GLOW_ENV: "Which environment this is: production, dev or preview (unset: not declared). A production service that also sets JOBS_SCHEDULES=off reports /health scheduleFreshness as failing.";
    readonly GLOW_APP_URL: "The App's public base URL; `currentAppUrl` in action and route contexts (unset: undefined).";
    readonly GLOW_DEV_ENVIRONMENT: "Set by the Platform in a Dev Environment: its env id. `glow-kit seed` runs only where it is set, and the webhook doors mount only the HTTPS door.";
    readonly GLOW_APP_ID: "The App's Platform id (3 to 20 lower-case letters or digits, starting with a letter). The start-up webhook topic check requires the delivery topic to be <Platform id>-shopify-<suffix>; unset, it reads the id from the Cloud Run service name a-<id> (K_SERVICE), and with neither it skips the check.";
};
export declare const DEFAULT_RELEASE = "dev";
export declare function releaseOf(env: Env): string;
export declare const GLOW_ENVS: readonly ["production", "dev", "preview"];
export type GlowEnv = (typeof GLOW_ENVS)[number];
/** GLOW_ENV, or undefined when the deploy does not declare one. Anything else is a configuration error. */
export declare function glowEnvOf(env: Env): GlowEnv | undefined;
/**
 * The Dev Environment this process runs in (GLOW_DEV_ENVIRONMENT, glow-platform#717),
 * or undefined when it runs anywhere else. A value that is not an id is a
 * configuration error, as is one beside GLOW_ENV=production: a Dev Environment
 * runs on the Dev App's env, never production's.
 */
export declare function devEnvironmentOf(env: Env): string | undefined;
export declare function missingEnv(env: Env, names: Iterable<string>): string[];
export declare function intFromEnv(env: Env, name: string, fallback: number, { min, max }?: {
    max?: number | undefined;
    min?: number | undefined;
}): number;
