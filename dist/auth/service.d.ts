import type { Logger } from "pino";
import { type Database } from "../db/database.js";
import { type Keyring } from "./crypto.js";
import { type AdminGuardOptions } from "./admin-guard.js";
import { type VerifiedSession } from "./session-token.js";
import { ShopifyClient, type ShopifyEndpointOptions } from "./shopify-client.js";
import { type TokenEndpointOptions } from "./token-guard.js";
import { TokenStore, type BreakerState, type ShopTokenInfo, type TokenSet, type TokenSource, type TokenStamp } from "./store.js";
/** Advisory-lock class id for auth's per-Shop lock ("KAUT"); pg-boss and others use the one-key form, which never overlaps. */
export declare const AUTH_LOCK_CLASS = 1262572884;
export declare const DEFAULT_REFRESH_MARGIN_SECONDS = 300;
export declare const DEFAULT_LOCK_TIMEOUT_MS = 15000;
/**
 * Below this much life left, a token inside the refresh margin is exchanged
 * inline: the request may make Shopify calls with it, and a token that expires
 * during them would fail them (glow-kit#80).
 */
export declare const BACKGROUND_REFRESH_MIN_LIFE_MS = 60000;
/**
 * A refresh that fails without Shopify refusing the token leaves the stored
 * access token in use while it has at least this long to live: longer than one
 * Admin API request's 10 s timeout (glow-kit#102).
 */
