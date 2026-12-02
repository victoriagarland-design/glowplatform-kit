import type { KitModule } from "../app/types.js";
import { type GuardContext } from "./guard.js";
import type { BillingOptions } from "./plans.js";
declare const GUARDED: unique symbol;
interface GuardableAuth {
    graphql: (shop: string, query: string, variables?: Record<string, unknown>, opts?: Record<string, unknown>) => Promise<unknown>;
    client?: {
        fetch: (url: string, init: RequestInit) => Promise<Response>;
    };
    [GUARDED]?: GuardContext;
}
/** Wrap one ShopifyAuth instance (idempotent: a second call updates the declaration). */
export declare function guardShopifyAuth(auth: GuardableAuth, ctx: GuardContext): void;
export declare function billingModule(billing: BillingOptions | undefined): KitModule;
export {};
