var _a;
import { createHash, randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { crc32c, crc32cBase64 } from "../../files/crc32c.js";
import { assertValidKey, assertValidPrefix, FileChangedError, FileExistsError, FileNotFoundError, isPublicKey, PUBLIC_PATH, PUBLIC_PREFIX, SIGNED_URL_TTL_SECONDS, } from "../../files/index.js";
export const GCS_HOST = "https://storage.googleapis.com";
export const IAM_CREDENTIALS = "https://iamcredentials.googleapis.com/v1";
export const GCS_RANGE_HEADER = "x-goog-content-length-range";
const PAGE_SIZE = 1000;
const SIGNED_CACHE_MAX = 2000;
const OBJECT_FIELDS = "name,size,contentType,crc32c,updated,generation";
export const UPLOAD_CHUNK_GRANULE = 256 * 1024;
export const DEFAULT_UPLOAD_CHUNK_BYTES = 8 * 1024 * 1024;
const UPLOAD_ATTEMPTS = 4;
const BODY_SLICE = 64 * 1024;
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
export const DEFAULT_DEADLINE_MS = 90_000;
export const DEFAULT_SIGN_TIMEOUT_MS = 5_000;
export class GcsTimeoutError extends Error {
    what;
    timeoutMs;
    constructor(what, timeoutMs) {
        super(`${what}: no answer within ${timeoutMs} ms`);
        this.what = what;
        this.timeoutMs = timeoutMs;
        this.name = "GcsTimeoutError";
    }
}
function bound(ms, what) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new GcsTimeoutError(what, ms)), ms);
    timer.unref?.();
    return { signal: ac.signal, clear: () => clearTimeout(timer) };
}
function pause(ms, signal) {
    return new Promise((resolve, reject) => {
        if (signal.aborted)
            return reject(signal.reason);
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };
        const timer = setTimeout(() => {
            signal.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal.addEventListener("abort", onAbort, { once: true });
    });
}
const backoff = (attempt) => 200 * 2 ** (attempt - 1) + Math.random() * 100;
export class GcsError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.status = status;
        this.name = "GcsError";
    }
}
export class FileChecksumError extends Error {
    key;
    sent;
    stored;
    outcome;
    constructor(key, sent, stored, outcome = { deleted: true, generation: "" }) {
        super(`gcs put ${key}: Cloud Storage stored CRC32C ${stored}, the bytes sent have ${sent}; ` +
            (outcome.deleted
                ? "the object was deleted"
                : outcome.replaced
                    ? `deleting generation ${outcome.generation} of ${key} met 412: another writer had already replaced it, so that generation is no longer the live object and the live one is not this put's`
                    : `deleting it failed, so generation ${outcome.generation} of ${key} was left behind`));
        this.key = key;
        this.sent = sent;
        this.stored = stored;
        this.outcome = outcome;
        this.name = "FileChecksumError";
    }
    get deleted() {
        return this.outcome.deleted;
    }
    get generation() {
        return this.outcome.generation;
    }
}
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encPath = (key) => key.split("/").map(enc).join("/");
function keptUpTo(range) {
    if (!range)
        return 0;
    const m = /^bytes=0-(\d+)$/.exec(range.trim());
    if (!m)
        throw new GcsError(308, `gcs put: unexpected Range ${JSON.stringify(range)} from an upload session`);
    return Number(m[1]) + 1;
}
function sliced(parts) {
    let i = 0;
    let at = 0;
    const body = new ReadableStream({
        pull(controller) {
            while (i < parts.length && at >= parts[i].length) {
                i++;
                at = 0;
            }
            if (i >= parts.length)
                return controller.close();
            controller.enqueue(parts[i].subarray(at, at + BODY_SLICE));
            at += BODY_SLICE;
        },
    }, { highWaterMark: 0 });
    return { body, duplex: "half", length: parts.reduce((n, p) => n + p.length, 0) };
}
function info(o) {
    return { key: o.name, size: Number(o.size), contentType: o.contentType || "application/octet-stream", crc32c: o.crc32c, updated: new Date(o.updated), generation: String(o.generation) };
}
export function contentDisposition(fileName, inline = false) {
    const ascii = fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
    return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${enc(fileName)}`;
}
export class GcsFileStore {
    #bucket;
    #tokens;
    #signerOpt;
    #signer;
    #origin;
    #now;
    #fetch;
    #pageSize;
    #deleteConcurrency;
    #chunk;
    #signed = new Map();
    #requestMs;
    #deadlineMs;
    #signMs;
    constructor(opts) {
        const ms = (name, v, d) => {
            const n = v ?? d;
            if (!Number.isFinite(n) || n <= 0)
                throw new Error(`GcsFileStore: ${name} must be a positive number of ms, not ${v}`);
            return n;
        };
        this.#requestMs = ms("requestTimeoutMs", opts.requestTimeoutMs, DEFAULT_REQUEST_TIMEOUT_MS);
        this.#deadlineMs = ms("deadlineMs", opts.deadlineMs, DEFAULT_DEADLINE_MS);
        this.#signMs = ms("signTimeoutMs", opts.signTimeoutMs, DEFAULT_SIGN_TIMEOUT_MS);
        const chunk = opts.uploadChunkBytes ?? DEFAULT_UPLOAD_CHUNK_BYTES;
        if (!Number.isInteger(chunk) || chunk <= 0 || chunk % UPLOAD_CHUNK_GRANULE !== 0)
            throw new Error(`GcsFileStore: uploadChunkBytes must be a positive multiple of ${UPLOAD_CHUNK_GRANULE}, not ${chunk}`);
        this.#chunk = chunk;
        this.#bucket = opts.bucket?.trim() ?? "";
        this.#tokens = opts.tokens;
        this.#signerOpt = opts.signer;
        this.#origin = opts.baseUrl?.trim().replace(/\/+$/, "") || undefined;
        this.#now = opts.now ?? Date.now;
        this.#fetch = opts.fetch ?? fetch;
        this.#pageSize = Math.max(1, Math.min(opts.pageSize ?? PAGE_SIZE, PAGE_SIZE));
        this.#deleteConcurrency = Math.max(1, opts.deleteConcurrency ?? 16);
    }
    get bucket() {
        return this.#b();
    }
    #b() {
        if (!this.#bucket)
            throw new Error("gcp adapter: KIT_FILES_BUCKET is not set (the Platform makes glow-<app>-<env>-vg for each App)");
        return this.#bucket;
    }
    #objectUrl(key, query = "") {
        return `${GCS_HOST}/storage/v1/b/${enc(this.#b())}/o/${enc(key)}${query ? `?${query}` : ""}`;
    }
    static #what(method, url) {
        const u = new URL(url);
        return `gcs ${method} ${u.host}${u.pathname.replace(/\/o\/[^/]+.*$/, "/o/…")}`;
    }
    async #send(url, init, deadline, stream = false) {
        const mine = bound(this.#requestMs, _a.#what(init.method ?? "GET", url));
        try {
            const res = await this.#fetch(url, { ...init, signal: AbortSignal.any([mine.signal, deadline]) });
            if (stream && res.ok)
                mine.clear();
            return res;
        }
        catch (error) {
            mine.clear();
            throw error;
        }
    }
    async #call(method, url, init = {}) {
        const attempts = init.retry === false ? 1 : 4;
        const deadline = bound(init.deadlineMs ?? this.#deadlineMs, `${_a.#what(method, url)} (every try)`);
        let ended = false;
        try {
            for (let attempt = 1;; attempt++) {
                const token = await this.#tokens.token();
                if (deadline.signal.aborted)
                    throw deadline.signal.reason;
                let res;
                let failure;
                try {
                    const streamed = init.parts ? sliced(init.parts) : undefined;
                    res = await this.#send(url, {
                        method,
                        headers: { authorization: `Bearer ${token}`, ...init.headers, ...(streamed ? { "content-length": String(streamed.length) } : {}) },
                        ...(streamed ? { body: streamed.body, duplex: streamed.duplex } : init.body !== undefined ? { body: init.body } : {}),
                    }, deadline.signal, init.stream);
                }
                catch (error) {
                    failure = error;
                }
                if (deadline.signal.aborted) {
                    await res?.body?.cancel().catch(() => { });
                    throw deadline.signal.reason;
                }
                const retryable = failure !== undefined || res.status === 429 || res.status >= 500;
                if (!retryable || attempt >= attempts) {
                    if (failure !== undefined)
                        throw failure;
                    if (init.stream && res.ok)
                        deadline.clear();
                    ended = true;
                    return res;
                }
                await res?.body?.cancel().catch(() => { });
                if (init.state)
                    init.state.retried = true;
                await pause(backoff(attempt), deadline.signal);
            }
        }
        finally {
            if (!ended)
                deadline.clear();
        }
    }
    async #exists(key, sent, size, retried) {
        if (retried) {
            const found = await this.stat(key);
            if (found && found.crc32c === sent && found.size === size)
                return found;
        }
        throw new FileExistsError(key);
    }
    async #fail(res, what) {
        const text = await res.text().catch(() => "");
        let message = text.slice(0, 300);
        try {
            message = JSON.parse(text).error?.message ?? message;
        }
        catch {
        }
        throw new GcsError(res.status, `gcs ${what}: ${res.status} ${message}`);
    }
    async put(key, body, opts = {}) {
        assertValidKey(key);
        const type = opts.contentType?.trim() || "application/octet-stream";
        if (/[\r\n\0]/.test(type))
            throw new TypeError(`put ${key}: the content type has a CR, LF or NUL`);
        if (typeof body === "string" || body instanceof Uint8Array) {
            const bytes = typeof body === "string" ? Buffer.from(body) : body;
            if (bytes.length <= this.#chunk)
                return this.#putWhole(key, bytes, crc32c(bytes), type, opts);
            return this.#putChunked(key, [bytes], type, opts);
        }
        return this.#putChunked(key, body, type, opts);
    }
    async #putWhole(key, bytes, crc, type, opts) {
        const sent = crc32cBase64(crc);
        const query = new URLSearchParams({ uploadType: "multipart", fields: OBJECT_FIELDS });
        if (opts.ifNotExists)
            query.set("ifGenerationMatch", "0");
        const boundary = `kit-${randomUUID()}`;
        const head = `--${boundary}\r\ncontent-type: application/json; charset=utf-8\r\n\r\n${JSON.stringify({ name: key, contentType: type, crc32c: sent })}\r\n--${boundary}\r\ncontent-type: ${type}\r\n\r\n`;
        const state = { retried: false };
        const res = await this.#call("POST", `${GCS_HOST}/upload/storage/v1/b/${enc(this.#b())}/o?${query}`, {
            headers: { "content-type": `multipart/related; boundary=${boundary}` },
            parts: [Buffer.from(head), bytes, Buffer.from(`\r\n--${boundary}--`)],
            state,
        });
        if (res.status === 412)
            return this.#exists(key, sent, bytes.length, state.retried);
        if (!res.ok)
            return this.#fail(res, `put ${key}`);
        return this.#checked(key, (await res.json()), sent);
    }
    async #putChunked(key, source, type, opts) {
        const size = this.#chunk;
        let held = Buffer.allocUnsafe(Math.min(size, 64 * 1024));
        let filled = 0;
        let start = 0;
        let crc = 0;
        let session;
        try {
            for await (const piece of source) {
                let bytes = typeof piece === "string" ? Buffer.from(piece) : piece;
                crc = crc32c(bytes, crc);
                while (bytes.length > 0) {
                    if (filled === size) {
                        session ??= await this.#openSession(key, type, opts);
                        await this.#sendChunk(key, session, held, start);
                        start += size;
                        filled = 0;
                    }
                    const n = Math.min(bytes.length, size - filled);
                    if (filled + n > held.length) {
                        const grown = Buffer.allocUnsafe(Math.min(size, Math.max(held.length * 2, filled + n)));
                        held.copy(grown, 0, 0, filled);
                        held = grown;
                    }
                    held.set(bytes.subarray(0, n), filled);
                    filled += n;
                    bytes = bytes.subarray(n);
                }
            }
            if (session === undefined)
                return await this.#putWhole(key, held.subarray(0, filled), crc, type, opts);
            const sent = crc32cBase64(crc);
            const object = await this.#sendChunk(key, session, held.subarray(0, filled), start, { total: start + filled, crc32c: sent });
            session = undefined;
            return await this.#checked(key, object, sent);
        }
        catch (error) {
            if (session !== undefined)
                await this.#cancelSession(session);
            throw error;
        }
    }
    async #openSession(key, type, opts) {
        if (opts.ifNotExists && (await this.stat(key)) !== null)
            throw new FileExistsError(key);
        const query = new URLSearchParams({ uploadType: "resumable", name: key, fields: OBJECT_FIELDS });
        if (opts.ifNotExists)
            query.set("ifGenerationMatch", "0");
        const res = await this.#call("POST", `${GCS_HOST}/upload/storage/v1/b/${enc(this.#b())}/o?${query}`, {
            headers: { "content-type": "application/json; charset=utf-8", "x-upload-content-type": type },
            body: JSON.stringify({ contentType: type }),
        });
        if (res.status === 412)
            throw new FileExistsError(key);
        if (!res.ok)
            return this.#fail(res, `put ${key}`);
        await res.body?.cancel().catch(() => { });
        const location = res.headers.get("location");
        if (!location)
            throw new GcsError(res.status, `gcs put ${key}: no upload session in the reply`);
        return location;
    }
    async #sendChunk(key, session, bytes, start, last) {
        const end = start + bytes.length;
        let kept = start;
        const deadline = bound(this.#deadlineMs, `gcs put ${key}: the chunk at ${start} (every try)`);
        try {
            return await this.#sendChunkUnder(key, session, bytes, start, end, kept, deadline.signal, last);
        }
        finally {
            deadline.clear();
        }
    }
    async #sendChunkUnder(key, session, bytes, start, end, kept, deadline, last) {
        for (let failures = 0;;) {
            const rest = bytes.subarray(kept - start);
            const range = rest.length === 0 ? `bytes */${last.total}` : `bytes ${kept}-${kept + rest.length - 1}/${last ? last.total : "*"}`;
            let res;
            let failure;
            try {
                const hash = last ? { "x-goog-hash": `crc32c=${last.crc32c}` } : {};
                if (rest.length === 0)
                    res = await this.#send(session, { method: "PUT", headers: { "content-range": range, ...hash } }, deadline);
                else {
                    const streamed = sliced([rest]);
                    res = await this.#send(session, {
                        method: "PUT",
                        headers: { "content-range": range, "content-length": String(streamed.length), ...hash },
                        body: streamed.body,
                        duplex: streamed.duplex,
                    }, deadline);
                }
            }
            catch (error) {
                failure = error;
            }
            if (deadline.aborted) {
                await res?.body?.cancel().catch(() => { });
                throw deadline.reason;
            }
            if (res && (res.status === 200 || res.status === 201)) {
                if (!last)
                    throw new GcsError(res.status, `gcs put ${key}: the upload finished before its last chunk`);
                return (await res.json());
            }
            if (res?.status === 308) {
                await res.body?.cancel().catch(() => { });
                const now = keptUpTo(res.headers.get("range"));
                if (now < kept || now > end)
                    throw new GcsError(308, `gcs put ${key}: Cloud Storage reports ${now} bytes kept, expected ${kept}-${end}`);
                if (now === end && !last)
                    return undefined;
                if (now > kept) {
                    kept = now;
                    continue;
                }
            }
            else if (res && res.status !== 429 && res.status < 500) {
                if (res.status === 412)
                    throw new FileExistsError(key);
                return this.#fail(res, `put ${key}`);
            }
            if (++failures >= UPLOAD_ATTEMPTS) {
                if (failure !== undefined)
                    throw failure;
                if (res.status === 308)
                    throw new GcsError(308, `gcs put ${key}: Cloud Storage kept no more of the chunk at ${kept} after ${failures} tries`);
                return this.#fail(res, `put ${key}`);
            }
            await res?.body?.cancel().catch(() => { });
            await pause(backoff(failures), deadline);
            const status = await this.#sessionStatus(key, session, deadline);
            if (typeof status === "object") {
                if (!last)
                    throw new GcsError(200, `gcs put ${key}: the upload finished before its last chunk`);
                return status;
            }
            if (status < kept || status > end)
                throw new GcsError(308, `gcs put ${key}: Cloud Storage reports ${status} bytes kept, expected ${kept}-${end}`);
            kept = status;
            if (kept === end && !last)
                return undefined;
        }
    }
    async #sessionStatus(key, session, deadline) {
        for (let attempt = 1;; attempt++) {
            let res;
            try {
                res = await this.#send(session, { method: "PUT", headers: { "content-range": "bytes */*" } }, deadline);
            }
            catch (error) {
                if (deadline.aborted)
                    throw deadline.reason;
                if (attempt >= UPLOAD_ATTEMPTS)
                    throw error;
            }
            if (res?.status === 308) {
                await res.body?.cancel().catch(() => { });
                return keptUpTo(res.headers.get("range"));
            }
            if (res && (res.status === 200 || res.status === 201))
                return (await res.json());
            if (res && ((res.status !== 429 && res.status < 500) || attempt >= UPLOAD_ATTEMPTS))
                return this.#fail(res, `put ${key} (upload status)`);
            await res?.body?.cancel().catch(() => { });
            await pause(backoff(attempt), deadline);
        }
    }
    async #cancelSession(session) {
        try {
            const res = await this.#send(session, { method: "DELETE" }, AbortSignal.timeout(this.#requestMs));
            await res.body?.cancel().catch(() => { });
        }
        catch {
        }
    }
    async #checked(key, object, sent) {
        if (object.crc32c !== sent) {
            const res = await this.#call("DELETE", this.#objectUrl(key, `ifGenerationMatch=${enc(String(object.generation))}`)).catch(() => undefined);
            await res?.body?.cancel().catch(() => { });
            throw new FileChecksumError(key, sent, object.crc32c, { deleted: Boolean(res && (res.ok || res.status === 404)), generation: String(object.generation), replaced: res?.status === 412 });
        }
        return info(object);
    }
    async get(key) {
        assertValidKey(key);
        const res = await this.#call("GET", this.#objectUrl(key, "alt=media"));
        if (res.status === 404)
            return null;
        if (!res.ok)
            return this.#fail(res, `get ${key}`);
        return new Uint8Array(await res.arrayBuffer());
    }
    async getStream(key) {
        assertValidKey(key);
        const res = await this.#call("GET", this.#objectUrl(key, "alt=media"), { stream: true });
        if (res.status === 404)
            return null;
        if (!res.ok)
            return this.#fail(res, `get ${key}`);
        return Readable.fromWeb(res.body);
    }
    async stat(key) {
        assertValidKey(key);
        const res = await this.#call("GET", this.#objectUrl(key, `fields=${OBJECT_FIELDS}`));
        if (res.status === 404)
            return null;
        if (!res.ok)
            return this.#fail(res, `stat ${key}`);
        return info((await res.json()));
    }
    async exists(key) {
        return (await this.stat(key)) !== null;
    }
    async delete(key) {
        assertValidKey(key);
        const res = await this.#call("DELETE", this.#objectUrl(key));
        if (res.status === 404 || res.ok) {
            await res.body?.cancel().catch(() => { });
            return;
        }
        return this.#fail(res, `delete ${key}`);
    }
    async list(prefix, opts = {}) {
        assertValidPrefix(prefix, { allowEmpty: true });
        const query = new URLSearchParams({
            prefix,
            maxResults: String(Math.max(1, Math.min(opts.limit ?? this.#pageSize, this.#pageSize))),
            fields: `items(${OBJECT_FIELDS}),nextPageToken`,
        });
        if (opts.cursor)
            query.set("pageToken", opts.cursor);
        const res = await this.#call("GET", `${GCS_HOST}/storage/v1/b/${enc(this.#b())}/o?${query}`);
        if (!res.ok)
            return this.#fail(res, `list ${prefix}`);
        const body = (await res.json());
        return { files: (body.items ?? []).map(info), cursor: body.nextPageToken ?? null };
    }
    async deletePrefix(prefix) {
        assertValidPrefix(prefix);
        let deleted = 0;
        let cursor = null;
        do {
            const page = await this.list(prefix, { cursor: cursor ?? undefined });
            const keys = page.files.map((f) => f.key);
            for (let i = 0; i < keys.length; i += this.#deleteConcurrency) {
                await Promise.all(keys.slice(i, i + this.#deleteConcurrency).map((k) => this.delete(k)));
            }
            deleted += keys.length;
            cursor = page.cursor;
        } while (cursor);
        return deleted;
    }
    async copy(from, to, opts = {}) {
        assertValidKey(from);
        assertValidKey(to);
        const b = enc(this.#b());
        let rewriteToken;
        const state = { retried: false };
        for (;;) {
            const query = new URLSearchParams({ fields: `done,rewriteToken,resource(${OBJECT_FIELDS})` });
            if (opts.ifNotExists)
                query.set("ifGenerationMatch", "0");
            if (opts.ifSourceGeneration !== undefined)
                query.set("ifSourceGenerationMatch", opts.ifSourceGeneration);
            if (rewriteToken)
                query.set("rewriteToken", rewriteToken);
            const res = await this.#call("POST", `${GCS_HOST}/storage/v1/b/${b}/o/${enc(from)}/rewriteTo/b/${b}/o/${enc(to)}?${query}`, {
                headers: { "content-type": "application/json" },
                body: opts.contentType ? JSON.stringify({ contentType: opts.contentType }) : "{}",
                state,
            });
            if (res.status === 404)
                throw new FileNotFoundError(from);
            if (res.status === 412) {
                const source = opts.ifSourceGeneration !== undefined || state.retried ? await this.stat(from) : null;
                if (opts.ifSourceGeneration !== undefined && source?.generation !== opts.ifSourceGeneration)
                    throw new FileChangedError(from);
                if (state.retried && source) {
                    const found = await this.stat(to);
                    if (found && found.crc32c === source.crc32c && found.size === source.size)
                        return found;
                }
                throw new FileExistsError(to);
            }
            if (!res.ok)
                return this.#fail(res, `copy ${from} -> ${to}`);
            const body = (await res.json());
            if (body.done && body.resource)
                return info(body.resource);
            rewriteToken = body.rewriteToken;
        }
    }
    publicUrl(key) {
        assertValidKey(key);
        if (!isPublicKey(key))
            throw new Error(`publicUrl: ${JSON.stringify(key)} is not under ${PUBLIC_PREFIX}`);
        if (!this.#origin)
            throw new Error("gcp adapter: GLOW_APP_URL is not set, so it cannot build a public file URL");
        return `${this.#origin}${PUBLIC_PATH}${encPath(key.slice(PUBLIC_PREFIX.length))}`;
    }
    #signerEmail() {
        return (this.#signer ??= typeof this.#signerOpt === "string" ? Promise.resolve(this.#signerOpt) : this.#signerOpt()).catch((error) => {
            this.#signer = undefined;
            throw error;
        });
    }
    async #signBlob(email, bytes) {
        const res = await this.#call("POST", `${IAM_CREDENTIALS}/projects/-/serviceAccounts/${enc(email)}:signBlob`, {
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ payload: bytes.toString("base64") }),
            deadlineMs: this.#signMs,
        });
        if (!res.ok)
            return this.#fail(res, `signBlob as ${email}`);
        return Buffer.from((await res.json()).signedBlob, "base64").toString("hex");
    }
    async getSignedUrl(key, opts) {
        assertValidKey(key);
        const ttl = opts.action === "read" ? SIGNED_URL_TTL_SECONDS[opts.purpose ?? "download"] : SIGNED_URL_TTL_SECONDS.upload;
        const cacheKey = JSON.stringify([key, opts]);
        const hit = this.#signed.get(cacheKey);
        if (hit && hit.expiresAt.getTime() - this.#now() > (ttl * 1000) / 2)
            return hit;
        const headers = {};
        const query = {};
        let method;
        if (opts.action === "read") {
            method = "GET";
            if (opts.fileName)
                query["response-content-disposition"] = contentDisposition(opts.fileName, opts.inline);
        }
        else {
            method = "PUT";
            const min = opts.minBytes ?? 0;
            if (!Number.isInteger(min) || !Number.isInteger(opts.maxBytes) || min < 0 || opts.maxBytes < min)
                throw new Error(`getSignedUrl: bad size range [${min}, ${opts.maxBytes}]`);
            headers[GCS_RANGE_HEADER] = `${min},${opts.maxBytes}`;
            if (opts.contentType)
                headers["content-type"] = opts.contentType;
        }
        const signed = await this.#signV4(method, key, ttl, headers, query);
        if (this.#signed.size >= SIGNED_CACHE_MAX)
            this.#signed.delete(this.#signed.keys().next().value);
        this.#signed.set(cacheKey, signed);
        return signed;
    }
    async #signV4(method, key, ttl, headers, extraQuery) {
        const email = await this.#signerEmail();
        const nowMs = this.#now();
        const stamp = new Date(nowMs).toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
        const scope = `${stamp.slice(0, 8)}/auto/storage/goog4_request`;
        const signedHeaders = { host: new URL(GCS_HOST).host };
        for (const [k, v] of Object.entries(headers))
            signedHeaders[k.toLowerCase()] = v.trim();
        const headerNames = Object.keys(signedHeaders).sort();
        const query = {
            "X-Goog-Algorithm": "GOOG4-RSA-SHA256",
            "X-Goog-Credential": `${email}/${scope}`,
            "X-Goog-Date": stamp,
            "X-Goog-Expires": String(ttl),
            "X-Goog-SignedHeaders": headerNames.join(";"),
            ...extraQuery,
        };
        const canonicalQuery = Object.keys(query)
            .sort()
            .map((k) => `${enc(k)}=${enc(query[k])}`)
            .join("&");
        const resource = `/${enc(this.#b())}/${encPath(key)}`;
        const canonicalRequest = [
            method,
            resource,
            canonicalQuery,
            headerNames.map((h) => `${h}:${signedHeaders[h]}`).join("\n") + "\n",
            headerNames.join(";"),
            "UNSIGNED-PAYLOAD",
        ].join("\n");
        const stringToSign = ["GOOG4-RSA-SHA256", stamp, scope, createHash("sha256").update(canonicalRequest).digest("hex")].join("\n");
        const signature = await this.#signBlob(email, Buffer.from(stringToSign));
        const expiresAt = new Date(Math.floor(nowMs / 1000) * 1000 + ttl * 1000);
        return { url: `${GCS_HOST}${resource}?${canonicalQuery}&X-Goog-Signature=${signature}`, method, headers, expiresAt };
    }
}
_a = GcsFileStore;
