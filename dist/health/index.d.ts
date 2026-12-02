import type { KitModule } from "../app/types.js";
import { DB_UNREACHABLE } from "./log-limit.js";
import type { HealthCheckResult } from "./registry.js";
export { CHECK_FAILED, CHECK_TIMED_OUT, HEALTH_SLOTS, HealthRegistry, type HealthCheck, type HealthCheckContext, type HealthCheckResult, type HealthSlot, } from "./registry.js";
export { HEALTH_STATEMENT_TIMEOUT_MS } from "./session.js";
export { injectMountMarker, mountWatcherScript, type MountMarkerOptions } from "./mount-marker.js";
export { markMounted, markMountFailed, MOUNT_ATTRIBUTE, MOUNT_CHECK_TIMEOUT_MS, MOUNT_FAILED_ATTRIBUTE, MOUNT_SELECTOR, type MountSignal, } from "../mount/index.js";
export declare const KIT_VERSION: string;
/** Time allowed for the db ping and for each registered check. */
export declare const HEALTH_TIMEOUT_MS = 3000;
/** How long a /health result is served without a new run (env HEALTH_CACHE_MS; 0 = no cache). */
export declare const HEALTH_CACHE_DEFAULT_MS = 5000;
/** Past this age a cached result is not served while refreshing; the request waits for the run. */
export declare const HEALTH_STALE_LIMIT_MS = 30000;
/**
 * What a public /health says when the database ping fails. The cause (a host
 * name, a role, a TLS detail) goes to the log only: /health is unauthenticated.
 */
export { DB_UNREACHABLE };
export interface HealthPayload {
    ok: boolean;
    app: string;
    release: string;
    kit: {
        version: string;
    };
    adapter: string;
    db: {
        ok: boolean;
        latencyMs: number;
        error?: string;
    };
    env: {
        missingRequired: string[];
    };
    checks: Record<string, HealthCheckResult>;
    timestamp: string;
}
export interface LivezPayload {
    ok: true;
    app: string;
    release: string;
}
export declare function healthModule(opts: {
    adapterName: string;
    requiredEnv: readonly string[];
}): KitModule;
