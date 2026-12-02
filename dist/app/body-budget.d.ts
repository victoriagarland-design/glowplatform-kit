import type { FastifyInstance, FastifyRequest } from "fastify";
export declare const BODY_BUDGET_BYTES: number;
export declare const BODY_BUDGET_RETRY_AFTER_SECONDS = 1;
export declare function bodyCost(request: FastifyRequest): number;
export interface BodyBudget {
    /** Bytes reserved by bodies being read or handled right now. */
    held(): number;
}
/** Adds the budget to every route registered after it (call before the modules mount). */
export declare function installBodyBudget(fastify: FastifyInstance, budgetBytes?: number): BodyBudget;
