import { KIT_PACKAGE } from "../kit-package.js";
import { type BundleRecord } from "../runtime/pick-bundle.js";
export { KIT_PACKAGE };
export interface BuildOptions {
    /** The App's directory (default process.cwd()); the bundle's paths are relative to it. */
    cwd?: string;
    /** The App module (default: app.js / app.mjs / app.ts / dist/app.js in cwd, as `start` picks). */
    entry?: string;
    /** Where the bundle goes, inside cwd (default `.glow-kit`). */
    outDir?: string;
}
export interface BuildResult {
    bundle: string;
    record: BundleRecord;
    bytes: number;
    actions: number;
    routes: number;
    /** Source files bundled: the App's own, and the rest (the Kit and dependencies). */
    files: {
        app: number;
        other: number;
    };
    passes: number;
    ms: number;
}
/** The package a file in node_modules belongs to: its name and root folder. */
export declare function packageOf(file: string): {
    name: string;
    root: string;
} | null;
/** A bare specifier's package name (`pkg`, `@scope/pkg`), or null for a path or a builtin. */
export declare function bareName(spec: string): string | null;
/**
 * Point a module's location lookups at its original file, syntax-aware: esbuild
 * itself rewrites the module (`transform` with `define`), so only real
 * `import.meta` expressions and free `__dirname` / `__filename` references
 * change. A string or template literal that spells them is left alone, and a
 * local binding of the same name shadows the define as it shadows the global.
 * `id` names the module's location object (`__glowMeta<id>`), declared first in
 * the returned code. `leftover` lists the uses it cannot anchor
 * (`import.meta.resolve`): the module still needs a file layout the bundle does
 * not have. Returns null when the module has no such lookup (by a cheap text
 * test first; esbuild then decides).
 */
export declare function anchorLocations(source: string, rel: string, loader: "ts" | "tsx" | "js" | "jsx", id: number, tsconfigRaw?: string): Promise<{
    contents: string;
    leftover: string[];
} | null>;
export declare function buildBundle(opts?: BuildOptions): Promise<BuildResult>;
