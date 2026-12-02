import type { Logger } from "pino";
import type { FileStore } from "../files/index.js";
import type { Env } from "../host/types.js";
import { type Principal } from "../tenancy/index.js";
import type { ActionSet } from "./actions.js";
import { Grants, type GadgetPermissions } from "./permissions.js";
import { type GadgetRecord } from "./client/records.js";
import type { RpcRequest, RpcSuccess } from "./client/wire.js";
import { type ShimHost } from "./context.js";
import { type ReadContext } from "./read.js";
import type { ModelMeta, Schema } from "./schema.js";
import type { Runner } from "./tx.js";
import { type ValueHooks } from "./values.js";
import { type UploadHooks, type WriteContext } from "./write.js";
export declare const DEFAULT_ACTION_TIMEOUT_MS = 180000;
/** The role name Gadget's errors use for an authenticated Shop's browser session. */
export declare const SHOP_ROLE = "shopify-app-users";
/** The sync seam (#13). `principal`: the caller's (absent: the backend's own, internal). */
export type SyncHook = (kind: "run" | "abort" | "global", params: Record<string, unknown>, record?: GadgetRecord, principal?: Principal) => Promise<unknown>;
export type ConnectionsFactory = (principal: Principal) => Record<string, any>;
export interface EngineOptions {
    schema: Schema;
    runner: Runner;
    actions: ActionSet;
    logger: Logger;
    env: Env;
    currentAppUrl: string | undefined;
    hooks?: ValueHooks;
    files?: () => FileStore;
    uploads?: UploadHooks;
    connections?: ConnectionsFactory;
    sync?: SyncHook;
    /** The App's `accessControl/permissions.gadget.ts` export, applied to Shop calls (permissions.ts). None: every Shop call is refused. */
    permissions?: GadgetPermissions;
}
type Params = Record<string, unknown>;
export declare class Engine implements ShimHost {
    #private;
    readonly options: EngineOptions;
    readonly grants: Grants;
    constructor(options: EngineOptions);
    /** Wire the backend api in (it is built over this engine, so after construction). */
    attachApi(api: () => Record<string, any>): void;
    api(): Record<string, any>;
    logger(): Logger;
    model(name: string): ModelMeta | undefined;
    ctx(principal: Principal): WriteContext;
    handle(request: RpcRequest, caller: Principal): Promise<RpcSuccess>;
    /**
     * Refuse `caller` for global action `action` exactly as the `globalAction`
     * op would (the grant first, then an unknown action), without running it:
     * the `/_kit/rpc` enqueue op checks this before it writes the job.
     */
    checkGlobalAction(action: string, caller: Principal): void;
    runModelAction(model: ModelMeta, action: string, id: unknown, rawParams: Params, principal: Principal, select: unknown): Promise<unknown>;
    /** The bytes of a file param, for `readUploadedFile` (files.ts readFileParam). */
    readFile(file: unknown, principal: Principal): Promise<Buffer>;
    runGlobalAction(action: string, params: Params, principal: Principal): Promise<unknown>;
    save(record: GadgetRecord, principal: Principal): Promise<void>;
    deleteRecord(record: GadgetRecord, principal: Principal): Promise<void>;
    sync(kind: "run" | "abort" | "global", params: Record<string, unknown>, record?: GadgetRecord, principal?: Principal): Promise<unknown>;
}
/**
 * Model action params as Gadget passes them to run(): the model's fields under
 * `params[<model>]`, anything else (custom params) top-level, plus `id`.
 * Callers pass either shape (`{ title }` or `{ product: { title } }`).
 *
 * A flat `id` is the record being acted on, never a field: it is dropped here
 * and only the `id` argument (update, delete, custom actions) sets `out.id`.
 * So a public create cannot choose its record's id through a flat `id`; under
 * the model key it reaches the record only in a model whose ids are Shopify's
 * (externalId, applyModelParams), never in one the Kit numbers. api.internal's
 * create reads the caller's id itself (#internalWrite), as Gadget's Internal
 * API does.
 */
export declare function normaliseParams(model: ModelMeta, raw: Params, id: string | undefined): Params;
/**
 * `applyParams(params, record)`: copy the model's field params onto the record.
 *
 * A belongsTo param (`shop: { _link: "81001" }`) also sets the record's foreign
 * key (`record.shopId`), as Gadget does at this point, so the rest of `run()`
 * (a plan-limit check that reads `record.shopId`) sees the linked id before
 * `save`. When the write names both the relation and its key, the relation
 * wins, as it does on the write path (write.ts).
 *
 * For a Shop principal, a link (or a flat key) that points the row at another
 * Shop, or clears it, is refused here, with the error `save` would raise, so
 * the check does not wait for the write. Only the model's own Shop column is
 * checked: a link through a parent (`via` scope) is held to the Shop by the
 * write path, which looks the parent up under the caller's scope.
 */
export declare function applyModelParams(model: ModelMeta, params: Params, record: GadgetRecord, principal?: Principal, verb?: string): void;
/**
 * `connections` until Shopify auth (#9) wires the real one in through
 * `EngineOptions.connections`. Shaped like Gadget's so the follow-up only
 * fills in `forShopId` / `current` (wrapping #9's `auth.service.getAccessToken`
 * and `auth.service.graphql`).
 */
export declare function connectionsStub(principal: Principal): Record<string, any>;
/** The shop column a scoped model's rows carry, for preventCrossShopDataAccess. */
export declare function shopFieldOf(model: ModelMeta): {
    key: string;
    field: string;
} | null;
export type { ReadContext };
