/** Longest string an event keeps; longer ones are cut. */
export declare const MAX_STRING = 8192;
export declare const REDACTED = "[redacted]";
/** The values of the env vars named like a secret (SECRET_ENV), longest first, each at least SECRET_MIN characters. */
export declare function secretValuesOf(env: Readonly<Record<string, string | undefined>>): string[];
/**
 * `text` as it may leave the process: the App's secret env values, then the
 * log redaction (with what `original`'s error chain quotes), then emails,
 * SendGrid keys, Bearer credentials and keyed credential assignments. Capped
 * at MAX_STRING. Never throws.
 */
export declare function scrubText(text: string, original: unknown, secrets: readonly string[]): string;
/** A copy of `value` with every string scrubbed and every SENSITIVE_KEY dropped, to MAX_DEPTH. Never throws. */
export declare function scrubValue(value: unknown, original: unknown, secrets: readonly string[], depth?: number): unknown;
type Obj = Record<string, unknown>;
/**
 * The event rebuilt from the allow-list above, every string scrubbed.
 * `original` is the thrown value (the hint's originalException), whose chain
 * says which quoted values to replace. Throws only if something truly
 * unexpected happens; the caller drops the event then (fails closed).
 */
export declare function scrubEvent(event: Obj, original: unknown, secrets: readonly string[]): Obj;
export {};
