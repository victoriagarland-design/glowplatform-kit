import { type ReportContext, type ReportKind, type ReportShop } from "./reporter.js";
export type { ReportContext, ReportKind, ReportShop };
export interface ReportErrorOptions {
    /** What failed, for the `name` tag (default: the route, job or webhook topic running now). */
    name?: string;
    /** The Shop the work is for: only its id and myshopify domain are sent. */
    shop?: ReportShop;
    /** Extra context; scrubbed, and keys that name a credential or an email are dropped whole. */
    extra?: Record<string, unknown>;
}
/**
 * Report a handled error (one the App caught and answered for itself) to
 * Sentry with the Kit's tags (App, environment, release, the running route,
 * job or webhook and its Shop) and the Kit's scrubbing. Does nothing when
 * reporting is off. Never throws. The event leaves before the request, job or
 * webhook delivery it belongs to finishes.
 */
export declare function reportError(error: unknown, options?: ReportErrorOptions): void;
/** Whether error reporting is on in this process (SENTRY_DSN set, `@sentry/node` loaded and initialised). */
export declare function isReportingOn(): boolean;
/**
 * Wait up to `timeoutMs` (default 2000) for reported errors to leave. The Kit
 * already does this at the end of every request, job, webhook delivery and at
 * shutdown; an App needs it only for work it runs outside those. Never rejects.
 */
export declare function flushReports(timeoutMs?: number): Promise<boolean>;
