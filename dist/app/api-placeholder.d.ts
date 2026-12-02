import type { EnqueueOptions, EnqueueResult, EnqueueTarget } from "../jobs/types.js";
import type { KitApi } from "./types.js";
/**
 * Stand-in for the Gadget-shaped `api` until the compat module lands (#6).
 * Any model or action access (`api.shopifyShop`, `api.internal.x`) throws an
 * error that says so, rather than failing later with "cannot read properties
 * of undefined". It is safe to pass around, await, log and JSON-serialise.
 *
 * `api.enqueue` works when the jobs service is passed in (#8), taking an action
 * name or `{ kind, action }` in place of Gadget's `api.someAction` reference.
 */
export declare function placeholderApi(opts?: {
    enqueue?: PlaceholderEnqueue;
}): KitApi;
export type PlaceholderEnqueue = (target: string | EnqueueTarget, params?: Record<string, unknown>, options?: EnqueueOptions) => Promise<EnqueueResult>;
