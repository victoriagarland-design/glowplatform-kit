/** console.error when the two versions differ. Once per page; `force` for tests. */
export declare function checkReactVersions(react?: string, dom?: string, force?: boolean): boolean;
/** Test hook: forget that the check ran. */
export declare function resetReactVersionCheck(): void;
