/** FNV-1a (32-bit) of `text`: small, dependency-free and well spread for short ids. */
export declare function fnv1a(text: string): number;
/** A stable number in [0, n) for this App and purpose (`salt` keeps one App's schedules apart). */
export declare function spreadOf(appId: string, salt: string, n: number): number;
