import type { Logger } from "pino";
import type { Database } from "../db/database.js";
import type { HealthCheckResult } from "../health/registry.js";
import type { WebhookIngressDoor } from "./types.js";
export declare const QUARANTINE_REASONS: readonly ["hmac missing", "hmac bad", "topic not registered", "api version", "shop mismatch", "envelope bad"];
export type QuarantineReason = (typeof QUARANTINE_REASONS)[number];
/** Reasons for messages not provably from Shopify for this App. The rest were signed with its secret. */
export declare const FORGED_REASONS: readonly QuarantineReason[];
export declare const QUARANTINE_FLUSH_MS = 10000;
export declare const RETAIN_QUARANTINE_DAYS = 90;
export declare const QUARANTINE_TRIM_SQL = "delete from kit.webhook_quarantine where day < $1::date";
export declare class Quarantine {
    #private;
    readonly deps: {
        db: Database;
        logger: Logger;
        now: () => number;
        flushMs: number;
    };
    constructor(deps: {
        db: Database;
        logger: Logger;
        now: () => number;
        flushMs: number;
    });
    /** Count one quarantined delivery. Synchronous: the request never waits on the database for it. */
    add(door: WebhookIngressDoor, reason: QuarantineReason): void;
    /**
     * Write the summed counts. One flush at a time; a failure keeps them for the next.
     * Called while one is in flight it returns that one, which took its batch before
     * the call: so whatever is still pending when it ends gets a timer of its own
     * (glow-kit#138: a slow insert used to strand those counts in memory).
     */
    flush(): Promise<void>;
    close(): Promise<void>;
    /** Counts not yet written, for /health. */
    pending(day: string): {
        forged: number;
        refused: number;
    };
}
/**
 * The `quarantine` /health slot: today's (UTC) quarantined deliveries, numbers
 * only. `forged` were unsigned or wrongly signed; `refused` were signed with
 * this App's secret but at a topic or API version it does not take, which is a
 * configuration to fix (the deliveries are lost to the inbox; #13's
 * reconciliation refetches). Always ok:true: a stranger's forgeries must not
 * turn the App's /health red. Alert on the log lines.
 */
export declare function quarantineHealth(db: Database, quarantine: Quarantine, now: number, logger: Logger, shouldLog?: (key: string) => boolean): Promise<HealthCheckResult>;
