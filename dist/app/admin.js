import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import fastifyStatic from "@fastify/static";
import { injectMountMarker } from "../health/mount-marker.js";
import { appBridgeTagsIn, injectAppBridge, injectPreloads, openedByShopifyAdmin, planPreloads, readViteManifest } from "./admin-html.js";
import { setFrameAncestors } from "./frame-ancestors.js";
import { RESERVED_PATHS, RESERVED_PREFIXES } from "./routes.js";
import { KIT_PACKAGE } from "../kit-package.js";
function wantsIndex(request) {
    if (request.method !== "GET" && request.method !== "HEAD")
        return false;
    const pathname = request.url.split("?")[0] ?? "/";
    if (RESERVED_PATHS.includes(pathname) || RESERVED_PREFIXES.some((p) => pathname.startsWith(p)))
        return false;
    const last = pathname.split("/").pop() ?? "";
    if (last.includes("."))
        return false;
    const accept = String(request.headers.accept ?? "");
    return accept === "" || accept.includes("text/html") || accept.includes("*/*");
}
function servable(pathname) {
    if (/^\/index\.html(\.br|\.gz)?$/.test(pathname))
        return false;
    return !pathname.startsWith("/.vite/") && pathname !== "/.vite";
}
const COMPRESSED = /\.(br|gz)$/;
async function buildFiles(dist) {
    const entries = await readdir(dist, { recursive: true, withFileTypes: true });
    const files = new Set();
    const siblings = [];
    for (const e of entries) {
        if (!e.isFile())
            continue;
        const rel = "/" + path.relative(dist, path.join(e.parentPath, e.name)).split(path.sep).join("/");
        if (COMPRESSED.test(rel))
            siblings.push(rel);
        else
            files.add(rel);
    }
    const orphans = [];
    const stale = [];
    for (const sib of siblings) {
        const original = sib.replace(COMPRESSED, "");
        if (!files.has(original)) {
            orphans.push(sib);
            continue;
        }
        const [a, b] = await Promise.all([stat(path.join(dist, sib)), stat(path.join(dist, original))]);
        if (a.mtimeMs < b.mtimeMs)
            stale.push(sib);
    }
    return { files, compressed: siblings.length, orphans, stale };
}
function vary(reply, value) {
    const current = reply.getHeader("vary");
    const list = (Array.isArray(current) ? current.join(",") : String(current ?? "")).split(",").map((v) => v.trim()).filter(Boolean);
    if (!list.some((v) => v.toLowerCase() === value.toLowerCase()))
        list.push(value);
    reply.header("vary", list.join(", "));
}
function embeddedRequest(request) {
    return openedByShopifyAdmin(request.url) || String(request.headers["sec-fetch-dest"] ?? "").toLowerCase() === "iframe";
}
export function adminModule() {
    return {
        name: "admin",
        async register(kit) {
            const admin = kit.app.admin;
            if (!admin)
                return;
            const dist = path.resolve(kit.app.root, admin.dist);
            const indexPath = path.join(dist, "index.html");
            if (!(await stat(indexPath).catch(() => null))?.isFile()) {
                throw new Error(`admin.dist has no index.html: ${indexPath} (build the admin first)`);
            }
            let page = injectMountMarker(await readFile(indexPath, "utf8"), {
                appId: kit.app.id,
                release: kit.release,
                rootSelector: admin.rootSelector,
                settleMs: admin.settleMs,
                mountSignal: admin.mountSignal,
            });
            const build = await buildFiles(dist);
            if (build.orphans.length || build.stale.length) {
                kit.logger.warn({ orphans: build.orphans.slice(0, 20), stale: build.stale.slice(0, 20), dist }, "admin: the build holds precompressed files that do not match a current file (an outDir that was not emptied); orphans are not served, stale ones are older than their file: empty outDir before building (Vite's build.emptyOutDir)");
            }
            if (admin.preload !== false) {
                const found = await readViteManifest(dist);
                const extra = Array.isArray(admin.preload) ? admin.preload : [];
                if (found) {
                    const plan = planPreloads(found.manifest, extra);
                    if (plan.missing.length)
                        kit.logger.warn({ missing: plan.missing }, "admin: preload names chunks the Vite manifest does not have");
                    const absent = [...plan.modules, ...plan.styles].filter((f) => !build.files.has("/" + f.replace(/^\/+/, "")));
                    if (absent.length) {
                        kit.logger.warn({ absent: absent.slice(0, 20), manifest: found.path }, "admin: the Vite manifest names files the build does not have (a stale manifest); they are not preloaded");
                        plan.modules = plan.modules.filter((f) => !absent.includes(f));
                        plan.styles = plan.styles.filter((f) => !absent.includes(f));
                    }
                    page = injectPreloads(page, plan);
                }
                else if (extra.length) {
                    kit.logger.warn({ dist }, "admin: preload names chunks but the build has no Vite manifest (set build.manifest: true)");
                }
            }
            let embedded = page;
            if (admin.appBridge) {
                const envName = (typeof admin.appBridge === "object" && admin.appBridge.apiKeyEnv) || "SHOPIFY_API_KEY";
                const apiKey = kit.env[envName] ?? "";
                if (apiKey) {
                    const own = appBridgeTagsIn(page);
                    if (own.metas.length || own.scripts) {
                        kit.logger.warn({ metas: own.metas, scripts: own.scripts }, "admin: index.html has its own shopify-api-key meta or App Bridge script; the Kit replaces them with this deployment's key and one script (remove them from index.html)");
                    }
                    embedded = injectAppBridge(page, apiKey);
                }
                else
                    kit.logger.warn({ env: envName }, "admin: appBridge is on but its API key env is empty; serving the page without App Bridge");
            }
            if (!build.compressed) {
                kit.logger.info({ dist }, `admin: no precompressed assets (.br/.gz); add compressAssets() from ${KIT_PACKAGE}/compress to the Vite config`);
            }
            const sendIndex = (request, reply) => {
                setFrameAncestors(request, reply);
                vary(reply, "Sec-Fetch-Dest");
                return reply
                    .code(200)
                    .header("content-type", "text/html; charset=utf-8")
                    .header("cache-control", "no-cache")
                    .send(embeddedRequest(request) ? embedded : page);
            };
            kit.fastify.setNotFoundHandler((request, reply) => {
                if (wantsIndex(request))
                    return sendIndex(request, reply);
                return reply.code(404).send({ error: "Not Found", message: `Route ${request.method}:${request.url.split("?")[0]} not found`, statusCode: 404 });
            });
            await kit.fastify.register(fastifyStatic, {
                root: dist,
                prefix: "/",
                index: false,
                wildcard: true,
                preCompressed: true,
                allowedPath: (pathname) => servable(pathname) && build.files.has(pathname),
                setHeaders: (reply, filePath) => {
                    if (filePath.startsWith(path.join(dist, "assets") + path.sep)) {
                        reply.header("cache-control", "public, max-age=31536000, immutable");
                    }
                },
            });
            if (!kit.fastify.hasRoute({ method: "GET", url: "/" })) {
                kit.fastify.get("/", (request, reply) => sendIndex(request, reply));
            }
        },
    };
}
