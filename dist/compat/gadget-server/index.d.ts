import type { ActionOptions as KitActionOptions } from "../actions.js";
import type { GadgetRecord } from "../client/records.js";
export declare function applyParams(params: Record<string, unknown>, record: GadgetRecord): void;
export declare function save(record: GadgetRecord): Promise<void>;
/**
 * The bytes of an uploaded file param, whichever way it arrived
 * (`{ base64 }` or `{ directUploadToken }`; from the backend also a stored
 * `{ key }`). Kit only: Gadget's action context has no such function (its
 * `params.<model>.<field>.url` is the portable read, and the Kit gives it
 * one too). Read before `save(record)`.
 */
export declare function readUploadedFile(file: unknown): Promise<Buffer>;
export declare function deleteRecord(record: GadgetRecord): Promise<void>;
/**
 * Gadget's guard for actions a Shop's browser session may call: a create
 * gets the caller's Shop; an update may not touch another Shop's record or
 * move one to another Shop. For the backend (internal) caller it does
 * nothing, as on Gadget. The engine re-checks the saved record's Shop after
 * run() whatever the action does.
 */
export declare function preventCrossShopDataAccess(params: Record<string, unknown>, record: GadgetRecord, options?: {
    shopBelongsToField?: string;
    enforceOnGlobalActions?: boolean;
}): Promise<void>;
export declare function shopifySync(params: Record<string, unknown>, record: GadgetRecord): Promise<unknown>;
export declare function abortSync(params: Record<string, unknown>, record: GadgetRecord): Promise<unknown>;
export declare function globalShopifySync(params: Record<string, unknown>): Promise<unknown>;
/** The running App's backend api (`import { api } from "gadget-server"`). */
export declare const api: Record<string, any>;
/** The running App's logger (`import { logger } from "gadget-server"`). */
export declare const logger: Record<string, any>;
export type ActionOptions = KitActionOptions;
export type ActionContext = Record<string, any> & {
    params: Record<string, any>;
    record: any;
    api: any;
    logger: any;
    connections: any;
    currentAppUrl: string | undefined;
    scope: Record<string, any>;
    signal: AbortSignal;
};
export type GlobalActionContext = Omit<ActionContext, "record">;
export type ActionRun = (context: ActionContext) => Promise<unknown> | unknown;
export type ActionOnSuccess = (context: ActionContext) => Promise<unknown> | unknown;
export type GlobalActionRun = (context: GlobalActionContext) => Promise<unknown> | unknown;
export type GlobalActionOnSuccess = GlobalActionRun;
declare global {
    type ActionRun = import("./index.js").ActionRun;
    type ActionOnSuccess = import("./index.js").ActionOnSuccess;
    type GlobalActionRun = import("./index.js").GlobalActionRun;
    type GlobalActionOnSuccess = import("./index.js").GlobalActionOnSuccess;
}
export type { RouteHandler } from "../../app/types.js";
export type Logger = Record<string, any>;
export type GadgetModel = Record<string, any>;
export type { GadgetPermissions } from "../permissions.js";
export type GadgetSettings = Record<string, any>;
export type Server = Record<string, any>;
export type RunShopifySyncActionContext = ActionContext;
export type CompleteShopifySyncActionContext = ActionContext;
export type ErrorShopifySyncActionContext = ActionContext;
export type AbortShopifySyncActionContext = ActionContext;
