import { type ConvertOptions } from "./convert.js";
import type { GadgetModelFile, Manifest, ModelIR, Warning } from "./types.js";
export interface PortSchemaOptions extends ConvertOptions {
    app: string;
    /** Models shop/redact keeps (default: shopifyShop, shopifyAppSubscription, shopifyGdprRequest, as the Apps do). */
    retain?: string[];
}
export interface PortSchemaResult {
    files: {
        "schema.ts": string;
        "manifest.ts": string;
        "report.json": string;
        "drizzle.config.ts": string;
    };
    models: ModelIR[];
    manifest: Manifest;
    warnings: Warning[];
}
export declare function portSchema(files: GadgetModelFile[], options: PortSchemaOptions): PortSchemaResult;
/** `modelsDir` is the App's `api/models`. Writes the four files into `outDir` and returns the result. */
export declare function portSchemaFromDir(modelsDir: string, outDir: string, options: PortSchemaOptions): PortSchemaResult;
/** The file an App keeps next to port-schema's output, read on every run (`--config` overrides). */
export declare const PORT_SCHEMA_CONFIG = "port-schema.json";
/**
 * What an App's `port-schema.json` says, as options. The only setting today:
 *
 *     { "foreignKeys": { "omit": { "<model>.<field>": "<why Gadget's missing key is relied on>" } } }
 *
 * Unknown keys stop the run, so a typo never silently keeps a key.
 */
export declare function readPortSchemaConfig(file: string): Pick<ConvertOptions, "omitForeignKeys">;
