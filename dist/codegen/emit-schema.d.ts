import type { ModelIR } from "./types.js";
export declare function exportName(model: string): string;
export declare function emitModel(m: ModelIR): string;
export declare function emitSchema(app: string, models: ModelIR[], importOrder: string[]): string;
