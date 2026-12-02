import type { ShopifyAuthModule } from "../auth/module.js";
import type { KitModule } from "../app/types.js";
import type { WebhookHandlerSpec } from "../webhooks/types.js";
import { type ShopLifecycle } from "./service.js";
/** The server's lifecycle, for tests and diagnostics. */
export declare function lifecycleFor(api: object): ShopLifecycle | undefined;
/** The Kit's handler for app/uninstalled. defineApp merges it into every App's webhooks. */
export declare function lifecycleHandlers(): Record<string, WebhookHandlerSpec>;
export interface LifecycleModuleOptions {
    /** Built by buildServer when compat has shopifyShop and shopifyAuth. */
    lifecycle?: ShopLifecycle | undefined;
    /** compat's shopifyAuth: the grant hook is set on it. */
    authModule?: Partial<Pick<ShopifyAuthModule, "onGrant">> | undefined;
    /** Whether the App declares webhooks (else app/uninstalled never arrives). */
    webhooks: boolean;
}
/** Registers after the App's modules, so the shopifyAuth module has decorated the server. */
export declare function lifecycleModule(opts: LifecycleModuleOptions): KitModule;
