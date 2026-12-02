import type { Manifest, ModelIR } from "./types.js";
/** Models in dependency order: a model comes after every model its foreign keys reach (self-references and omitted keys ignored). */
export declare function dependencyOrder(models: ModelIR[]): string[];
/**
 * Models the three Apps keep on purpose when a shop is redacted (their
 * redactionTargets comments: "Kept on purpose"). The map follows them; pass
 * `retain: []` to delete these too.
 */
export declare const DEFAULT_RETAIN: Record<string, string>;
export declare function buildManifest(app: string, models: ModelIR[], retain?: string[]): Manifest;
