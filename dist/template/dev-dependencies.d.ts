interface KitPackageJson {
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
}
/** The template's devDependencies: the Kit's own typescript and @types/node, and the esbuild it runs on. */
export declare function appDevDependencies(kit: KitPackageJson): Record<string, string>;
export {};
