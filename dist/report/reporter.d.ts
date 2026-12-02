import type { Logger } from "pino";
/** The npm package the App installs to turn reporting on. */
export declare const SENTRY_PACKAGE = "@sentry/node";
/** The env var that turns reporting on. */
export declare const SENTRY_DSN_ENV = "SENTRY_DSN";
/** Longest a unit of work waits for its events to leave (a request, a job, a webhook, shutdown). */
export declare const FLUSH_TIMEOUT_MS = 2000;
/** What failed, for the tags: a route, a `/_kit/rpc` call, a job, a scheduled job or schedule evaluation, a webhook, a sync job, or the process itself. */
export type ReportKind = "route" | "rpc" | "job" | "schedule" | "webhook" | "sync" | "process";
export interface ReportShop {
    /** The shopifyShop record id. */
    id?: string | number | null | undefined;
    /** The myshopify domain. */
    domain?: string | null | undefined;
}
export interface ReportContext {
    kind?: ReportKind;
    /** The route (its URL pattern), rpc op and action, job action, schedule name or webhook topic. */
    name?: string;
    /** The Shop the work is for, when it is for one. Only its id and myshopify domain are sent. */
    shop?: ReportShop | undefined;
    /** Extra context, scrubbed like everything else (keys that name a credential or an email are dropped whole). */
    extra?: Record<string, unknown>;
}
/** What /health's `sentry` check says (only present when SENTRY_DSN is set). */
export type ReportingStatus = "on" | "package not installed" | "malformed SENTRY_DSN" | "init failed";
/** The parts of `@sentry/node` the Kit uses: the same in its 10 and 11 majors. */
export interface SentryLike {
    init(options: Record<string, unknown>): unknown;
    getClient(): unknown;
    captureException(exception: unknown, hint?: unknown): string;
    flush(timeout?: number): PromiseLike<boolean>;
    linkedErrorsIntegration?: () => unknown;
    dedupeIntegration?: () => unknown;
    makeNodeTransport?: (options: unknown) => TransportLike;
}
export interface TransportLike {
    send(envelope: unknown): PromiseLike<unknown>;
    flush(timeout?: number): PromiseLike<boolean>;
}
/** Tests: replace how `@sentry/node` is imported (a spy, or a module that cannot be found). */
export declare function setSentryLoaderForTests(fn: (() => Promise<unknown>) | undefined): void;
/** Tests: the transport every event goes to instead of Sentry's own (no network). */
export declare function setSentryTransportForTests(make: ((options: unknown) => TransportLike) | undefined): void;
/** Tests: how many times the Kit has tried to import `@sentry/node` in this process. */
export declare function sentryLoadAttempts(): number;
/** Whether reporting is on in this process. Call sites check it before doing anything at all. */
export declare function reportingOn(): boolean;
/** Reporting's state for /health, or undefined when SENTRY_DSN was never set. */
export declare function reportingStatus(): ReportingStatus | undefined;
/**
 * A DSN Sentry can use: http(s), a public key, a host and a numeric project
 * id. Never logged or quoted (it is a credential of sorts).
 */
export declare function dsnLooksValid(dsn: string): boolean;
export interface InitReportingOptions {
    env: Readonly<Record<string, string | undefined>>;
    appId: string;
    release: string;
    logger: Logger;
}
/**
 * Turn reporting on when SENTRY_DSN is set; otherwise return undefined having
 * done nothing (no import). Never throws. Returns the status /health shows.
 */
export declare function initReporting(opts: InitReportingOptions): Promise<ReportingStatus | undefined>;
/**
 * Report a server-side fault. A no-op when reporting is off. Never throws.
 * The context is merged over the running unit's (route, job, webhook).
 */
export declare function capture(error: unknown, ctx?: ReportContext): void;
/** Whether anything is waiting to leave: a Kit capture not yet flushed, an event the client is still processing (an App's own call), or a send in flight. */
export declare function reportsPending(): boolean;
/**
 * Wait, at most `timeoutMs`, for captured events to leave. Resolves true when
 * they did, false on a timeout or a failure; never rejects, and resolves at
 * once when nothing is pending or reporting is off.
 */
export declare function flushReports(timeoutMs?: number): Promise<boolean>;
/** Run `fn` as a unit of work whose events carry `ctx` (kind, name, Shop). Just `fn()` when reporting is off. */
export declare function withReportContext<T>(ctx: ReportContext & {
    request?: unknown;
}, fn: () => T): T;
/** The running unit's context, if any (the Fastify hook mutates it once the route is known). */
export declare function currentReportContext(): ReportContext | undefined;
/** The process listener (exported for tests, which pass their own `exit`). */
export declare function onUncaught(error: unknown, origin: string, exit?: (code: number) => void, others?: number): void;
