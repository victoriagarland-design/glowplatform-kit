import { readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { currentAppUrlOf } from "../compat/index.js";
import { corsHook, preflightHandler } from "./cors.js";
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"];
const ANY = "ANY";
const SOURCE_EXT = /\.(?:[cm]?[jt]s|[jt]sx)$/;
export const RESERVED_PATHS = ["/health", "/livez"];
export const RESERVED_PREFIXES = ["/_kit/", "/_files/"];
function segmentToPath(segment, file) {
    if (/^\[\.\.\.[A-Za-z0-9_]*\]$/.test(segment))
        return "*";
    const param = /^\[([A-Za-z_][A-Za-z0-9_]*)\]$/.exec(segment);
    if (param)
        return `:${param[1]}`;
    if (segment.includes("[") || segment.includes("]"))
        throw new Error(`route ${file}: unsupported segment ${JSON.stringify(segment)}`);
    return segment;
}
export function parseRouteFile(relPath) {
    const rel = relPath.split(path.sep).join("/");
    const parts = rel.split("/");
    const base = parts.pop();
    if (parts.includes("__tests__") || /\.(test|spec)\.[^.]+$/.test(base) || base.endsWith(".d.ts"))
        return { kind: "ignore" };
    if (!SOURCE_EXT.test(base))
        throw new Error(`route folder holds a non-source file: ${rel}`);
    const stem = base.replace(SOURCE_EXT, "");
    const dir = parts.join("/");
    if (stem === "+scope")
        return { kind: "scope", dir };
    const m = /^([A-Z]+)(?:-(.+))?$/.exec(stem);
    const method = m?.[1] ?? "";
    if (!m || (method !== ANY && !METHODS.includes(method))) {
        throw new Error(`not a Gadget route file name: ${rel} (expected <METHOD>.ts or <METHOD>-<path>.ts)`);
    }
    const rest = m[2];
    const segments = [...parts, ...(rest ? [rest] : [])].map((s) => segmentToPath(s, rel));
    return {
        kind: "route",
        dir,
        methods: method === ANY ? [...METHODS] : [method],
        url: "/" + segments.join("/"),
    };
}
export function isReservedPath(url) {
    return RESERVED_PATHS.includes(url) || RESERVED_PREFIXES.some((p) => url.startsWith(p) || url === p.slice(0, -1));
}
async function walk(dir, root, out) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        const abs = path.join(dir, entry.name);
        if (entry.isDirectory())
            await walk(abs, root, out);
        else if (entry.isFile())
            out.push(path.relative(root, abs));
    }
    return out;
}
function handlerOf(mod, file) {
    const fn = typeof mod === "function" ? mod : mod?.default;
    if (typeof fn !== "function")
        throw new Error(`route ${file} has no default export function`);
    return fn;
}
export async function routeFiles(root) {
    return (await walk(root, root, [])).sort().map((rel) => ({ rel: rel.split(path.sep).join("/"), file: path.join(root, rel) }));
}
export async function loadRoutes(app) {
    const modules = new Map();
    if (app.routesDir) {
        for (const { rel, file } of await routeFiles(path.resolve(app.root, app.routesDir)))
            modules.set(rel, () => import(pathToFileURL(file).href));
    }
    for (const [rel, mod] of Object.entries(app.routes ?? {})) {
        const key = rel.replace(/^\.?\//, "");
        if (modules.has(key))
            throw new Error(`route ${key} is defined in both routesDir and routes`);
        modules.set(key, async () => mod);
    }
    const routes = [];
    const scopes = new Map();
    const seen = new Map();
    for (const [file, load] of modules) {
        const parsed = parseRouteFile(file);
        if (parsed.kind === "ignore")
            continue;
        if (parsed.kind === "scope") {
            scopes.set(parsed.dir, handlerOf(await load(), file));
            continue;
        }
        if (isReservedPath(parsed.url)) {
            throw new Error(`route ${file} maps to ${parsed.url}, which the Kit serves itself; delete the App's copy`);
        }
        for (const method of parsed.methods) {
            const key = `${method} ${parsed.url}`;
            if (seen.has(key))
                throw new Error(`routes ${seen.get(key)} and ${file} both map to ${key}`);
            seen.set(key, file);
        }
        routes.push({ ...parsed, file, handler: handlerOf(await load(), file) });
    }
    return { routes, scopes };
}
function mountRoute(scope, route, kit, preflights, allRoutes) {
    const { cors, ...fastifyOptions } = (route.handler.options ?? {});
    const existingOnRequest = fastifyOptions.onRequest;
    const onRequest = cors
        ? [corsHook(cors), ...(existingOnRequest ? (Array.isArray(existingOnRequest) ? existingOnRequest : [existingOnRequest]) : [])]
        : existingOnRequest;
    scope.route({
        ...fastifyOptions,
        ...(onRequest ? { onRequest: onRequest } : {}),
        method: route.methods,
        url: route.url,
        handler: async (request, reply) => {
            const out = await route.handler({
                request,
                reply,
                api: kit.api,
                logger: request.log,
                config: kit.env,
                connections: kit.connections(),
                currentAppUrl: currentAppUrlOf(kit.env),
            });
            return reply.sent || out === reply ? reply : out;
        },
    });
    if (cors && !route.methods.includes("OPTIONS") && !preflights.has(route.url)) {
        const hasOwnOptions = allRoutes.some((r) => r.url === route.url && r.methods.includes("OPTIONS"));
        if (!hasOwnOptions) {
            preflights.add(route.url);
            const methods = allRoutes.filter((r) => r.url === route.url).flatMap((r) => r.methods);
            scope.options(route.url, preflightHandler(cors, [...new Set(methods)]));
        }
    }
}
export function routesModule() {
    return {
        name: "routes",
        async register(kit) {
            const { routes, scopes } = await loadRoutes(kit.app);
            if (kit.app.intelExport !== undefined && routes.some((route) => route.url === "/intel-export" && route.methods.includes("GET"))) {
                throw new Error("intelExport already serves GET /intel-export: delete api/routes/GET-intel-export.ts before enabling it");
            }
            if (!routes.length && !scopes.size)
                return;
            const dirs = new Set([""]);
            for (const d of [...routes.map((r) => r.dir), ...scopes.keys()]) {
                const parts = d ? d.split("/") : [];
                for (let i = 1; i <= parts.length; i++)
                    dirs.add(parts.slice(0, i).join("/"));
            }
            const children = (dir) => [...dirs].filter((d) => d !== dir && (dir === "" ? !d.includes("/") : d.startsWith(dir + "/") && !d.slice(dir.length + 1).includes("/"))).sort();
            const preflights = new Set();
            const mountDir = async (scope, dir) => {
                const plugin = scopes.get(dir);
                if (plugin)
                    await plugin(scope);
                for (const route of routes.filter((r) => r.dir === dir))
                    mountRoute(scope, route, kit, preflights, routes);
                for (const child of children(dir))
                    await scope.register(async (s) => mountDir(s, child));
            };
            await kit.fastify.register(async (s) => mountDir(s, ""));
            kit.logger.debug({ routes: routes.map((r) => `${r.methods.join(",")} ${r.url}`) }, "routes mounted");
        },
    };
}
