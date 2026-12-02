import type { AppDefinition } from "../app/types.js";
export { serve, type ServeCommand } from "./serve.js";
export interface BundledModules {
    /** Action files found under `compat.actionsDir`, keyed as compat's `actions` map is (`actions/x.ts`, `models/m/actions/y.ts`). */
    actions: Record<string, unknown>;
    /** Route files found under `routesDir`, keyed as the `routes` map is (`quotes/[id]/GET.ts`). */
    routes: Record<string, unknown>;
}
/**
 * The App as a start from source would see it, with the scanned folders
 * replaced by the modules the bundle imported. The App's own `actions` and
 * `routes` maps keep their meaning: an `actions` entry still wins over a file
 * of the same name, and a route in both is still refused at start.
 */
export declare function bundledApp(app: AppDefinition, modules: BundledModules): AppDefinition;
/** A bundle's `main`: `start` (the default) or `worker`. Returns an exit code, or -1 while the server runs. */
export declare function runBundle(app: AppDefinition, argv: string[]): Promise<number>;
