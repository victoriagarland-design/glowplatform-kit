import type { Logger } from "pino";
import type { Database, Queryable } from "../db/database.js";
import type { HealthCheckResult } from "../health/registry.js";
export declare const LAG_BEHIND_SECONDS: number;
export declare const LAG_STALLED_SECONDS: number;
export declare const DLQ_RECENT_WINDOW_HOURS = 24;
/** More dead rows than this marks `dlq` "too many dead letters" and logs DLQ_OVER_SOFT_CAP (glow-kit#105); /health stays 200. */
export declare const DLQ_SOFT_CAP = 10000;
/** The error line, at most once a minute, while the dead rows are past DLQ_SOFT_CAP: alert on it. */
export declare const DLQ_OVER_SOFT_CAP = "webhook dead letters past the soft cap";
export declare const INBOX_MISSING = "webhook inbox not created";
export declare const INBOX_UNREADABLE = "webhook inbox not readable";
/** What creates the tables today (src/webhooks/schema.ts, module.ts): there is no migration job yet. */
export declare const INBOX_MISSING_HINT = "the App creates the kit tables on start and on its next delivery when its database role may create the kit schema; otherwise run WEBHOOKS_SCHEMA_SQL as a role that may";
export declare function inboxLag(db: Database | Queryable, now: number, logger: Logger, shouldLog?: (key: string) => boolean): Promise<HealthCheckResult>;
export declare function deadLetters(db: Database | Queryable, now: number, logger: Logger, shouldLog?: (key: string) => boolean): Promise<HealthCheckResult>;
