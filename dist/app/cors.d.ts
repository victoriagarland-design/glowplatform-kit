import type { FastifyReply, FastifyRequest } from "fastify";
import type { CorsOptions } from "./types.js";
/** onRequest hook for the route itself (actual requests). */
export declare function corsHook(opts: CorsOptions): (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
/** Handler for the OPTIONS preflight on the same path. */
export declare function preflightHandler(opts: CorsOptions, routeMethods: string[]): (request: FastifyRequest, reply: FastifyReply) => Promise<never>;
