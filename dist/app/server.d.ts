import { type FastifyInstance } from "fastify";
import type { Logger } from "pino";
import { type Database } from "../db/database.js";
import type { Env, HostAdapter } from "../host/types.js";
import { Jobs } from "../jobs/jobs.js";
import type { JobsMode } from "../jobs/types.js";
import type { SyncService } from "../sync/service.js";
import type { AppDefinition, KitApi } from "./types.js";
export interface BuiltServer {
    fastify: FastifyInstance;
    api: KitApi;
    logger: Logger;
    db: Database;
    jobs: Jobs;
    release: string;
    /** Declared-model sync (#13), when the App declares `sync`. */
    sync?: SyncService | undefined;
}
export interface BuildOptions {
    /** Overrides JOBS_MODE (`glow-kit worker` passes "worker"). */
    jobsMode?: JobsMode;
    /** Bytes of request bodies the process reads at once (glow-kit#99); default `BODY_BUDGET_BYTES`. For tests. */
    bodyBudgetBytes?: number;
}
/**
 * The longest a client may take to send one whole request, headers and body
 * (glow-kit#99; Fastify's default is no limit, so a slow sender held its
 * connection and its buffered body for ever). The answer is not bounded by
 * it: a long action still answers. Node's own headersTimeout (60 s) may not
 * exceed it. There is no idle connectionTimeout, because it would also cut an
 * action that is silently working; Cloud Run's request timeout bounds that.
 */
export declare const REQUEST_TIMEOUT_MS = 60000;
/**
 * The Pub/Sub door needs the adapter's push credentials, but only where it is
 * the door this process mounts (a worker mounts none): the one `selectDoors`
 * picks for this GLOW_ENV, not any door the App declares. An App that delivers
 * over HTTPS in production (a prod twin with no Shopify app yet) starts without
 * KIT_PUSH_* there, while dev's Pub/Sub delivery still refuses without them.
 *
 * One exception, on the local adapter only (the adapter in use, `host.name`,
 * never a missing variable): an App that declares no `webhooks.delivery` at
 * all mounts every door by default, so a ported App run on a laptop would need
 * a dummy KIT_SERVICE_SECRET just to start. There it starts, and the returned
 * warning says the Pub/Sub door refuses every push (the local adapter accepts
 * no internal caller without the secret). The gcp adapter, and any App that
 * declares a Pub/Sub delivery for this environment, still refuse to start.
 */
export declare function assertPushCredentials(app: Pick<AppDefinition, "id" | "webhooks">, host: Pick<HostAdapter, "name" | "serviceEnv">, env: Env, jobsMode: JobsMode): string | undefined;
export declare function buildServer(app: AppDefinition, host: HostAdapter, env: Env, opts?: BuildOptions): Promise<BuiltServer>;
