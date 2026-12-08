import type { Logger } from "pino";
import type { Manifest } from "../codegen/types.js";
import type { Database } from "../db/database.js";
import type { FileStore } from "../files/index.js";
import type { Env } from "../host/types.js";
import type { ShopifyAuthModule } from "../auth/module.js";
import { type Principal, type ResolveShop } from "../tenancy/index.js";
import { type ActionSet } from "./actions.js";
import { type EnqueueHook } from "./api.js";
import { Engine, type ConnectionsFactory, type SyncHook } from "./engine.js";
import { Schema } from "./schema.js";
import type { RpcPreHandler } from "./rpc.js";
import { type ShopConcurrencyOptions } from "./shop-slots.js";
import { type ShopLookup } from "./shopify.js";
import { Runner } from "./tx.js";
import type { StoredFile } from "./values.js";
import { type UploadHooks } from "./files.js";
import type { GadgetPermissions } from "./permissions.js";
export interface CompatOptions {
    /** The manifest port-schema wrote (`db/manifest.ts`). */
    manifest: Manifest;
    /** Gadget's `api` folder holding `models/*\/actions/*` and `actions/*`, relative to the App root (default "api"; null for none). */
    actionsDir?: string | null;
    /** Action modules keyed by their path in that folder (`models/x/actions/create.ts`), for bundled Apps. */
    actions?: Record<string, unknown>;
    /**
     * #9's Shopify auth module (`shopifyAuth()` from `…/auth`; put it in the
     * App's `modules` too). It wires the three pieces below: `rpcPreHandler` is
     * its `requireSessionToken`, `resolveShop` is
     * `shopFromVerifiedSession(shops.idOf)` (myshopifyDomain → shopifyShop id),
     * and `connections` is `shopifyConnections` over its `getAccessToken` /
     * `graphql`. Any of the three passed explicitly wins.
     */
    shopifyAuth?: Pick<ShopifyAuthModule, "requireSessionToken" | "service">;
    /**
     * Which Shop a `/_kit/rpc` request speaks for. #9 wires its verified session
     * in (see tenancy's `shopFromVerifiedSession`). Default: refuse every request.
     */
    resolveShop?: ResolveShop;
    /**
     * Runs ahead of `resolveShop` on `/_kit/rpc`: #9's `auth.requireSessionToken`,
     * which verifies the session token and sets `request.shopifySession` (or answers 401).
     * It runs before the body is read (glow-kit#99), so it sees headers only.
     */
    rpcPreHandler?: RpcPreHandler;
    /** `connections` in action contexts (default: a stub until #9; see engine.ts `connectionsStub`). */
    connections?: ConnectionsFactory;
    /** `api.enqueue` (#8). */
    enqueue?: EnqueueHook;
    /** shopifySync / abortSync / globalShopifySync (#13). */
    sync?: SyncHook;
    /** The models `defineApp({ sync })` declares: `connections.shopify.enabledModels` (#13). */
    syncModels?: readonly string[];
    /**
     * A file field's `url`. Default, when the App has a file store: the public
     * URL for a public field, a 5-minute signed download otherwise (see files.ts).
     */
    fileUrl?: (file: StoredFile, at: {
        model: string;
        field: string;
    }) => string | null | Promise<string | null>;
    /** Direct uploads. Default, when the App has a file store: staged under `_uploads/` (see files.ts). */
    uploads?: UploadHooks;
    /** Largest file `api.getDirectUploadToken()`'s URL accepts with the default uploads (default 50 MiB). */
    directUploadMaxBytes?: number;
    /**
     * The App's Gadget permissions (`accessControl/permissions.gadget.ts`'s
     * `permissions` export), applied to `/_kit/rpc` calls: a model read, model
     * action or global action the `shopify-app-users` role is not granted is
     * refused. Default: none granted, every browser call refused. See permissions.ts.
     */
    permissions?: GadgetPermissions;
    /** Override the 8 s commit limit (tests only). */
    maxTransactionMs?: number;
    /**
     * The per-Shop share of the database pool for `/_kit/rpc` calls (README,
     * "One Shop's share of the pool"). Default: a Shop may always hold half of
     * DB_POOL_MAX connections (at least 1), and borrow up to the pool less one
     * while no other Shop is busy, with up to 32 calls queued for 5 s.
     * `{ max: slots }` keeps a Shop to its share even when it is alone.
     * `false` turns the cap off (an App with one Shop gains nothing from it).
     */
    shopConcurrency?: ShopConcurrencyOptions | false;
}
export interface Compat {
    api: Record<string, any>;
    engine: Engine;
    runner: Runner;
    schema: Schema;
    actions: ActionSet;
    resolveShop: ResolveShop;
    rpcPreHandler: RpcPreHandler | undefined;
    /** The action context's `connections` for a principal (routes get INTERNAL's). */
    connectionsFor(principal: Principal): Record<string, any>;
    /** shopifyShop id ↔ myshopifyDomain, when the manifest has shopifyShop. */
    shops: ShopLookup | undefined;
}
/** `currentAppUrl`: GLOW_APP_URL with a trailing slash (Gadget's shape), or undefined. */
export declare function currentAppUrlOf(env: Env): string | undefined;
export declare function createCompat(options: CompatOptions, deps: {
    root: string;
    env: Env;
    db: Database;
    logger: Logger;
    files?: () => FileStore;
}): Promise<Compat>;
export { mountRpc } from "./rpc.js";
export { shopifyConnections, shopLookup, ShopifyGraphqlError } from "./shopify.js";
export type { ShopLookup, ShopifyClient, ShopifyConnectionsOptions, ShopTokenStatus } from "./shopify.js";
export type { RpcPreHandler, RpcJobs } from "./rpc.js";
export { JOB_POLL_MS, parseEnqueue, SHOP_QUEUED_JOBS_MAX } from "./rpc.js";
export { Engine, connectionsStub, normaliseParams, SHOP_ROLE, DEFAULT_ACTION_TIMEOUT_MS } from "./engine.js";
export type { ConnectionsFactory, SyncHook, EngineOptions } from "./engine.js";
export { createBackendApi, inProcessTransport } from "./api.js";
export type { EnqueueHook, EnqueueOptions, BackendApiOptions } from "./api.js";
export { Runner, MAX_TRANSACTION_MS } from "./tx.js";
export { ShopSlots, defaultShopSlots, SHOP_QUEUE_DEFAULT } from "./shop-slots.js";
export type { ShopConcurrencyOptions } from "./shop-slots.js";
export { Schema } from "./schema.js";
export { loadActions, actionSet } from "./actions.js";
export type { ActionModule, ActionOptions, ActionSet } from "./actions.js";
export { KitApiError, errors } from "./errors.js";
export { Grants, SHOP_SESSION_ROLE } from "./permissions.js";
export type { GadgetPermissions, GadgetRole } from "./permissions.js";
export { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "./read.js";
export type { StoredFile } from "./values.js";
export type { DirectUploadToken, StagedUpload, UploadHooks } from "./files.js";
export { DEFAULT_DIRECT_UPLOAD_MAX_BYTES } from "./files.js";
