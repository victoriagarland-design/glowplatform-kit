export function appDevDependencies(kit) {
    const pick = (from, name) => {
        const spec = from[name];
        if (!spec)
            throw new Error(`the Kit's package.json has no ${name}`);
        return spec;
    };
    return { "@types/node": pick(kit.devDependencies, "@types/node"), typescript: pick(kit.devDependencies, "typescript"), esbuild: pick(kit.dependencies, "esbuild") };
}
