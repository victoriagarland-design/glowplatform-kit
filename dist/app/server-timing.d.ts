/** The phase names; the header holds nothing else. */
export declare const TIMING_PHASES: readonly ["auth", "lifecycle", "shop", "db", "handler"];
export type TimingPhase = (typeof TIMING_PHASES)[number];
/** Mark a request's arrival (the route's onRequest); phases recorded before it still count, total is from here. */
export declare function startTiming(request: object): void;
/** Time `fn` as `phase` of the request (added to any earlier time in the same phase). */
export declare function timed<T>(request: object, phase: TimingPhase, fn: () => Promise<T>): Promise<T>;
/** The `Server-Timing` value for the request: each recorded phase in TIMING_PHASES order, then total. */
export declare function serverTiming(request: object): string;
