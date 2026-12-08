import { createRequire } from "node:module";
const pkg = createRequire(import.meta.url)("../package.json");
export const KIT_PACKAGE = pkg.name;
export const KIT_REGISTRY = (KIT_PACKAGE.startsWith("@") ? pkg.publishConfig?.[`${KIT_PACKAGE.split("/")[0]}:registry`] : undefined) ?? pkg.publishConfig?.registry;
export const KIT_INSTALL_REGISTRY = KIT_REGISTRY?.replace(/[^/]+\/$/, "npm-all/");
export const PUBLIC_KIT_PACKAGE = "@glowplatform/kit";
export function kitRef(name = KIT_PACKAGE) {
    if (name === KIT_PACKAGE)
        return { name, registry: KIT_INSTALL_REGISTRY };
    if (name === PUBLIC_KIT_PACKAGE)
        return { name, registry: undefined };
    throw new Error(`kitPackage must be ${JSON.stringify(KIT_PACKAGE)} or ${JSON.stringify(PUBLIC_KIT_PACKAGE)}, not ${JSON.stringify(name)}`);
}
