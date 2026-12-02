export declare function compareCommand(args: string[]): Promise<number>;
/** --timing refuses to start with less than this left on the Shop's stored access token, past the Kit's margin. */
export declare const TOKEN_MIN_LEFT_MS: number;
/** What each side's number is, and why the two are not quite the same thing. Printed before the table and kept in the report. */
export declare function timingMeasures(endpoint: string, origin: string, shop: string, samples: number, timeoutMs: number): string[];
