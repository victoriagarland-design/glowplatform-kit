import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { link, mkdir, open, readdir, readFile, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { assertValidKey, assertValidPrefix, crc32c, crc32cBase64, FileChangedError, FileExistsError, FileNotFoundError, isPublicKey, PUBLIC_PATH, PUBLIC_PREFIX, SIGNED_URL_TTL_SECONDS, } from "../../files/index.js";
export const LOCAL_SIGNED_PATH = "/_files/local/";
export const LOCAL_RANGE_HEADER = "x-glow-content-length-range";
const PAGE_SIZE = 1000;
const DEFAULT_TYPE = "application/octet-stream";
const generationOf = (s) => `${s.ino}.${s.mtimeNs}`;
const encPath = (key) => key.split("/").map(encodeURIComponent).join("/");
export class LocalFileStore {
    root;
    #secret;
    #now;
    #pageSize;
    #origin;
    constructor(root, opts = {}) {
        this.root = root;
        this.#secret = opts.secret?.trim() ? createHash("sha256").update(opts.secret.trim()).digest() : randomBytes(32);
        this.#now = opts.now ?? Date.now;
        this.#pageSize = Math.max(1, Math.min(opts.pageSize ?? PAGE_SIZE, PAGE_SIZE));
        this.#origin = opts.baseUrl?.trim().replace(/\/+$/, "") || undefined;
    }
    bindOrigin(origin) {
        this.#origin ??= origin.replace(/\/+$/, "");
    }
    #object(key) {
        assertValidKey(key);
        return path.join(this.root, "objects", ...key.split("/"));
    }
    #meta(key) {
        return path.join(this.root, "meta", ...key.split("/")) + ".json";
    }
    #base() {
        if (!this.#origin)
            throw new Error("local file store: GLOW_APP_URL is not set, so it cannot build a URL to the App");
        return this.#origin;
    }
    async put(key, body, opts = {}) {
        const file = this.#object(key);
        await mkdir(path.dirname(file), { recursive: true });
        const tmpDir = path.join(this.root, "tmp");
        await mkdir(tmpDir, { recursive: true });
        const tmp = path.join(tmpDir, randomUUID());
        let crc = 0;
        let size = 0;
        const measure = new Transform({
            transform(chunk, _enc, done) {
                crc = crc32c(chunk, crc);
                size += chunk.length;
                done(null, chunk);
            },
        });
        const source = typeof body === "string" || body instanceof Uint8Array ? Readable.from([Buffer.from(body)]) : body;
        try {
            await pipeline(source, measure, createWriteStream(tmp));
            if (opts.ifNotExists) {
                try {
                    await link(tmp, file);
                }
                catch (error) {
                    if (error.code === "EEXIST")
                        throw new FileExistsError(key);
                    throw error;
                }
                await unlink(tmp);
            }
            else {
                await rename(tmp, file);
            }
        }
        catch (error) {
            await rm(tmp, { force: true });
            throw error;
        }
        return this.#writeMeta(key, { contentType: opts.contentType || DEFAULT_TYPE, crc32c: crc32cBase64(crc), size });
    }
    async #writeMeta(key, m) {
        const generation = generationOf(await stat(this.#object(key), { bigint: true }));
        const meta = { ...m, updated: new Date(this.#now()).toISOString(), generation };
        await mkdir(path.dirname(this.#meta(key)), { recursive: true });
        await writeFile(this.#meta(key), JSON.stringify(meta));
        return { key, size: meta.size, contentType: meta.contentType, crc32c: meta.crc32c, updated: new Date(meta.updated), generation };
    }
    async get(key) {
        try {
            return new Uint8Array(await readFile(this.#object(key)));
        }
        catch (error) {
            if (error.code === "ENOENT")
                return null;
            throw error;
        }
    }
    async getStream(key) {
        const file = this.#object(key);
        if (!(await stat(file).catch(() => null))?.isFile())
            return null;
        return createReadStream(file);
    }
    async stat(key) {
        const file = this.#object(key);
        const s = await stat(file, { bigint: true }).catch(() => null);
        if (!s?.isFile())
            return null;
        return this.#info(key, s, () => readFile(file));
    }
    async #info(key, s, bytes) {
        const generation = generationOf(s);
        const meta = await readFile(this.#meta(key), "utf8")
            .then((t) => JSON.parse(t))
            .catch(() => null);
        if (meta?.generation === generation)
            return { key, size: meta.size, contentType: meta.contentType, crc32c: meta.crc32c, updated: new Date(meta.updated), generation };
        return { key, size: Number(s.size), contentType: meta?.contentType ?? DEFAULT_TYPE, crc32c: crc32cBase64(crc32c(await bytes())), updated: new Date(Number(s.mtimeMs)), generation };
    }
    async exists(key) {
        return !!(await stat(this.#object(key)).catch(() => null))?.isFile();
    }
    async delete(key) {
        await rm(this.#object(key), { force: true });
        await rm(this.#meta(key), { force: true });
    }
    async #keysUnder(prefix) {
        const top = path.join(this.root, "objects", ...prefix.split("/").filter(Boolean));
        const out = [];
        const walk = async (dir, rel) => {
            const entries = await readdir(dir, { withFileTypes: true }).catch((error) => {
                if (error.code === "ENOENT" || error.code === "ENOTDIR")
                    return [];
                throw error;
            });
            for (const e of entries) {
                const k = rel ? `${rel}/${e.name}` : e.name;
                if (e.isDirectory())
                    await walk(path.join(dir, e.name), k);
                else if (e.isFile())
                    out.push(k);
            }
        };
        await walk(top, prefix.replace(/\/$/, ""));
        return out.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    }
    async list(prefix, opts = {}) {
        assertValidPrefix(prefix, { allowEmpty: true });
        const limit = Math.max(1, Math.min(opts.limit ?? this.#pageSize, this.#pageSize));
        const after = opts.cursor ? Buffer.from(opts.cursor, "base64url") : null;
        const keys = (await this.#keysUnder(prefix)).filter((k) => !after || Buffer.compare(Buffer.from(k), after) > 0);
        const page = keys.slice(0, limit);
        const files = (await Promise.all(page.map((k) => this.stat(k)))).filter((f) => f !== null);
        const more = keys.length > limit;
        return { files, cursor: more ? Buffer.from(page[page.length - 1]).toString("base64url") : null };
    }
    async deletePrefix(prefix) {
        assertValidPrefix(prefix);
        const keys = await this.#keysUnder(prefix);
        const parts = prefix.split("/").filter(Boolean);
        await rm(path.join(this.root, "objects", ...parts), { recursive: true, force: true });
        await rm(path.join(this.root, "meta", ...parts), { recursive: true, force: true });
        return keys.length;
    }
    async copy(from, to, opts = {}) {
        assertValidKey(from);
        assertValidKey(to);
        const source = await open(this.#object(from), "r").catch((error) => {
            if (error.code === "ENOENT" || error.code === "EISDIR" || error.code === "ENOTDIR")
                return null;
            throw error;
        });
        if (!source)
            throw new FileNotFoundError(from);
        const file = this.#object(to);
        const tmpDir = path.join(this.root, "tmp");
        const tmp = path.join(tmpDir, randomUUID());
        let info;
        try {
            const s = await source.stat({ bigint: true });
            if (!s.isFile())
                throw new FileNotFoundError(from);
            if (opts.ifSourceGeneration !== undefined && generationOf(s) !== opts.ifSourceGeneration)
                throw new FileChangedError(from);
            info = await this.#info(from, s, async () => {
                const out = Buffer.alloc(Number(s.size));
                await source.read(out, 0, out.length, 0);
                return out;
            });
            await mkdir(path.dirname(file), { recursive: true });
            await mkdir(tmpDir, { recursive: true });
            await pipeline(source.createReadStream({ start: 0, autoClose: false }), createWriteStream(tmp));
        }
        catch (error) {
            await rm(tmp, { force: true });
            throw error;
        }
        finally {
            await source.close();
        }
        try {
            if (opts.ifNotExists) {
                try {
                    await link(tmp, file);
                }
                catch (error) {
                    if (error.code === "EEXIST")
                        throw new FileExistsError(to);
                    throw error;
                }
                await unlink(tmp);
            }
            else {
                await rename(tmp, file);
            }
        }
        catch (error) {
            await rm(tmp, { force: true });
            throw error;
        }
        return this.#writeMeta(to, { contentType: opts.contentType || info.contentType, crc32c: info.crc32c, size: info.size });
    }
    publicUrl(key) {
        assertValidKey(key);
        if (!isPublicKey(key))
            throw new Error(`publicUrl: ${JSON.stringify(key)} is not under ${PUBLIC_PREFIX}`);
        return `${this.#base()}${PUBLIC_PATH}${encPath(key.slice(PUBLIC_PREFIX.length))}`;
    }
    #sign(fields) {
        return createHmac("sha256", this.#secret).update(fields.join("\n")).digest("hex");
    }
    async getSignedUrl(key, opts) {
        assertValidKey(key);
        const now = Math.floor(this.#now() / 1000);
        if (opts.action === "read") {
            const ttl = SIGNED_URL_TTL_SECONDS[opts.purpose ?? "download"];
            const exp = now + ttl;
            const fn = opts.fileName ?? "";
            const inline = opts.inline ? "1" : "";
            const q = new URLSearchParams({ m: "GET", exp: String(exp) });
            if (fn)
                q.set("fn", fn);
            if (inline)
                q.set("inline", inline);
            q.set("sig", this.#sign(["GET", key, String(exp), "", "", fn, inline]));
            return { url: `${this.#base()}${LOCAL_SIGNED_PATH}${encPath(key)}?${q}`, method: "GET", headers: {}, expiresAt: new Date(exp * 1000) };
        }
        const min = opts.minBytes ?? 0;
        if (!Number.isInteger(min) || !Number.isInteger(opts.maxBytes) || min < 0 || opts.maxBytes < min)
            throw new Error(`getSignedUrl: bad size range [${min}, ${opts.maxBytes}]`);
        const exp = now + SIGNED_URL_TTL_SECONDS.upload;
        const range = `${min},${opts.maxBytes}`;
        const ct = opts.contentType ?? "";
        const q = new URLSearchParams({ m: "PUT", exp: String(exp) });
        if (ct)
            q.set("ct", ct);
        q.set("sig", this.#sign(["PUT", key, String(exp), range, ct, "", ""]));
        const headers = { [LOCAL_RANGE_HEADER]: range };
        if (ct)
            headers["content-type"] = ct;
        return { url: `${this.#base()}${LOCAL_SIGNED_PATH}${encPath(key)}?${q}`, method: "PUT", headers, expiresAt: new Date(exp * 1000) };
    }
    checkSignedRequest(request) {
        const str = (v) => (typeof v === "string" ? v : "");
        const q = request.query;
        const header = (name) => {
            const v = request.headers[name];
            return Array.isArray(v) ? v.join(",") : (v ?? "");
        };
        const deny = (status, code, message) => ({ ok: false, status, code, message });
        try {
            assertValidKey(request.key);
        }
        catch {
            return deny(400, "InvalidKey", "invalid key");
        }
        if (str(q.m) !== request.method)
            return deny(403, "SignatureDoesNotMatch", "the URL was not signed for this method");
        const exp = Number(str(q.exp));
        if (!Number.isInteger(exp))
            return deny(400, "MalformedUrl", "missing expiry");
        let range = "";
        let ct = "";
        if (request.method === "PUT") {
            range = header(LOCAL_RANGE_HEADER);
            if (!range)
                return deny(400, "MissingSecurityHeader", `the upload must send ${LOCAL_RANGE_HEADER} as signed`);
            ct = str(q.ct);
            if (ct && header("content-type") !== ct)
                return deny(403, "SignatureDoesNotMatch", "Content-Type differs from the signed one");
        }
        const fn = request.method === "GET" ? str(q.fn) : "";
        const inline = request.method === "GET" ? str(q.inline) : "";
        const want = Buffer.from(this.#sign([request.method, request.key, String(exp), range, ct, fn, inline]), "hex");
        const got = Buffer.from(/^[0-9a-f]{64}$/.test(str(q.sig)) ? str(q.sig) : "", "hex");
        if (got.length !== want.length || !timingSafeEqual(got, want))
            return deny(403, "SignatureDoesNotMatch", "bad signature");
        if (Math.floor(this.#now() / 1000) > exp)
            return deny(400, "ExpiredToken", "the signed URL has expired");
        if (request.method === "GET")
            return { ok: true, ...(fn ? { fileName: fn } : {}), inline: inline === "1" };
        const [min, max] = range.split(",").map(Number);
        return { ok: true, minBytes: min, maxBytes: max, ...(ct ? { contentType: ct } : {}) };
    }
}
