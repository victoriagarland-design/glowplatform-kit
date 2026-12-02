import pg from "pg";
import type { Logger } from "pino";
import type { HostAdapter, HostContext } from "../host/types.js";
export declare const POOL_DEFAULT_MAX = 5;
/** A one-off command's pool when DB_POOL_MAX is unset: export's run lock plus one to work on (glow-kit#191). */
export declare const ONE_OFF_POOL_MAX = 2;
export declare const POOL_MAX_LIFETIME_SECONDS: number;
export declare const CONNECT_TIMEOUT_MS = 5000;
export declare const POOL_WARMUP_TIMEOUT_MS = 2000;
/** Client-side bound on one query (node-postgres `query_timeout`); DB_QUERY_TIMEOUT_MS overrides, 0 turns it off. */
export declare const QUERY_TIMEOUT_MS = 35000;
/** Idle time before the first TCP keepalive probe (`keepAliveInitialDelayMillis`). */
export declare const KEEPALIVE_INITIAL_DELAY_MS = 10000;
/** True when `error` is node-postgres giving up on a query at `query_timeout`. */
export declare function isQueryTimeout(error: unknown): boolean;
/** Checkout failed before a client was handed out: no statement was sent. */
/**
 * Set on an error the database layer itself raised (a query, BEGIN/COMMIT, a checkout, the connection's error event),
 * never on one the caller's own code threw: compat maps only these to GGT_SERVICE_UNAVAILABLE (glow-platform#120, item 7),
 * so an App's own socket error (a Shopify call's ECONNRESET) keeps its meaning.
 */
export declare const FROM_DATABASE: unique symbol;
export declare function markFromDatabase<T>(error: T): T;
export declare function isFromDatabase(error: unknown): boolean;
export declare class PoolAcquisitionError extends Error {
    constructor(cause: unknown);
}
/**
 * The env for a one-off command (export, handover, a migration):
 * - no client-side query timeout unless DB_QUERY_TIMEOUT_MS is set, since one
 *   long statement there (a large copy, an index build) is the work, not a wedge;
 * - two connections unless DB_POOL_MAX is set (glow-kit#191). The pool is warmed
 *   to its max when it opens, and the Platform's migration login a-<id>-mig
 *   allows 3 connections: the default of 5 failed every Kit 0.8 release at
 *   migrate. Two, not one: export holds its run lock on one connection for the
 *   whole run (export/run.ts withRunLock) and works on another, so one would
 *   deadlock it. Two leaves the migration login a connection of headroom.
 */
