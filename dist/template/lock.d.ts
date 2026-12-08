export { appDevDependencies } from "./dev-dependencies.js";
/** Where the Kit's tarball is and its sha512: the caller's own lockfile entry for this Kit version. */
export interface KitTarball {
    resolved: string;
    integrity: string;
}
export type LockEntry = Record<string, unknown>;
/** The Kit's entry (as npm writes it, minus resolved and integrity) and every other package an App installs. */
export interface LockBase {
    kit: LockEntry & {
        version: string;
    };
    packages: Record<string, LockEntry>;
}
/** Refuses a tarball that can't be this Kit version's: the lockfile would pin another Kit than package.json names. */
export declare function checkKitTarball(tarball: unknown, version: string, kit?: {
    name: string;
}): KitTarball;
/** The App's package-lock.json for its package.json, with the Kit at `kitTarball`. */
export declare function appLockfile(input: {
    appId: string;
    packageJson: {
        dependencies: Record<string, string>;
        devDependencies: Record<string, string>;
        engines: Record<string, string>;
    };
    kitPackage: string;
    kitVersion: string;
    kitTarball: KitTarball;
}, base?: LockBase): string;
