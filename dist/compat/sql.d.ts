export declare class Sql {
    #private;
    readonly params: unknown[];
    /** A placeholder for `value`. */
    p(value: unknown): string;
    /** A fresh table alias. */
    alias(): string;
}
/** A quoted identifier. Manifest names are already snake_case; anything else is refused rather than escaped. */
export declare function q(name: string): string;
