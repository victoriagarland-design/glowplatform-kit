export type Rule = "cloud-sql-library" | "secret-manager-library" | "google-cloud-library" | "kit-adapter-import" | "kit-testing-import" | "dynamic-import" | "db-config-env";
export interface Violation {
    file: string;
    line: number;
    rule: Rule;
    detail: string;
}
export interface ForbiddenImport {
    rule: Rule;
    test: RegExp;
    why: string;
    /** Also forbidden as a package.json dependency. */
    dependency: boolean;
}
/** Checked in order; the first rule that matches a specifier wins. */
export declare const FORBIDDEN_IMPORTS: ReadonlyArray<ForbiddenImport>;
/** Test files, where glow-kit/testing is allowed. */
export declare function isTestFile(file: string): boolean;
/** Database settings App code must not read: everything but DATABASE_URL. */
export declare const DB_CONFIG_ENV: RegExp;
export declare const ALLOWED_DB_ENV: Set<string>;
export declare function isForbiddenDbEnv(name: string): boolean;
/** Blank out comments, keeping strings and line breaks (so offsets map to lines). */
export declare function stripComments(src: string): string;
export declare function checkSource(file: string, source: string): Violation[];
/** Check every source file under `dir`, plus the dependencies in its package.json. */
export declare function checkPortability(dir: string): Promise<Violation[]>;
export declare function formatViolations(violations: Violation[]): string;
