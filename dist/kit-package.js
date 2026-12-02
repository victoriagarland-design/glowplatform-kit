import { createRequire } from "node:module";
const pkg = createRequire(import.meta.url)("../package.json");
export const KIT_PACKAGE = pkg.name;
export const KIT_REGISTRY = (KIT_PACKAGE.startsWith("@") ? pkg.publishConfig?.[`${KIT_PACKAGE.split("/")[0]}:registry`] : undefined) ?? pkg.publishConfig?.registry;
