import type { Queryable } from "../db/database.js";
import { type Keyring } from "./crypto.js";
import type { ShopifyAuthErrorCode } from "./errors.js";
export declare const TOKENS_TABLE = "kit.shopify_tokens";
/** One row: the terminal-marking circuit breaker's state, shared by every process of the App. */
export declare const BREAKER_TABLE = "kit.shopify_auth_breaker";
/**
 * Idempotent DDL. Applied on start when the role may create it, else by the
 * owner role before the release (README, "Schema changes"). A column added
 * later goes in twice: in the CREATE TABLE, and as `alter table … add column
 * if not exists` at the end, so it reaches a table made by an older Kit; and
 * its name goes into AUTH_SCHEMA_COLUMNS, which ensureSchema checks at boot.
 */
export declare const AUTH_SCHEMA_SQL = "\ncreate schema if not exists kit;\ncreate table if not exists kit.shopify_tokens (\n  shop text primary key check (shop ~ '^[a-z0-9][a-z0-9-]*\\.myshopify\\.com$'),\n  status text not null default 'active' check (status in ('active', 'reauth_required', 'shop_unavailable')),\n  access_token text not null,\n  refresh_token text,\n  scope text not null default '',\n  access_token_expires_at timestamptz,\n  refresh_token_expires_at timestamptz,\n  source text not null check (source in ('import', 'refresh', 'migrate', 'token_exchange', 'oauth')),\n  generation bigint not null default 1,\n  import_steps_pending smallint not null default 0 check (import_steps_pending between 0 and 10),\n  last_refreshed_at timestamptz,\n  failure_code text,\n  failure_status integer,\n  failure_message text,\n  failed_at timestamptz,\n  created_at timestamptz not null default now(),\n  updated_at timestamptz not null default now(),\n  constraint shopify_tokens_expiring_pair check ((refresh_token is null) = (access_token_expires_at is null))\n);\ncomment on table kit.shopify_tokens is 'glow-kit auth: one Shopify offline token set per Shop, AES-256-GCM ciphertext. Not an App model.';\ncreate table if not exists kit.shopify_auth_breaker (\n  id boolean primary key default true check (id),\n  tripped_at timestamptz,\n  last_held_at timestamptz,\n  held integer not null default 0,\n  updated_at timestamptz not null default now()\n);\ncomment on table kit.shopify_auth_breaker is 'glow-kit auth: the terminal-marking circuit breaker. Open while tripped_at is set; closed by a successful token call or resetTerminalBreaker().';\n";
/** Every table and column the Kit reads or writes; ensureSchema refuses a database that lacks one. */
export declare const AUTH_SCHEMA_COLUMNS: Readonly<Record<string, readonly string[]>>;
/** The circuit breaker as stored. Open while `trippedAt` is set. */
export interface BreakerState {
    trippedAt: Date | null;
    lastHeldAt: Date | null;
    /** Refusals held since it tripped (the trip itself counts one). */
    held: number;
}
export type TokenSource = "import" | "refresh" | "migrate" | "token_exchange" | "oauth";
export type ShopStatus = "active" | "reauth_required" | "shop_unavailable";
/** A token set in memory (plaintext). Never logged, never returned over HTTP. */
export interface TokenSet {
    accessToken: string;
    /** null for a non-expiring offline token. */
    refreshToken: string | null;
    scope: string;
    /** null for a non-expiring offline token. */
    accessTokenExpiresAt: Date | null;
    refreshTokenExpiresAt: Date | null;
}
export interface StoredShop {
    shop: string;
    status: ShopStatus;
    tokens: TokenSet;
    source: TokenSource;
    generation: number;
    /** Refreshes (or a migration) still owed to an import before the exported set is retired. */
    importStepsPending: number;
    lastRefreshedAt: Date | null;
    failureCode: string | null;
}
/** What is safe to show about a Shop's tokens: no token, ciphertext or key material. */
export interface ShopTokenInfo {
    shop: string;
    status: ShopStatus;
    kind: "expiring" | "non_expiring";
    scope: string;
    accessTokenExpiresAt: string | null;
    refreshTokenExpiresAt: string | null;
    source: TokenSource;
    generation: number;
    importStepsPending: number;
    lastRefreshedAt: string | null;
    failure: {
        code: string;
        status: number | null;
        message: string | null;
        at: string;
    } | null;
    keyId: string;
    /** When this token row was inserted. A row deleted and inserted again restarts `generation` at 1, so (createdAt, generation) names one token set. */
    createdAt: string;
    updatedAt: string;
}
/** One stored token set: a delete and a fresh insert restart `generation` at 1, so it takes both. */
export interface TokenStamp {
    generation: number;
    createdAt: string;
}
export declare class TokenStore {
    #private;
    private readonly keys;
    private readonly clientId;
    /** `clientId` (the app's client id) is part of every token's AAD. */
    constructor(keys: () => Keyring, clientId: string);
    read(q: Queryable, shop: string): Promise<StoredShop | null>;
    info(q: Queryable, shop: string): Promise<ShopTokenInfo | null>;
    /**
     * Insert or replace a Shop's token set, marking it active and clearing any
     * failure. Returns the new generation. `importSteps` (source "import" only)
     * is how many refreshes or migrations the import still owes; each Kit refresh
     * or migration counts one down, and a new acquisition (token exchange, OAuth)
     * clears it, since that retires every older token anyway.
     */
    write(q: Queryable, shop: string, tokens: TokenSet, source: TokenSource, opts?: {
        importSteps?: number;
    }): Promise<number>;
    /** Record a terminal failure: the Shop stays in this state until a new token set is written. */
    markTerminal(q: Queryable, shop: string, code: Extract<ShopifyAuthErrorCode, "reauth_required" | "shop_unavailable">, status: number | null, message: string): Promise<void>;
    /** Operator undo of a terminal marking: the Shop goes back to active with the tokens it holds. */
    clearTerminal(q: Queryable, shop: string): Promise<boolean>;
    /**
     * Other Shops Shopify refused within the last `windowSeconds` (the circuit
     * breaker's count). Only refusals Shopify answered count (`failure_status`
     * set): a refresh token that expired locally is stored with no status, and
     * says nothing about whether Shopify accepts our credentials, so it must not
     * trip the breaker.
     */
    recentTerminal(q: Queryable, windowSeconds: number, except: string): Promise<number>;
    /**
     * The breaker's state, with its row locked until the transaction ends, so
     * two Shops deciding at once decide one after the other (the count cannot
     * be read twice before either stores). Creates the row on first use.
     */
    lockBreaker(q: Queryable): Promise<BreakerState>;
    /** Record a held refusal: trips the breaker if it was closed, and extends it either way. */
    holdRefusal(q: Queryable): Promise<BreakerState>;
    /** Close the breaker. Returns the state it closed, or null when it was already closed (and then writes nothing). */
    closeBreaker(q: Queryable): Promise<BreakerState | null>;
    breaker(q: Queryable): Promise<BreakerState>;
    /** Tables and columns of AUTH_SCHEMA_COLUMNS the database lacks, as `table` or `table.column`. */
    missingSchema(q: Queryable): Promise<string[]>;
    /** `ifToken`: only that token set (generation and createdAt as info() reads them). */
    delete(q: Queryable, shop: string, ifToken?: TokenStamp): Promise<boolean>;
    counts(q: Queryable): Promise<Record<ShopStatus, number>>;
    /** Re-encrypt every row not on the active key (after prepending a new key to KIT_TOKEN_KEYS). */
    rotate(q: Queryable): Promise<number>;
}
