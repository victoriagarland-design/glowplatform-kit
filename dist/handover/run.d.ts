import { type ShopifyAuth } from "../auth/index.js";
import type { Database } from "../db/database.js";
import type { GadgetInternalSource } from "../export/gadget.js";
import { type HandoverState } from "./schema.js";
/** The Gadget model and the only fields read from it. */
export declare const SHOP_MODEL = "shopifyShop";
/** Without a token: how Shops are found. */
export declare const SHOP_LIST_SELECT: readonly ["id", "myshopifyDomain", "state"];
/**
 * The domain, the install state and the token fields, nothing else. The state is read again with the tokens
 * (glow-platform#168, item 5): a Shop that uninstalled between the listing and this read is not imported.
 */
export declare const TOKEN_SELECT: readonly ["myshopifyDomain", "state", "accessToken", "refreshToken", "accessTokenExpiresAt", "refreshTokenExpiresAt"];
export declare const DEFAULT_MAX_REQUESTS = 20;
export declare const DEFAULT_TOKEN_BATCH = 25;
/** Refreshes after the import: the second is the one that retires Gadget's token. */
export declare const REFRESHES = 2;
/** The points a rerun is proven at (a SIGKILL at each is a test). */
export type Boundary = "read" | "imported" | "refresh1" | "refresh2" | "verify";
export declare const BOUNDARIES: readonly Boundary[];
export type Skipped = "verified" | "not_installed" | "not_requested" | "bad_domain";
export interface ShopReport {
    shop: string;
    /** The state after this run (what kit.token_handover holds). */
    state: HandoverState | "skipped";
    refreshes?: number;
    skipped?: Skipped;
    step?: string;
    code?: string;
    /** Scrubbed. */
    message?: string;
}
export interface HandoverReport {
    app: string;
    environment: string;
    shops: ShopReport[];
    counts: Record<string, number>;
    /** Requests made to Gadget by this run, per bucket, retries included. */
    gadgetRequests: Record<string, number>;
    totalGadgetRequests: number;
    /** Every Shop is verified (this run or an earlier one). */
    complete: boolean;
}
export interface HandoverOptions {
    /** The Kit App's id: part of the state table's key. */
    app: string;
    /** Which Gadget environment is read (only recorded here; the source reads it). */
    environment: string;
    auth: ShopifyAuth;
    source: Pick<GadgetInternalSource, "listPage" | "requests" | "label">;
    db: Pick<Database, "query" | "transaction">;
    /** Only these Shops (myshopify domains). Default: every Shop that reads as installed. */
    shops?: string[];
    tokenBatch?: number;
    /** Called at each boundary, with the Shop. A test kills the process here; a throw fails that Shop. */
    onBoundary?: (boundary: Boundary, shop: string) => void | Promise<void>;
    /** One line per event, never a token. */
    progress?: (line: string) => void;
    /** Secrets the caller holds (the Gadget key): scrubbed from every message too. */
    secrets?: string[];
    /**
     * The caller repointed the Shopify App at the Kit (the CLI's --i-have-repointed). Any `environment` but
     * `development` is refused without it, before anything is called: the same gate as the CLI's, so a caller of
     * the library cannot skip it (glow-platform#168, item 6).
     */
    repointed?: boolean;
}
/** Thrown for this module's own failures; its message is always scrubbed. */
export declare class HandoverError extends Error {
    readonly step: string;
    readonly code: string;
    constructor(step: string, code: string, message: string);
}
/** Remove the given secrets and every Shopify token shape from `text`, and cap it. */
export declare function scrubText(text: string, secrets?: ReadonlyArray<string | null | undefined>, max?: number): string;
interface StateRow {
    shop: string;
    state: HandoverState;
    refreshes: number;
}
/** The per-Shop progress table's access (exported for the role test, test/seam-a/kit-schemas.test.ts). */
export declare class StateStore {
    private readonly db;
    private readonly app;
    private readonly environment;
    constructor(db: Pick<Database, "query" | "transaction">, app: string, environment: string);
    /** The table and its columns exist, or this applies HANDOVER_SCHEMA_SQL (which needs a role that may create in `kit`). */
    ensureSchema(): Promise<void>;
    many(shops: string[]): Promise<Map<string, StateRow>>;
    all(): Promise<Map<string, StateRow>>;
    /** A row for a Shop seen in Gadget, `pending` when new; an existing row keeps its state. */
    seen(shop: string, gadgetShopId: string | null): Promise<void>;
    attempt(shop: string): Promise<void>;
    put(shop: string, s: {
        state: HandoverState;
        refreshes?: number;
        step?: string;
        code?: string;
        message?: string;
    }): Promise<void>;
}
export declare function runHandover(o: HandoverOptions): Promise<HandoverReport>;
export {};
