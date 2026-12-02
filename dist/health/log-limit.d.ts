export declare const LOG_REPEAT_INTERVAL_MS = 60000;
/** What public /health says when the database cannot be reached; the cause is logged. */
export declare const DB_UNREACHABLE = "database unreachable";
/** Returns `shouldLog(key)`: true the first time a key is seen, then at most once per `intervalMs`. */
export declare function logLimiter(intervalMs?: number, now?: () => number, maxKeys?: number): (key: string) => boolean;
/** The most keys a limiter remembers; past it the oldest are forgotten. */
export declare const LOG_LIMITER_MAX_KEYS = 1000;
/** What is logged when a thrown value cannot be turned into a string. */
export declare const UNPRINTABLE_ERROR = "unprintable error";
/**
 * A thrown value's message and code, for a log line. Never throws: a thrown
 * `Object.create(null)` has no toString, and a `message` getter can throw, and
 * either would otherwise lose the log line (and the cause with it).
 */
export declare function describeError(error: unknown): {
    message: string;
    code?: string;
};
/** Postgres SQLSTATE classes and Node socket codes that mean "could not reach or log in to the database". */
export declare function isConnectionError(error: unknown): boolean;
