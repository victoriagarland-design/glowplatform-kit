import type { Logger } from "pino";
import type { PoolConfig } from "pg";
import type { FileStore } from "../files/index.js";
export type Env = Readonly<Record<string, string | undefined>>;
export interface HostContext {
    appId: string;
    release: string;
    env: Env;
}
/** Headers as Node gives them (lower-cased names). */
export type RequestHeaders = Readonly<Record<string, string | string[] | undefined>>;
/** Which internal caller a request claims to be. */
export type ServiceCaller = 
/** The per-minute job tick (#8): Cloud Scheduler on gcp, any cron on local. */
"tick"
/** A Pub/Sub push delivery (#10): Shopify webhooks over pubsub://. */
 | "push";
/**
 * `unavailable`: the caller could not be checked (the keys to check it with could not be fetched),
 * which the door answers 503, so the caller retries, rather than 401.
 */
export type ServiceAuthResult = {
    ok: true;
    principal: string;
} | {
    ok: false;
    reason: string;
    unavailable?: boolean;
};
export interface HostAdapter {
    /** `local` or `gcp`; reported in /health. */
    readonly name: string;
    /** Env this adapter needs on top of the core's and the App's. Missing ones show in /health. */
    readonly requiredEnv: readonly string[];
    /** The root logger. The Kit derives every request logger from it. */
    createLogger(ctx: HostContext): Logger;
    /** Extra bindings for a request's child logger (e.g. the Cloud Trace id). */
    requestLogBindings(headers: RequestHeaders, ctx: HostContext): Record<string, unknown>;
    /**
     * How to log in to Postgres. The core passes DATABASE_URL, the pool sizing and
     * `-c role=` itself; the adapter adds only the password and TLS. Throwing here
     * does not stop the App: the error is reported by /health as the db status.
     */
    databaseConfig(ctx: HostContext): Promise<Partial<PoolConfig>>;
    /**
     * The env `verifyServiceRequest` needs to accept `caller`. A process that
     * serves that caller (JOBS_MODE=tick for "tick") refuses to start when one
     * is unset or blank, rather than starting and refusing every request.
     */
    serviceEnv?(caller: ServiceCaller): readonly string[];
    /** Authenticate an internal caller (tick or push). */
    verifyServiceRequest(caller: ServiceCaller, headers: RequestHeaders, ctx: HostContext): Promise<ServiceAuthResult>;
    /** The App's file store. Called lazily, the first time a module needs files. */
    createFileStore(ctx: HostContext): FileStore;
}
/**
 * Thrown by a stubbed part of an adapter. `ticket` names the work that will build it; it is kept on the
 * error for the Platform's own logs, and left out of the message, which an App's developer reads.
 */
export declare class NotImplementedYetError extends Error {
    readonly ticket: string;
    constructor(what: string, ticket: string);
}
