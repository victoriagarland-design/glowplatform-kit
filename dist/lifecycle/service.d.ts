import type { Logger } from "pino";
import type { ShopifyAuth } from "../auth/service.js";
import type { ShopGrant } from "../auth/grant.js";
import type { ShopTokenInfo, TokenStamp } from "../auth/store.js";
import type { ActionSet } from "../compat/actions.js";
import type { Engine } from "../compat/engine.js";
import type { Schema } from "../compat/schema.js";
import type { Runner } from "../compat/tx.js";
import type { Queryable } from "../db/database.js";
import type { Env } from "../host/types.js";
import type { WebhookContext } from "../webhooks/types.js";
import { type InstallState } from "./state.js";
/** Advisory-lock class for the per-Shop lifecycle lock ("KLIF"), two-key form with hashtext(lower(domain)). */
export declare const LIFECYCLE_LOCK_CLASS = 1263290694;
/** The topic the Kit owns (an App's own handler for it is refused at boot). */
export declare const UNINSTALLED_TOPIC = "app/uninstalled";
/**
 * The Shop fields the install reads from the Admin API (GraphQL Admin `Shop`).
 * Plan fields are not here: they arrive with the first `shop/update` (REST
 * `plan_name`, `plan_display_name`) or the App's own sync.
 */
export declare const SHOP_QUERY = "{ shop { id name email contactEmail myshopifyDomain primaryDomain { host } currencyCode ianaTimezone shopOwnerName createdAt updatedAt } }";
/** Used when SHOP_QUERY is refused (an API version without a field): the fields no version lacks. */
export declare const SHOP_QUERY_MINIMAL = "{ shop { id name myshopifyDomain } }";
/** The lifecycle stopped because the Shop's token changed under it: the grant answers 401 so App Bridge retries. */
export declare class InstallInterruptedError extends Error {
    readonly grantStatus = 401;
    readonly code = "install_interrupted";
    constructor(shop: string, why: string);
}
export interface LifecycleDeps {
    schema: Schema;
    runner: Runner;
    engine: Engine;
    actions: ActionSet;
    /** compat's backend api: `api.internal.shopifyShop` writes the row when the App has no lifecycle action. */
    api: Record<string, any>;
    auth: () => ShopifyAuth;
    env: Env;
    logger: Logger;
    /**
     * Cancels the Shop's background jobs still waiting to run (kit#66), on the
     * runner, inside the uninstall's transaction. Set by buildServer when the
     * App has jobs.
     */
    cancelShopJobs?: (db: Pick<Queryable, "query">, shopId: string) => Promise<number>;
}
type UninstallOutcome = "uninstalled" | "recorded" | "already" | "stale" | "changed";
export declare const stampOf: (info: ShopTokenInfo) => TokenStamp;
/**
 * The probe's answer for the uninstall. "unreadable": the stored token cannot
 * be decrypted with KIT_TOKEN_KEYS (its key was removed), so nobody can use it;
 * it is forgotten like a dead one unless it was written after the event
 * (#15 review F3: an undecryptable token used to make every retry throw, so
 * app/uninstalled went dead and the token row stayed).
 */
export type Verdict = "live" | "dead" | "unreadable";
export declare function probe(auth: Pick<ShopifyAuth, "probeToken">, domain: string): Promise<Verdict>;
/**
 * A late app/uninstalled: the Shop reinstalled after it was triggered. A live
 * token written after Triggered-At is the reinstall's (with no Triggered-At, a
 * live token is trusted); an unreadable one counts only when written after it.
 */
export declare function isStale(verdict: Verdict, info: Pick<ShopTokenInfo, "updatedAt"> | null, triggered: number | null): boolean;
export declare class ShopLifecycle {
    #private;
    /** Whether the manifest's shopifyShop can carry the lifecycle: Shopify's ids, myshopifyDomain and state. */
    static supports(schema: Schema): boolean;
    constructor(deps: LifecycleDeps);
    /** The Shop's install state as the lifecycle reads it ("none" when it has no row). */
    state(domain: string): Promise<InstallState | "none">;
    /** The grant hook (src/auth/grant.ts). Bound, so it can be passed as is. */
    readonly onGrant: (grant: ShopGrant) => Promise<void>;
    /** The Kit's app/uninstalled handler body. Throws (so the delivery retries) when Shopify or the database cannot answer. */
    uninstalled(ctx: Pick<WebhookContext, "shop" | "payload" | "triggeredAt" | "logger">): Promise<UninstallOutcome>;
}
export {};
