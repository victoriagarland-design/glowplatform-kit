import type { AppDefinition, AppOptions } from "./types.js";
/**
 * Declare an App. Pure: it validates and freezes the options; nothing starts
 * until `glow-kit start` (or the test harness) loads the module.
 *
 * ```ts
 * // app.ts
 * import { defineApp } from "<the Kit package>/app";
 * export default defineApp({
 *   id: "priceglow",
 *   root: import.meta.dirname,
 *   routesDir: "api/routes",
 *   admin: { dist: "web/dist" },
 *   requiredEnv: ["SENDGRID_API_KEY"],
 * });
 * ```
 */
export declare function defineApp(options: AppOptions): AppDefinition;
export declare function isAppDefinition(value: unknown): value is AppDefinition;
