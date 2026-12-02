export declare const DOOR_RETRY_AFTER_SECONDS = 1;
/** Stores in flight per pool connection, by default. */
export declare const DOOR_STORES_PER_CONNECTION = 8;
export declare function doorConcurrency(env: Record<string, string | undefined>): number;
export declare class Admission {
    #private;
    readonly limit: number;
    constructor(limit: number);
    /** A release function when a slot is free, else undefined. Never waits. */
    tryAcquire(): (() => void) | undefined;
    held(): number;
}
