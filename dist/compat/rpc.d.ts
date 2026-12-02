import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ResolveShop } from "../tenancy/index.js";
import { type RpcRequest } from "./client/wire.js";
import type { Engine } from "./engine.js";
/** How often a waiting `jobResult` reads the job's row. */
export declare const JOB_POLL_MS = 250;
/** The jobs service as `/_kit/rpc` uses it (buildServer wires it over `Jobs`). */
export interface RpcJobs {
    /** Write the job for this Shop (JobData.shop) on the App's default queue. */
    enqueue(shopId: string, action: string, params: Record<string, unknown>, options: {
        retries?: number;
    }): Promise<{
        id: string;
    }>;
    /** The Shop's job, or null for any job that is not this Shop's browser job. */
    read(shopId: string, id: string): Promise<{
        state: string;
        output: unknown;
    } | null>;
    /** Start due jobs now (Jobs.kick); never rejects. */
    kick(): Promise<void> | void;
}
/** Runs before the body is read and before `resolveShop` on every `/_kit/rpc` request: #9's `requireSessionToken`, which sets `request.shopifySession` or answers 401. It sees headers only. */
export type RpcPreHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
/**
 * The largest `/_kit/rpc` body (glow-kit#99). It was 32 MiB for `{ base64 }`
 * file fields; files now go up directly (#14), so a body is JSON operations.
 */
export declare const RPC_BODY_LIMIT: number;
export declare function mountRpc(fastify: FastifyInstance, engine: Engine, resolveShop: ResolveShop, options?: {
    preHandler?: RpcPreHandler;
    jobs?: RpcJobs;
}): void;
/** Nesting allowed anywhere in a request body: above the select and filter limits (read.ts), so those answer first, and far below what would exhaust the stack in any walker. */
export declare const MAX_BODY_DEPTH = 128;
/** The enqueue op's request: a global action, object params, and no option but `retries`. */
export declare function parseEnqueue(b: Record<string, unknown>): Extract<RpcRequest, {
    op: "enqueue";
}>;
