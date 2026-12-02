import type { GadgetModelFile, GadgetModelSchema } from "./types.js";
export declare function parseGadgetSchema(source: string, file?: string): GadgetModelSchema;
/** Every `<modelsDir>/<model>/schema.gadget.ts`, sorted by model name. */
export declare function loadGadgetModels(modelsDir: string): GadgetModelFile[];
