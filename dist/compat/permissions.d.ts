import type { ModelMeta } from "./schema.js";
type Grant = boolean | {
    filter?: string;
} | null | undefined;
export interface GadgetRole {
    models?: Record<string, {
        read?: Grant;
        actions?: Record<string, Grant>;
        [other: string]: unknown;
    } | undefined>;
    actions?: Record<string, Grant>;
    /** storageKey, default, ...: not read (README: stockglow's `default`). */
    [other: string]: unknown;
}
/** The shape of Gadget's `permissions` export (only what the Kit reads). */
export interface GadgetPermissions {
    type?: string;
    roles: Record<string, GadgetRole | undefined>;
}
/** Gadget's role for an authenticated Shop's embedded session. */
export declare const SHOP_SESSION_ROLE = "shopify-app-users";
export declare class Grants {
    #private;
    constructor(permissions: GadgetPermissions | undefined, role?: string);
    canRead(model: string): boolean;
    canRunModelAction(model: string, action: string): boolean;
    canRunGlobalAction(action: string): boolean;
    /** Global (not tenant) models the role may read, unscoped: only an unconditional `read: true` (priceglow's browser reads `shopifyApp.handle`). */
    readableGlobals(models: Iterable<ModelMeta>): ReadonlySet<string>;
    /**
     * Grants the Kit cannot honour: a filtered read grant on a global model,
     * where there is no manifest scope to stand in for the gelly filter.
     * `createCompat` throws when there are any. (Actions on global models are
     * refused to a Shop whatever the grant says.)
     */
    unenforceable(models: Iterable<ModelMeta>): string[];
}
export {};
