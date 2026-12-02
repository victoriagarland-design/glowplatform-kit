import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseRouteFile, routeFiles } from "../app/routes.js";
import { actionFiles } from "../compat/actions.js";
import { KIT_VERSION } from "../health/index.js";
import { KIT_PACKAGE } from "../kit-package.js";
import { BUNDLE_DIR, BUNDLE_FILE, BUNDLE_RECORD_VERSION, listTree, RECORD_FILE } from "../runtime/pick-bundle.js";
import { appModulePath, loadAppModule } from "../runtime/start.js";
export { KIT_PACKAGE };
const ENTRY_FILE = "entry.mjs";
const MAX_PASSES = 8;
const posix = (p) => p.split(path.sep).join("/");
const dotRel = (from, to) => {
    const r = posix(path.relative(from, to));
    return r.startsWith("../") ? r : `./${r}`;
};
export function packageOf(file) {
    const parts = file.split(path.sep);
    const i = parts.lastIndexOf("node_modules");
    if (i < 0 || i + 1 >= parts.length)
        return null;
    const scoped = parts[i + 1].startsWith("@");
    const name = scoped ? `${parts[i + 1]}/${parts[i + 2]}` : parts[i + 1];
    return { name, root: parts.slice(0, i + (scoped ? 3 : 2)).join(path.sep) };
}
export function bareName(spec) {
    if (spec.startsWith(".") || spec.startsWith("/") || spec.startsWith("node:") || /^[a-z]+:/.test(spec))
        return null;
    const parts = spec.split("/");
    return spec.startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
}
const BANNER = `import { createRequire as __glowCreateRequire } from "node:module";
import { fileURLToPath as __glowFileURLToPath, pathToFileURL as __glowPathToFileURL } from "node:url";
import { dirname as __glowDirname, resolve as __glowResolve } from "node:path";
const require = __glowCreateRequire(import.meta.url);
const __glowBundleDir = __glowDirname(__glowFileURLToPath(import.meta.url));
function __glowLoc(rel) {
  const filename = __glowResolve(__glowBundleDir, rel);
  return { filename, dirname: __glowDirname(filename), url: __glowPathToFileURL(filename).href };
}`;
const LOADERS = { ".ts": "ts", ".mts": "ts", ".cts": "ts", ".tsx": "tsx", ".js": "js", ".mjs": "js", ".cjs": "js", ".jsx": "jsx" };
export async function anchorLocations(source, rel, loader, id, tsconfigRaw) {
    if (!/import\.meta|__dirname|__filename/.test(source))
        return null;
    const esbuild = await import("esbuild");
    const meta = `__glowMeta${id}`;
    const define = {
        "import.meta": meta,
        "import.meta.resolve": UNANCHORABLE,
        __dirname: `${meta}.dirname`,
        __filename: `${meta}.filename`,
    };
    let code;
    try {
        ({ code } = await esbuild.transform(source, { loader, logLevel: "silent", define, ...(tsconfigRaw ? { tsconfigRaw } : {}) }));
    }
    catch (error) {
        if (!tsconfigRaw)
            throw error;
        ({ code } = await esbuild.transform(source, { loader, logLevel: "silent", define }));
    }
    const leftover = new RegExp(`\\b${UNANCHORABLE}\\b`).test(code) ? ["import.meta.resolve"] : [];
    if (!code.includes(meta))
        return { contents: code, leftover };
    const bang = /^#![^\n]*\n/.exec(code)?.[0] ?? "";
    return { contents: `${bang}var ${meta} = __glowLoc(${JSON.stringify(rel)});\n${code.slice(bang.length)}`, leftover };
}
const UNANCHORABLE = "__glowUnanchorable";
function unbundleable(source) {
    if (/\brequire\.resolve\s*\(/.test(source))
        return "resolves files with require.resolve";
    return null;
}
export async function buildBundle(opts = {}) {
    const started = Date.now();
    const cwd = path.resolve(opts.cwd ?? process.cwd());
    const appFile = appModulePath(opts.entry, cwd);
    const outDir = path.resolve(cwd, opts.outDir ?? BUNDLE_DIR);
    if (path.relative(cwd, outDir).startsWith(".."))
        throw new Error(`glow-kit build: --out must be inside ${cwd} (the bundle loads node_modules and the App's files relative to itself)`);
    const app = await loadAppModule(appFile, cwd);
    const actionsBase = app.compat && app.compat.actionsDir !== null ? path.resolve(app.root, app.compat.actionsDir ?? "api") : null;
    const routesRoot = app.routesDir ? path.resolve(app.root, app.routesDir) : null;
    const actions = actionsBase ? await actionFiles(actionsBase) : [];
    const routes = routesRoot ? (await routeFiles(routesRoot)).filter((r) => parseRouteFile(r.rel).kind !== "ignore") : [];
    const scanned = [...(actionsBase ? [path.join(actionsBase, "actions"), path.join(actionsBase, "models")] : []), ...(routesRoot ? [routesRoot] : [])].map((dir) => ({
        dir: posix(path.relative(cwd, dir)),
        files: listTree(dir),
    }));
    if (scanned.some((s) => s.dir.startsWith("../")))
        throw new Error(`glow-kit build: the App's action and route folders must be inside ${cwd}`);
    let tsconfigRaw;
    try {
        tsconfigRaw = readFileSync(path.join(cwd, "tsconfig.json"), "utf8");
    }
    catch {
        tsconfigRaw = undefined;
    }
    mkdirSync(outDir, { recursive: true });
    const entryFile = path.join(outDir, ENTRY_FILE);
    const imp = (file) => JSON.stringify(dotRel(outDir, file));
    const lines = [
        "// Generated by `glow-kit build`. Do not edit: rebuild.",
        `import { realpathSync } from "node:fs";`,
        `import { pathToFileURL } from "node:url";`,
        `import { bundledApp, runBundle } from "${KIT_PACKAGE}/runtime";`,
        `import * as appModule from ${imp(appFile)};`,
        ...actions.map((a, i) => `import * as a${i} from ${imp(a.file)};`),
        ...routes.map((r, i) => `import * as r${i} from ${imp(r.file)};`),
        `export const app = bundledApp(appModule.default ?? appModule.app, {`,
        `  actions: {${actions.map((a, i) => `\n    ${JSON.stringify(a.rel)}: a${i},`).join("")}\n  },`,
        `  routes: {${routes.map((r, i) => `\n    ${JSON.stringify(r.rel)}: r${i},`).join("")}\n  },`,
        `});`,
        `export function main(argv) {`,
        `  return runBundle(app, argv);`,
        `}`,
        `// Run directly: node ${posix(path.relative(cwd, path.join(outDir, BUNDLE_FILE)))} [start|worker]`,
        `if (process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url) {`,
        `  main(process.argv.slice(2)).then((code) => { if (code >= 0) process.exit(code); }, (error) => { process.stderr.write(\`glow-kit: \${error?.stack ?? error}\\n\`); process.exit(1); });`,
        `}`,
        "",
    ];
    writeFileSync(entryFile, lines.join("\n"));
    const esbuild = await import("esbuild");
    const outfile = path.join(outDir, BUNDLE_FILE);
    const external = new Map();
    const missing = new Set();
    let result;
    let passes = 0;
    for (; passes < MAX_PASSES;) {
        passes++;
        const flagged = new Map();
        let nextMeta = 0;
        const appLeftovers = [];
        const plugin = {
            name: "glow-kit-build",
            setup(build) {
                build.onResolve({ filter: /.*/ }, async (args) => {
                    if (args.pluginData?.glowKit)
                        return undefined;
                    const name = bareName(args.path);
                    if (!name)
                        return undefined;
                    if (missing.has(args.path))
                        return { path: args.path, external: true };
                    if (!external.has(name))
                        return undefined;
                    const r = await build.resolve(args.path, { resolveDir: args.resolveDir, kind: args.kind, importer: args.importer, pluginData: { glowKit: true } });
                    if (r.errors.length || !r.path)
                        return { path: args.path, external: true };
                    return { path: dotRel(outDir, r.path), external: true };
                });
                build.onLoad({ filter: /\.(?:[cm]?[jt]s|[jt]sx)$/ }, async (args) => {
                    if (args.path === entryFile)
                        return undefined;
                    const { readFile } = await import("node:fs/promises");
                    const source = await readFile(args.path, "utf8");
                    const pkg = packageOf(args.path);
                    if (pkg && pkg.name !== KIT_PACKAGE) {
                        const why = unbundleable(source);
                        if (why)
                            flagged.set(pkg.name, why);
                    }
                    const anchored = await anchorLocations(source, dotRel(outDir, args.path), LOADERS[path.extname(args.path)] ?? "js", nextMeta++, pkg ? undefined : tsconfigRaw);
                    if (!anchored)
                        return undefined;
                    if (anchored.leftover.length) {
                        if (pkg && pkg.name !== KIT_PACKAGE)
                            flagged.set(pkg.name, `uses ${[...new Set(anchored.leftover)].join(", ")}`);
                        else
                            appLeftovers.push(`${posix(path.relative(cwd, args.path))}: ${[...new Set(anchored.leftover)].join(", ")}`);
                    }
                    return { contents: anchored.contents, loader: "js", resolveDir: path.dirname(args.path) };
                });
            },
        };
        let failed = [];
        try {
            result = await esbuild.build({
                absWorkingDir: cwd,
                entryPoints: [entryFile],
                outfile,
                bundle: true,
                platform: "node",
                format: "esm",
                target: "node22",
                keepNames: true,
                sourcemap: "linked",
                metafile: true,
                logLevel: "silent",
                banner: { js: BANNER },
                loader: { ".node": "empty" },
                plugins: [plugin],
            });
        }
        catch (error) {
            failed = error.errors ?? [];
            if (!failed.length)
                throw error;
        }
        const before = external.size + missing.size;
        for (const e of failed) {
            const m = /^Could not resolve "([^"]+)"/.exec(e.text);
            const importer = e.location?.file ? path.resolve(cwd, e.location.file) : null;
            if (m && importer && packageOf(importer))
                missing.add(m[1]);
        }
        for (const w of result?.warnings ?? []) {
            const file = w.location?.file ? path.resolve(cwd, w.location.file) : null;
            const pkg = file ? packageOf(file) : null;
            if (!pkg || pkg.name === KIT_PACKAGE)
                continue;
            if (/require|import\(\)|dynamic|cannot be bundled/i.test(w.text))
                external.set(pkg.name, `computed module name (${w.text})`);
        }
        for (const [name, why] of flagged)
            external.set(name, why);
        for (const input of Object.keys(result?.metafile.inputs ?? {})) {
            if (!input.endsWith(".node"))
                continue;
            const pkg = packageOf(path.resolve(cwd, input));
            if (pkg)
                external.set(pkg.name, "native addon");
        }
        if (appLeftovers.length)
            throw new Error(`glow-kit build: the App's code uses import.meta in a way the bundle cannot keep; use import.meta.url, dirname or filename:\n  ${appLeftovers.join("\n  ")}`);
        const unresolved = failed.filter((e) => !(/^Could not resolve "([^"]+)"/.test(e.text) && e.location?.file && packageOf(path.resolve(cwd, e.location.file))));
        if (unresolved.length)
            throw new Error(`glow-kit build: esbuild failed:\n  ${unresolved.map((e) => `${e.location ? `${e.location.file}:${e.location.line}: ` : ""}${e.text}`).join("\n  ")}`);
        if (external.size + missing.size === before && !failed.length && result)
            break;
        result = undefined;
    }
    if (!result)
        throw new Error(`glow-kit build: no stable bundle after ${MAX_PASSES} passes (left out so far: ${[...external.keys(), ...missing].join(", ")})`);
    if (external.has(KIT_PACKAGE))
        throw new Error("glow-kit build: the Kit itself cannot be bundled");
    const inputs = Object.keys(result.metafile.inputs).map((i) => path.resolve(cwd, i));
    const own = inputs.filter((f) => !packageOf(f) && !f.startsWith(outDir + path.sep));
    const watched = [...own, ...["package.json", "package-lock.json"].map((f) => path.join(cwd, f))].filter((f) => {
        try {
            return statSync(f).isFile();
        }
        catch {
            return false;
        }
    });
    const record = {
        v: BUNDLE_RECORD_VERSION,
        entry: posix(path.relative(cwd, appFile)),
        bundle: posix(path.relative(cwd, outfile)),
        kit: KIT_VERSION,
        builtAt: new Date().toISOString(),
        inputs: [...new Set(watched)].sort().map((f) => {
            const s = statSync(f);
            return [posix(path.relative(cwd, f)), s.size, s.mtimeMs];
        }),
        scanned,
        external: [
            ...[...external].map(([name, why]) => ({ name, why })),
            ...[...missing].map((name) => ({ name, why: "optional, not installed" })),
        ].sort((a, b) => a.name.localeCompare(b.name)),
    };
    writeFileSync(path.join(outDir, RECORD_FILE), JSON.stringify(record, null, 2) + "\n");
    return {
        bundle: outfile,
        record,
        bytes: statSync(outfile).size,
        actions: actions.length,
        routes: routes.length,
        files: { app: own.length, other: inputs.length - own.length },
        passes,
        ms: Date.now() - started,
    };
}