export declare const STALE_TOKEN_MIN_LIFE_MS = 15000;
export declare const DEFAULT_ADMIN_API_VERSION = "2026-10";
export declare const DEFAULT_TERMINAL_BREAKER: {
    readonly shops: 5;
    readonly windowSeconds: 900;
};
/** What /health's shopifyAuth check says when the auth tables lack something this Kit uses (the detail is logged). */
export declare const AUTH_SCHEMA_OUT_OF_DATE = "auth schema out of date";
export interface ShopifyAuthConfig {
    db: Database;
    logger: Logger;
    /** The app's client id (SHOPIFY_API_KEY). */
    apiKey: string;
    /** The app's client secret (SHOPIFY_API_SECRET). */
    apiSecret: string;
    /** KIT_TOKEN_KEYS, raw or parsed. Parsed lazily, so a missing key fails the token calls and /health, not startup. */
    keys: string | Keyring | undefined;
    shopify?: ShopifyEndpointOptions;
    /** Admin API version for graphql() (default 2026-10). */
    apiVersion?: string;
    /** Refresh when the access token has less than this left (default 300 s). */
    refreshMarginSeconds?: number;
    /** How long a caller waits for another holder of the Shop's lock (default 15 s). */
    lockTimeoutMs?: number;
    /** Turn a non-expiring token into an expiring pair the first time it is used (default true). */
    migrateNonExpiring?: boolean;
    /** Session-token clock skew in seconds (default 5). */
    clockSkewSeconds?: number;
    /**
     * Stop storing Shopify's terminal refusals once `shops` other Shops were
     * marked terminal within `windowSeconds` (default 5 in 900 s). false: off.
     */
    terminalBreaker?: {
        shops?: number;
        windowSeconds?: number;
    } | false;
    /** Locked calls (Shopify token calls) this process runs at once; keep it below the pool size (default half the default pool: 2). */
    maxLockedCalls?: number;
    /** The per-Shop Admin API breaker and waits (glow-kit#102; src/auth/admin-guard.ts). */
    adminApi?: AdminGuardOptions;
    /** The refresh cooldown and the token-endpoint breaker (glow-kit#102; src/auth/token-guard.ts). */
    tokenEndpoint?: TokenEndpointOptions;
    now?: () => number;
}
/** One Shop's token set as the exporter (#16) hands it over. See the README, "What the exporter emits". */
export interface TokenSetImport {
    /** The Shop's myshopify domain (Gadget `shopifyShop.myshopifyDomain`). */
    shop: string;
    accessToken: string;
    /** Absent or null: a non-expiring offline token, which the import migrates. */
    refreshToken?: string | null;
    /** Comma-separated, or a list (Gadget `grantedScopes`). */
    scope?: string | readonly string[];
    /** ISO time; required with a refresh token. */
    accessTokenExpiresAt?: string | null;
    /** ISO time (Gadget `refreshTokenExpiresAt`). */
    refreshTokenExpiresAt?: string | null;
}
/** A token set sealed for transit with the App's keyring (sealTokenSet), so the export stream never holds plaintext. */
export interface SealedTokenSetImport {
    shop: string;
    sealed: string;
}
export type ImportOutcome = "refreshed" | "migrated" | "kept" | "reauth_required" | "shop_unavailable" | "failed" | "invalid";
export interface ImportResult {
    shop: string;
    outcome: ImportOutcome;
    /** Refreshes completed (0, 1 or 2). */
    refreshes: number;
    code?: string;
    message?: string;
}
export interface ImportOptions {
    /** Refreshes after importing an expiring set (default 2). */
    refreshes?: number;
    /**
     * Replace a set the Kit has already refreshed (default false: such a Shop is
     * `kept`). Dangerous: the exported set is older than the Kit's, and a Kit
     * refresh has retired (or will retire) it, so overwriting throws away the
     * working pair for one Shopify refuses, and the Shop needs the merchant to
     * reopen the App. Only for a Kit row known to be bad.
     */
    overwrite?: boolean;
    /**
     * Called once each step has committed: `imported` (the set is stored),
     * then `refreshed` or `migrated` with the count of Kit refreshes done so far
     * in this call. For a caller that records progress (the token handover CLI,
     * glow-platform#87); the Kit's own `import_steps_pending` stays the truth, so
     * a crash between a step and this call loses only the caller's note. A throw
     * from it fails the import for that Shop like any other error.
     */
    onStep?: (step: ImportStep) => void | Promise<void>;
}
export interface ImportStep {
    shop: string;
    kind: "imported" | "refreshed" | "migrated";
    /** Kit refreshes completed by this import call so far (0 at `imported`). */
    refreshes: number;
}
export interface RefreshResult {
    /** true when this call reached Shopify; false when another holder had already refreshed. */
    refreshed: boolean;
    generation: number;
}
export declare class ShopifyAuth {
    #private;
    readonly client: ShopifyClient;
    readonly store: TokenStore;
    readonly apiKey: string;
    constructor(cfg: ShopifyAuthConfig);
    keyring(): Keyring;
    /**
     * Check that the auth tables have every column this Kit uses
     * (AUTH_SCHEMA_COLUMNS), and when something is missing, apply the idempotent
     * AUTH_SCHEMA_SQL once and check again. It looks first and only runs the DDL
     * when something is missing, so the runtime `_rw` role, which may not CREATE
     * in the database, works against tables the owner role made. What is still
     * missing after that throws AuthSchemaError, naming it: register() lets that
     * fail the boot, and every later call (and /health) fails with it too. Any
     * other failure (the database is down) is retried on the next call.
     */
    ensureSchema(): Promise<void>;
    verifySessionToken(token: string | null | undefined): VerifiedSession;
    /**
     * A working offline access token for the Shop: refreshed under the lock when
     * it is within the margin of expiring, migrated when it is non-expiring.
     * Throws ShopifyAuthError; a terminal Shop throws without calling Shopify.
     *
     * Stale-while-error (glow-kit#102). When the refresh or migration fails and
     * Shopify did not refuse the token (it is down, slow, rate-limiting, or the
     * lock stayed held), the stored token is returned while it has
     * STALE_TOKEN_MIN_LIFE_MS left (a non-expiring one always), and the Shop is
     * not refreshed again for `tokenEndpoint.refreshCooldownMs`. In that
     * cooldown a token too close to expiry fails at once with
     * `shopify_unreachable` and `retryAfterMs`. A refusal is never hidden: it is
     * stored and thrown as before.
     */
    getAccessToken(shop: string): Promise<string>;
    /** What is stored for a Shop, with no token in it. */
    info(shop: string): Promise<ShopTokenInfo | null>;
    /**
     * Refresh the Shop's expiring token set under its lock.
     *  - `ifGeneration`: refresh only if the stored set is still that generation;
     *    a newer one means another holder refreshed while we waited, so use theirs.
     *  - without it, refresh only if the access token is within the margin, unless `force`.
     */
    refresh(shop: string, opts?: {
        ifGeneration?: number;
        force?: boolean;
    }): Promise<RefreshResult>;
    /** Exchange a non-expiring offline token for an expiring pair (Shopify's session-free migration), under the lock. */
    migrate(shop: string, ifGeneration?: number): Promise<RefreshResult>;
    /**
     * Make sure the Kit holds a usable offline token for a verified session's
     * Shop (the "merchant opens the App" path). An unlocked read answers the
     * common case; only a Shop with no row, a terminal row, or a token inside
     * the refresh margin goes to the lock, and the token exchange for one Shop
     * runs once per process however many requests are waiting on it.
     * `force` exchanges even when the stored token looks usable.
     */
    exchangeSessionToken(session: VerifiedSession, sessionToken: string, opts?: {
        force?: boolean;
    }): Promise<RefreshResult>;
    /** Resolves once every background token call started so far has settled (for shutdown and tests). */
    settled(): Promise<void>;
    /** Store a token set obtained by the OAuth fallback, under the Shop's lock. */
    storeAcquired(shop: string, tokens: TokenSet, source: Extract<TokenSource, "oauth" | "token_exchange">): Promise<number>;
    /**
     * Operator reset of the terminal-marking circuit breaker, once the cause
     * (credentials, IP allowlist) is fixed or ruled out. A successful token call
     * closes it too. Returns false when it was not open.
     */
    resetTerminalBreaker(): Promise<boolean>;
    /** The breaker as stored (open while `trippedAt` is set). */
    terminalBreakerState(): Promise<BreakerState>;
    /**
     * Operator undo of a terminal marking (for instance after the circuit breaker
     * was too late, or a Shop was wrongly stored as shop_unavailable): the Shop
     * goes back to active with the tokens it already holds, so the next call
     * asks Shopify again. Returns false when the Shop was not terminal.
     */
    clearTerminal(shop: string): Promise<boolean>;
    /**
     * Forget a Shop's tokens (app/uninstalled, shop/redact). `opts.ifToken`
     * forgets only that token set: the uninstall handler (#85) passes the one it
     * judged dead, so a reinstall's grant stored meanwhile survives.
     */
    deleteShop(shop: string, opts?: {
        ifToken?: TokenStamp;
    }): Promise<boolean>;
    /**
     * Does Shopify still take the Shop's stored token? One `{ shop { id } }`
     * call: the uninstall handler (#85) asks it to tell a late app/uninstalled
     * from one that still holds. It reads the token through `getAccessToken`, so
     * an expiring token is refreshed (or migrated) first, and a refresh Shopify
     * refuses marks the Shop terminal, which the probe reports as "dead". The
     * probe call itself changes nothing: a 401 is answered "dead", not healed.
     * "live": HTTP 200. "dead": no token, a terminal Shop, or Shopify refusing
     * the token or the Shop (401, 402, 403, 404, 423). Anything else (Shopify
     * unreachable, 429, 5xx, the breaker holding a refusal) throws, retryable.
     *
     * `expectShop` (the token handover's verify, glow-platform#168 item 4) also
     * checks whose token it is: the call asks for `{ shop { id myshopifyDomain } }`
     * and a 2xx counts as "live" only when `myshopifyDomain` is this Shop. An
     * answer for another Shop, or one that does not say, throws
     * `invalid_response` (not terminal: nothing is stored). The Kit holds no
     * Shopify id for a Shop, so the domain is what it can compare.
     */
    probeToken(shop: string, opts?: {
        expectShop?: boolean;
    }): Promise<"live" | "dead">;
    /** Seal one token set for transit with the App's keyring; importTokenSets() opens it. */
    sealTokenSet(set: TokenSetImport): SealedTokenSetImport;
    /**
     * Import exported token sets (Token handover step 4), one Shop at a time:
     * store the set, then refresh it twice. Refresh 1 proves the refresh token
     * works and gives the Kit its own pair; refresh 2 presents that new refresh
     * token, which retires Gadget's at once (shopify.dev: a presented refresh
     * token stays usable until the app uses its replacement), so after it Gadget
     * holds nothing that works. A non-expiring token is migrated, then refreshed
     * once, which ends Shopify's 7-day window for replaying the migration with
     * the old token. Results never contain a token.
     */
    importTokenSets(sets: Iterable<TokenSetImport | SealedTokenSetImport> | AsyncIterable<TokenSetImport | SealedTokenSetImport>, opts?: ImportOptions): Promise<ImportResult[]>;
    /**
     * One Admin GraphQL call with the Shop's offline token.
     *
     * When the Admin API refuses the token (401, or the 2027 403 for a
     * non-expiring token), the Kit refreshes it under the lock and retries once.
     * A token that cannot be refreshed (non-expiring, or Shopify refuses the
     * refresh token) is stored as `reauth_required`, so the merchant's next
     * session-token request exchanges a new one instead of the Shop failing
     * forever. With `sessionToken` (a request that carries one: the preHandler's
     * request.shopifyGraphql passes it) the Kit heals at once: it exchanges the
     * session token for a new offline token and retries, so a reinstalled Shop
     * works on the first load.
     *
     * Each Shop has its own state (src/auth/admin-guard.ts): a 429's Retry-After
     * is waited out (once, up to `adminApi.maxWaitMs`) or fails the call with
     * `retryAfterMs`; a call that passes `cost` waits for the Shop's cost bucket;
     * and after 5 consecutive failures (network, 5xx, a 2xx that is not JSON) the
     * Shop's breaker fails its calls at once for 30 s. All of those are
     * `shopify_unreachable`, so callers retry later.
     */
    graphql<T = unknown>(shop: string, query: string, variables?: Record<string, unknown>, opts?: {
        apiVersion?: string;
        sessionToken?: string;
        cost?: number;
    }): Promise<{
        data?: T;
        errors?: unknown;
        extensions?: unknown;
    }>;
    /** Re-encrypt every stored token on the active key (after prepending one to KIT_TOKEN_KEYS). */
    rotateKeys(): Promise<number>;
    /**
     * /health: shops by status, and whether the keyring parses. Never fails on
     * terminal Shops, which are per-Shop states. /health is unauthenticated, so
     * an out-of-date schema shows as a fixed string and the detail (which names
     * tables, columns and the role's error) goes to the log, once a minute.
     */
    health(): Promise<{
        ok: boolean | null;
        [k: string]: unknown;
    }>;
}
/** A short, stable fingerprint of a token for tests and diagnostics (never the token). */
export declare function tokenFingerprint(token: string): string;
