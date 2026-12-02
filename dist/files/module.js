import { Transform } from "node:stream";
import { assertValidKey, PUBLIC_PATH, PUBLIC_PREFIX, servableType, servesSignedRequests } from "./index.js";
export const FILES_PREFIX = "/_files/";
export const LOCAL_FILES_PATH = "/_files/local/";
export const IMMUTABLE = "public, max-age=31536000, immutable";
export const NO_STORE = "private, no-store";
const CACHEABLE_STATUS = new Set([200, 203, 204, 206, 304]);
export function isFilesPath(rawUrl) {
    const raw = (rawUrl ?? "").split("?")[0];
    let decoded;
    try {
        decoded = decodeURIComponent(raw);
    }
    catch {
        decoded = raw.replace(/%5f/gi, "_");
    }
    return /^\/+_files(\/|$)/.test(decoded.replace(/\/{2,}/g, "/"));
}
const ROUTE = Symbol("kitFilesRoute");
const GUARDED = Symbol("kitFilesGuarded");
function headerObject(h) {
    if (!Array.isArray(h))
        return { ...h };
    const out = {};
    const pairs = Array.isArray(h[0]) ? h : [];
    if (!pairs.length)
        for (let i = 0; i + 1 < h.length; i += 2)
            pairs.push([String(h[i]), h[i + 1]]);
    for (const [k, v] of pairs) {
        const prev = out[k];
        out[k] = prev === undefined ? v : [].concat(prev, v);
    }
    return out;
}
export function guardFilesResponse(req, res) {
    const r = res;
    if (r[GUARDED])
        return;
    r[GUARDED] = true;
    const writeHead = res.writeHead;
    res.writeHead = function (statusCode, ...rest) {
        const info = req[ROUTE];
        if (!(info?.url?.startsWith(FILES_PREFIX) || isFilesPath(req.url)))
            return writeHead.call(this, statusCode, ...rest);
        const reason = typeof rest[0] === "string" ? rest[0] : undefined;
        const headers = headerObject(reason === undefined ? rest[0] : rest[1]);
        let current = this.getHeader("cache-control");
        for (const k of Object.keys(headers))
            if (k.toLowerCase() === "cache-control") {
                current = headers[k];
                delete headers[k];
            }
        const value = filesCacheControl(statusCode, info?.declaredPublic === true, current === undefined ? undefined : Array.isArray(current) ? current.join(", ") : String(current));
        this.removeHeader("cache-control");
        headers["cache-control"] = value;
        if (value.startsWith("public")) {
            this.removeHeader("set-cookie");
            for (const k of Object.keys(headers))
                if (k.toLowerCase() === "set-cookie")
                    delete headers[k];
        }
        return reason === undefined ? writeHead.call(this, statusCode, headers) : writeHead.call(this, statusCode, reason, headers);
    };
}
const OWN_ROUTES = new WeakSet();
export function filesRoute(fastify, route) {
    OWN_ROUTES.add(route.handler);
    fastify.route(route);
}
export function filesCacheControl(status, declaredPublic, current) {
    if (!CACHEABLE_STATUS.has(status))
        return NO_STORE;
    if (declaredPublic)
        return current && /(^|,)\s*public\s*(,|$)/i.test(current) ? current : IMMUTABLE;
    const kept = (current ?? "")
        .split(",")
        .map((d) => d.trim())
        .filter((d) => d && !/^(public|private|s-maxage\s*=.*|proxy-revalidate)$/i.test(d));
    return ["private", ...kept].join(", ");
}
const SANDBOX_CSP = "sandbox; default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";
const PDF = "application/pdf";
export const INLINE_TYPES = /^((image|video|audio)\/(?![^;/]*xml)[^;/]+|text\/plain|application\/pdf)(; charset=[^;]+)?$/;
export function fileServingHeaders(contentType, opts = {}) {
    const type = servableType(contentType);
    return { type, inline: INLINE_TYPES.test(type) && opts.inline !== false, csp: type === PDF ? undefined : SANDBOX_CSP };
}
function fileHeaders(reply, info, opts = {}) {
    const served = fileServingHeaders(info.contentType, opts);
    reply.header("content-type", served.type);
    reply.header("content-length", String(info.size));
    reply.header("etag", `"${info.crc32c}-${info.size}"`);
    reply.header("x-content-type-options", "nosniff");
    if (served.csp)
        reply.header("content-security-policy", served.csp);
    const name = opts.fileName ?? info.key.split("/").pop();
    const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
    reply.header("content-disposition", `${served.inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`);
}
function notFound(reply) {
    return reply.code(404).send({ error: "Not Found", message: "no such file", statusCode: 404 });
}
async function sendFile(store, key, request, reply, opts = {}) {
    const info = await store.stat(key);
    if (!info)
        return notFound(reply);
    if (request.headers["if-none-match"] === `"${info.crc32c}-${info.size}"`) {
        fileHeaders(reply, info, opts);
        reply.removeHeader("content-length");
        return reply.code(304).send();
    }
    const stream = await store.getStream(key);
    if (!stream)
        return notFound(reply);
    fileHeaders(reply, info, opts);
    return reply.code(200).send(stream);
}
class SizeLimit extends Transform {
    min;
    max;
    bytes = 0;
    constructor(min, max) {
        super();
        this.min = min;
        this.max = max;
    }
    _transform(chunk, _enc, done) {
        this.bytes += chunk.length;
        if (this.bytes > this.max)
            return done(Object.assign(new Error("upload is larger than the signed range allows"), { code: "EntityTooLarge" }));
        done(null, chunk);
    }
    _flush(done) {
        if (this.bytes < this.min)
            return done(Object.assign(new Error("upload is smaller than the signed range allows"), { code: "EntityTooSmall" }));
        done();
    }
}
export function filesModule() {
    return {
        name: "files",
        async register(kit) {
            kit.fastify.server?.prependListener?.("request", guardFilesResponse);
            kit.fastify.addHook("onRequest", async (request, reply) => {
                request.raw[ROUTE] = {
                    url: request.routeOptions.url,
                    declaredPublic: request.routeOptions.config?.files?.cache === "public",
                };
                guardFilesResponse(request.raw, reply.raw);
            });
            kit.fastify.addHook("onRoute", (route) => {
                const url = route.url ?? route.path;
                if (typeof url === "string" && isFilesPath(url) && !OWN_ROUTES.has(route.handler))
                    throw new Error(`${route.method} ${url}: routes under /_files/ belong to the Kit's files module; register one with filesRoute() so its responses keep the /_files cache rule`);
            });
            filesRoute(kit.fastify, {
                method: "GET",
                url: `${PUBLIC_PATH}*`,
                config: { files: { cache: "public" } },
                handler: async (request, reply) => {
                    const key = PUBLIC_PREFIX + request.params["*"];
                    try {
                        assertValidKey(key);
                    }
                    catch {
                        return notFound(reply);
                    }
                    return sendFile(kit.files(), key, request, reply);
                },
            });
            const store = kit.files();
            if (!servesSignedRequests(store))
                return;
            if (!kit.env.GLOW_APP_URL?.trim()) {
                kit.fastify.addHook("onListen", async function () {
                    const address = this.server.address();
                    if (address && typeof address === "object") {
                        const host = address.address === "0.0.0.0" || address.address === "::" ? "127.0.0.1" : address.address;
                        store.bindOrigin?.(`http://${host.includes(":") ? `[${host}]` : host}:${address.port}`);
                    }
                });
            }
            await kit.fastify.register(async (scope) => {
                scope.removeAllContentTypeParsers();
                scope.addContentTypeParser("*", (_request, _payload, done) => done(null, undefined));
                const check = (request, method) => store.checkSignedRequest({ method, key: request.params["*"], query: request.query, headers: request.headers });
                filesRoute(scope, {
                    method: "GET",
                    url: `${LOCAL_FILES_PATH}*`,
                    handler: async (req, reply) => {
                        const request = req;
                        const result = check(request, "GET");
                        if (!result.ok)
                            return reply.code(result.status).send({ error: result.code, message: result.message });
                        return sendFile(store, request.params["*"], request, reply, { fileName: result.fileName, inline: result.inline || undefined });
                    },
                });
                filesRoute(scope, { method: "PUT", url: `${LOCAL_FILES_PATH}*`, handler: async (req, reply) => {
                        const request = req;
                        const result = check(request, "PUT");
                        if (!result.ok) {
                            request.raw.resume();
                            return reply.code(result.status).send({ error: result.code, message: result.message });
                        }
                        const min = result.minBytes ?? 0;
                        const max = result.maxBytes ?? Number.MAX_SAFE_INTEGER;
                        const declared = Number(request.headers["content-length"]);
                        if (Number.isFinite(declared) && (declared > max || declared < min)) {
                            request.raw.resume();
                            return reply.code(400).send({ error: declared > max ? "EntityTooLarge" : "EntityTooSmall", message: `the upload must be ${min} to ${max} bytes` });
                        }
                        const limit = new SizeLimit(min, max);
                        try {
                            const type = result.contentType ?? (typeof request.headers["content-type"] === "string" ? request.headers["content-type"] : undefined);
                            request.raw.on("error", (error) => limit.destroy(error));
                            await store.put(request.params["*"], request.raw.pipe(limit), { contentType: type });
                        }
                        catch (error) {
                            const code = error.code;
                            if (code === "EntityTooLarge" || code === "EntityTooSmall") {
                                request.raw.resume();
                                return reply.code(400).send({ error: code, message: `the upload must be ${min} to ${max} bytes` });
                            }
                            throw error;
                        }
                        return reply.code(200).send();
                    } });
            });
        },
    };
}
