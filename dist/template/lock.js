import { LOCK_BASE } from "./lock-base.js";
import { PUBLIC_KIT_PACKAGE } from "../kit-package.js";
export { appDevDependencies } from "./dev-dependencies.js";
const SHA512 = /^sha512-[A-Za-z0-9+/]{86}==$/;
export function checkKitTarball(tarball, version, kit) {
    const t = (tarball ?? {});
    if (typeof t.integrity !== "string" || !SHA512.test(t.integrity))
        throw new Error("kitTarball.integrity must be one sha512 integrity (sha512-<base64>)");
    const r = t.resolved;
    let ok = false;
    if (typeof r === "string" && r.endsWith(`-${version}.tgz`)) {
        if (r.startsWith("file:"))
            ok = !r.slice(5).split("/").some((s) => s === "" || s === "." || s === "..");
        else {
            try {
                const u = new URL(r);
                ok = u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash && u.href === r && /\/-\/[^/]/.test(u.pathname);
            }
            catch { }
        }
    }
    if (!ok)
        throw new Error(`kitTarball.resolved must be an https registry tarball (…/-/…-${version}.tgz) or a relative file: tarball of this Kit's version ${version}, not ${JSON.stringify(r)}`);
    const npmjs = kit?.name === PUBLIC_KIT_PACKAGE ? `https://registry.npmjs.org/${PUBLIC_KIT_PACKAGE}/-/kit-${version}.tgz` : null;
    if (npmjs && r !== npmjs)
        throw new Error(`kitTarball.resolved for ${PUBLIC_KIT_PACKAGE} must be its npmjs tarball ${npmjs}, not ${JSON.stringify(r)}`);
    return { resolved: r, integrity: t.integrity };
}
const sorted = (deps) => Object.fromEntries(Object.entries(deps).sort(([a], [b]) => a.localeCompare(b, "en")));
export function appLockfile(input, base = LOCK_BASE) {
    const { appId, packageJson, kitPackage, kitVersion, kitTarball } = input;
    if (base.kit.version !== kitVersion)
        throw new Error(`the template's lock base is for Kit ${base.kit.version}, not ${kitVersion}: run npm run template-lock`);
    const { version, ...kitRest } = base.kit;
    const kitKey = `node_modules/${kitPackage}`;
    const packages = { ...base.packages, [kitKey]: { version, resolved: kitTarball.resolved, integrity: kitTarball.integrity, ...kitRest } };
    const keys = Object.keys(packages).sort((a, b) => a.localeCompare(b, "en"));
    const lock = {
        name: appId,
        version: "0.0.0",
        lockfileVersion: 3,
        requires: true,
        packages: {
            "": { name: appId, version: "0.0.0", dependencies: sorted(packageJson.dependencies), devDependencies: sorted(packageJson.devDependencies), engines: packageJson.engines },
            ...Object.fromEntries(keys.map((k) => [k, packages[k]])),
        },
    };
    return JSON.stringify(lock, null, 2) + "\n";
}
