import type { Database, Queryable } from "../db/database.js";
import type { HealthCheckResult } from "../health/registry.js";
import type { ActionRef, EnqueueConnection, EnqueueOptions, EnqueueResult, ScheduleEntry } from "./types.js";
export interface ResolvedSchedule {
    name: string;
    target: ActionRef;
    cron: string;
    tz: string;
    params: Record<string, unknown>;
    options: EnqueueOptions;
    /** A Kit schedule: its jobs go to a `kit.` queue. */
    internal: boolean;
}
/** A schedule is overdue once its latest slot is this old and has not fired (default 3 minutes). */
export declare const DEFAULT_SCHEDULE_GRACE_MS: number;
export declare function resolveSchedules(entries?: ReadonlyArray<ScheduleEntry & {
    internal?: boolean;
}>): ResolvedSchedule[];
/** The newest slot at or before `now`. */
export declare function latestSlot(cron: string, tz: string, now: number): Date;
/** The first slot after `now`. */
export declare function nextSlot(cron: string, tz: string, now: number): Date;
/** A slot's local date and time in `tz`, to the minute: equal for the two instants of a repeated (fall-back) hour. */
export declare function localWallClock(slot: Date, tz: string): string;
export type ScheduleEnqueue = (s: ResolvedSchedule, slot: Date, conn: EnqueueConnection) => Promise<EnqueueResult>;
export type ScheduleErrorReporter = (name: string, error: unknown) => void;
export interface ScheduleFiring {
    name: string;
    slot: string;
    jobId: string;
}
export declare class Scheduler {
    #private;
    readonly schedules: readonly ResolvedSchedule[];
    private readonly db;
    private readonly enqueue;
    private readonly onError;
    constructor(schedules: readonly ResolvedSchedule[], db: Database, schema: string, enqueue: ScheduleEnqueue, onError?: ScheduleErrorReporter);
    /** Fire every schedule that is due at `now`. Returns what fired. */
    evaluate(now: number): Promise<ScheduleFiring[]>;
    /**
     * The /health `scheduleFreshness` check. Reads the database, so any mode
     * reports it. `since` is when this process started: a schedule nobody has
     * evaluated (no row, or a row for an older cron) is `pending` for the grace
     * period after that, then overdue, because nothing is firing it (a worker
     * that never started, a Scheduler job that was never created).
     */
    freshness(now: number, graceMs?: number, since?: number, db?: Queryable): Promise<HealthCheckResult>;
}
