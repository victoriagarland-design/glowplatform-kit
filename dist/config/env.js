export const CORE_REQUIRED_ENV = ["DATABASE_URL"];
export const CORE_ENV = {
    PORT: "Port to listen on (default 3000).",
    HOST: "Interface to bind (default 0.0.0.0).",
    GLOW_ADAPTER: "Host adapter: local (default) or gcp. Read only by `glow-kit start`.",
    KIT_EGRESS_CHECK: "gcp adapter: comma-separated host[:port] that `glow-kit start` and `worker` connect to before the App starts, so a new instance's slow first outbound connections (Direct VPC egress) delay the startup probe, not a request (default shopify.com:443; off skips the wait).",
    KIT_EGRESS_WAIT_MS: "gcp adapter: the longest that wait lasts before the App starts anyway, logged as a warning (default 60000, at most 90000 so it stays inside the tightest startup-probe budget, platform-api's ~120 s).",
    GLOW_RELEASE: "The release id (the git SHA in production). Reported by /livez, /health and the admin mount marker.",
    DATABASE_URL: "The App's one Postgres connection string.",
    DB_POOL_MAX: "Pool size per process (default 5). min = max.",
    DB_ROLE: "If set, sent at connect as `options=-c role=<DB_ROLE>`.",
    LOG_LEVEL: "pino level (default info).",
    GLOW_ENV: "Which environment this is: production, dev or preview (unset: not declared). A production service that also sets JOBS_SCHEDULES=off reports /health scheduleFreshness as failing.",
    GLOW_APP_URL: "The App's public base URL; `currentAppUrl` in action and route contexts (unset: undefined).",
    GLOW_DEV_ENVIRONMENT: "Set by the Platform in a Dev Environment: its env id. `glow-kit seed` runs only where it is set, and the webhook doors mount only the HTTPS door.",
    GLOW_APP_ID: "The App's Platform id (3 to 20 lower-case letters or digits, starting with a letter). The start-up webhook topic check requires the delivery topic to be <Platform id>-shopify-<suffix>; unset, it reads the id from the Cloud Run service name a-<id> (K_SERVICE), and with neither it skips the check.",
};
export const DEFAULT_RELEASE = "dev";
export function releaseOf(env) {
    return env.GLOW_RELEASE?.trim() || DEFAULT_RELEASE;
}
export const GLOW_ENVS = ["production", "dev", "preview"];
export function glowEnvOf(env) {
    const raw = env.GLOW_ENV?.trim();
    if (!raw)
        return undefined;
    if (!GLOW_ENVS.includes(raw))
        throw new Error(`GLOW_ENV=${JSON.stringify(raw)} is not one of ${GLOW_ENVS.join(", ")}`);
    return raw;
}
const DEV_ENVIRONMENT_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
export function devEnvironmentOf(env) {
    const raw = env.GLOW_DEV_ENVIRONMENT?.trim();
    if (!raw)
        return undefined;
    if (!DEV_ENVIRONMENT_ID.test(raw))
        throw new Error(`GLOW_DEV_ENVIRONMENT=${JSON.stringify(raw)} is not a Dev Environment id (lower-case letters, digits and dashes)`);
    if (glowEnvOf(env) === "production")
        throw new Error("GLOW_DEV_ENVIRONMENT is set beside GLOW_ENV=production: a Dev Environment never runs as production");
    return raw;
}
export function missingEnv(env, names) {
    const missing = new Set();
    for (const name of names)
        if (!env[name]?.trim())
            missing.add(name);
    return [...missing].sort();
}
export function intFromEnv(env, name, fallback, { min = 1, max = 1000 } = {}) {
    const raw = env[name]?.trim();
    if (!raw)
        return fallback;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < min || n > max) {
        throw new Error(`${name} must be an integer between ${min} and ${max}, got ${JSON.stringify(raw)}`);
    }
    return n;
}
