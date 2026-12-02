import { type Transport } from "./wire.js";
/** Gadget's background action handle, as the browser gets it. */
export interface BackgroundActionHandle {
    /** The job's id (pg-boss's). */
    id: string;
    /** What the direct call would have resolved to, or its error, once the job has finished. Repeated calls share one wait. */
    result(): Promise<unknown>;
}
/** The only option a browser enqueue takes. */
export interface BrowserEnqueueOptions {
    /** Retries after a failed run: an integer from 0 to 10 (default 10, as on the backend). */
    retries?: number;
}
export interface EnqueuePolling {
    /** `waitMs` of each `jobResult` request. Default 25000, the most the server holds. */
    waitMs?: number;
    /** Consecutive network errors (or 5xx answers) tolerated while polling before `result()` gives up. Default 4. */
    retries?: number;
    /** Pause before retrying after one. Default 1000 ms. */
    retryPauseMs?: number;
}
export declare const ENQUEUE_POLL_RETRIES = 4;
export declare const ENQUEUE_POLL_RETRY_PAUSE_MS = 1000;
/** `api.enqueue` for a browser api over `transport`. */
export declare function browserEnqueue(transport: Transport, polling?: EnqueuePolling): (action: unknown, params?: Record<string, unknown>, options?: BrowserEnqueueOptions) => Promise<BackgroundActionHandle>;
