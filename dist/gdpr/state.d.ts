export type InstallState = "installed" | "uninstalled" | "unknown";
/** "installed", "uninstalled", or "unknown" for anything else (null, a missing row, another state, a typo). */
export declare function readInstallState(value: unknown): InstallState;