export declare function oneOffEnv(env: HostContext["env"]): HostContext["env"];
/** Options for one statement run on its own (`Database.query`). */
export interface QueryOptions {
    /**
     * Give up on the statement after this long, in place of the pool's `query_timeout` (DB_QUERY_TIMEOUT_MS): it
     * fails with node-postgres's "Query read timeout" (isQueryTimeout), the backend is sent a CancelRequest so the
     * server stops it too, and the connection is destroyed rather than reused. No transaction is opened.
     */
    timeoutMs?: number;
}
export interface Database {
    /** Run one statement on a pooled connection. */
    query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[], options?: QueryOptions): Promise<pg.QueryResult<R>>;
    /** `select 1` within `timeoutMs`; resolves to the round-trip time in ms. */
    ping(timeoutMs: number): Promise<number>;
    /** Best-effort, bounded refill to the pool minimum. Optional for custom handles. */
    warmPool?(timeoutMs?: number): Promise<void>;
    /**
     * Run `fn` inside BEGIN … COMMIT on one pooled connection (ROLLBACK if it
     * throws). For work that must share a connection: transaction-scoped
     * advisory locks (auth's per-Shop refresh lock, #9), multi-statement writes.
     */
    transaction<T>(fn: (tx: Queryable) => Promise<T>, options?: TransactionOptions): Promise<T>;
    /**
     * Check out one pooled client; the caller must release it. /health uses this
     * to run its ping and checks on a single client (#100). Optional for custom
     * handles: without it /health falls back to `ping` and pool queries.
     */
    connect?(): Promise<pg.PoolClient>;
    end(): Promise<void>;
}
/** One connection's query function, as handed to a transaction. */
export interface Queryable {
    query<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[]): Promise<pg.QueryResult<R>>;
    /**
     * Give up on this transaction's connection (compat's 8 s action timer): no
     * ROLLBACK is sent, since it would queue behind a statement still running,
     * and the client is destroyed on release instead of going back to the pool.
     * The server rolls the transaction back when the connection closes.
     */
    abandon?(reason: Error): void;
    /**
     * Stop the statement this connection's backend is running (best effort), with a protocol CancelRequest
     * sent on a connection of its own. It carries the backend's pid and secret key, so it can only reach this
     * backend: never another that reused the pid after this one exited (glow-platform#120, item 4).
     */
    cancel?(): void;
    /** True when `TransactionOptions.setup` ran with BEGIN. A handle that ignores the option leaves it unset. */
    setupApplied?: boolean;
}
export interface TransactionOptions {
    /**
     * Statements to run right after BEGIN, sent with it as one simple-protocol message, so they cost no round trip of
     * their own (`set local ...`; glow-platform#120, item 5). Literal SQL: no parameters, so never put a caller's
     * value in it. `Queryable.setupApplied` says whether the handle honoured it.
     */
    setup?: string;
}
/** Where and whom a protocol CancelRequest goes to: a backend's address and its BackendKeyData. */
export interface CancelTarget {
    host: string;
    port: number;
    processID: number;
    secretKey: number;
}
/**
 * Send a protocol CancelRequest for one backend (node-postgres's own cancel), on a new connection that
 * the server closes once it has read the request. The server acts only when both the pid and the secret
 * key match a live backend, so a pid reused by another backend is never hit. Best effort: errors are
 * swallowed, since a backend that already finished has nothing to cancel.
 */
export declare function cancelBackend(target: CancelTarget): void;
/** The pg.Pool options the Kit uses, before the adapter adds password and TLS. */
export declare function corePoolConfig(env: HostContext["env"], appId: string): pg.PoolConfig;
/**
 * The core's pool options with the adapter's login options on top. node-postgres
 * lets every field of a connection string override the config object, and a URL
 * without a password still sets the password to "", which would shadow an
 * adapter's password function (gcp's IAM token). So when the adapter supplies
 * the password, the URL is parsed into plain fields first.
 */
export declare function mergePoolConfig(core: pg.PoolConfig, adapter: Partial<pg.PoolConfig>): pg.PoolConfig;
/** First retry of a failed adapter login config; each further failure doubles it, up to the max. */
export declare const CONFIG_RETRY_MIN_MS = 1000;
export declare const CONFIG_RETRY_MAX_MS = 60000;
/**
 * The App's database. The pool is built at boot when it can be; when the
 * adapter's login config fails (gcp: the metadata server not answering yet),
 * the App still starts, /health reports the error, and the next query or ping
 * after a backoff (1 s, doubling to 60 s) tries again, so a transient failure
 * at boot heals without a restart. A broken DATABASE_URL or DB_ROLE cannot
 * heal (env is fixed for the process) and is reported as is, without retries.
 */
export declare function createDatabase(host: HostAdapter, ctx: HostContext, logger: Logger): Promise<Database>;
/**
 * BEGIN, fn, COMMIT on one client; ROLLBACK on a throw.
 *
 * While a client is checked out the pool's idle `error` listener is off it, so
 * this attaches its own for the whole checkout: a backend killed mid-transaction
 * (pg_terminate_backend, idle_in_transaction_session_timeout, a failover) would
 * otherwise emit an unhandled `error` and crash the process. The error is kept,
 * the transaction fails with it, and the client is destroyed on release rather
 * than going back to the pool. A client whose ROLLBACK fails is destroyed too.
 */
export declare function runTransaction<T>(connect: () => Promise<pg.PoolClient>, fn: (tx: Queryable) => Promise<T>, options?: TransactionOptions): Promise<T>;
export declare function withTimeout<T>(ms: number, fn: () => Promise<T>): Promise<T>;
