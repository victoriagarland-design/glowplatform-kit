import type { Env } from "../host/types.js";
export interface EgressTarget {
    host: string;
    port: number;
}
/** One connect attempt: resolves when the destination answered, rejects when it did not. */
export type ConnectAttempt = (target: EgressTarget, timeoutMs: number) => Promise<void>;
export interface EgressWaitOptions {
    targets: EgressTarget[];
    /** Give up and start anyway after this long (ms). */
    deadlineMs: number;
    /** Each attempt's own timeout (ms). Short, so a dropped SYN is retried on a new socket, not after the kernel's 1 s, 3 s, 7 s. */
    attemptTimeoutMs?: number;
    /** Pause between failed attempts (ms). */
    pauseMs?: number;
    connect?: ConnectAttempt;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
}
export interface EgressWaitResult {
    ok: boolean;
    /** Time from the first attempt to the answer, or to giving up. */
    ms: number;
    attempts: number;
    /** The destination that answered. */
    answered?: string;
    /** The last failure's code, when there was one. */
    lastError?: string;
}
export declare const DEFAULT_EGRESS_CHECK = "shopify.com:443";
export declare const DEFAULT_EGRESS_WAIT_MS = 60000;
/**
 * The wait must stay inside every Kit service's startup-probe budget, or the probe fails a revision whose network
 * was merely slow. The tightest is platform-api's /readyz, 3 s x 40 = about 120 s, which also covers its build to
 * listen; 90 s leaves 30 s of that. App services use Cloud Run's default TCP probe (240 s).
 */
export declare const MAX_EGRESS_WAIT_MS = 90000;
export declare const tcpConnect: ConnectAttempt;
/** KIT_EGRESS_CHECK: comma-separated host:port (port default 443), or `off`. Empty list = off. */
export declare function egressTargetsFromEnv(env: Env): EgressTarget[];
/** Try the targets in turn until one answers or the deadline passes. Never throws. */
export declare function waitForEgress(opts: EgressWaitOptions): Promise<EgressWaitResult>;
/**
 * The wait `glow-kit start` and `worker` do on the gcp adapter, configured from env. Undefined when it does not
 * apply (another adapter, or KIT_EGRESS_CHECK=off), so nothing is logged for it.
 */
export declare function egressWaitForStart(adapterName: string, env: Env, connect?: ConnectAttempt): Promise<EgressWaitResult | undefined>;
/** The log line for a wait's result: info when it answered, warn when the App started without it. */
export declare function logEgressWait(logger: {
    info(o: object, m: string): void;
    warn(o: object, m: string): void;
}, r: EgressWaitResult | undefined): void;
