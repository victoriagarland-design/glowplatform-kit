import type { ExportDatabase, ExportManifest, ExportSource } from "./types.js";
/**
 * Refuse the run, before it writes anything, when two Shop ids share a myshopify domain once lower-cased.
 * Gadget's rows are what the export will write; a Kit row whose id Gadget does not have stays as it is, so
 * it counts too. The caller installs the run's request gate on `source` first, so its retries count too.
 * Nothing to check when the run does not import the Shop model or the App's Shop has no domain field.
 */
export declare function refuseDuplicateShopDomains(db: Pick<ExportDatabase, "query">, source: ExportSource, manifest: ExportManifest, models: string[]): Promise<void>;
