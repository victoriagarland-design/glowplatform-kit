import { randomUUID } from "node:crypto";
export { crc32c, crc32cBase64 } from "./crc32c.js";
export const SIGNED_URL_TTL_SECONDS = {
    download: 5 * 60,
    export: 60 * 60,
    upload: 15 * 60,
};
export class FileExistsError extends Error {
    key;
    code = "FILE_EXISTS";
    constructor(key) {
        super(`a file already exists at ${JSON.stringify(key)}`);
        this.key = key;
        this.name = "FileExistsError";
    }
}
export class FileChangedError extends Error {
    key;
    code = "FILE_CHANGED";
    constructor(key) {
        super(`the file at ${JSON.stringify(key)} was written again since it was checked`);
        this.key = key;
        this.name = "FileChangedError";
    }
}
export class FileNotFoundError extends Error {
    key;
    code = "FILE_NOT_FOUND";
    constructor(key) {
        super(`no file at ${JSON.stringify(key)}`);
        this.key = key;
        this.name = "FileNotFoundError";
    }
}
export const OPAQUE_TYPE = "application/octet-stream";
const MIME_TYPE = /^([!#$%&'*+.^_`|~0-9a-z-]+\/[!#$%&'*+.^_`|~0-9a-z-]+)(?:; ?charset=([!#$%&'*+.^_`|~0-9a-z-]+))?$/i;
export function servableType(raw) {
    const m = typeof raw === "string" ? MIME_TYPE.exec(raw) : null;
    if (!m)
        return OPAQUE_TYPE;
    return m[2] === undefined ? m[1].toLowerCase() : `${m[1].toLowerCase()}; charset=${m[2].toLowerCase()}`;
}
export const PUBLIC_PREFIX = "public/";
export const PUBLIC_PATH = "/_files/public/";
export const UPLOADS_PREFIX = "_uploads/";
export const RESERVED_MODEL_NAMES = ["public", "_uploads", "preview", "csv-uploads"];
export const MAX_KEY_BYTES = 1024;
export function isPublicKey(key) {
    return key.startsWith(PUBLIC_PREFIX);
}
export function assertValidKey(key) {
    if (typeof key !== "string" ||
        !key ||
        key.startsWith("/") ||
        key.includes("\\") ||
        /[\u0000-\u001f\u007f]/.test(key) ||
        Buffer.byteLength(key, "utf8") > MAX_KEY_BYTES ||
        key.split("/").some((p) => p === "" || p === "." || p === "..")) {
        throw new Error(`invalid file key: ${JSON.stringify(key)}`);
    }
}
export function assertValidPrefix(prefix, opts = {}) {
    if (prefix === "" && opts.allowEmpty)
        return;
    if (typeof prefix !== "string" || !prefix.endsWith("/"))
        throw new Error(`invalid file prefix: ${JSON.stringify(prefix)} (it must end in "/")`);
    assertValidKey(prefix.slice(0, -1));
}
export function safeFileName(fileName) {
    const cleaned = (fileName ?? "").replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "_").slice(-100);
    return cleaned || "file";
}
function assertKeySegment(name, value) {
    if (typeof value !== "string" || !value || value === "." || value.includes("..") || /[/\\\u0000-\u001f\u007f]/.test(value)) {
        throw new Error(`invalid file key ${name}: ${JSON.stringify(value)} is not one path segment`);
    }
}
export function fileKey(parts) {
    const uuid = parts.uuid ?? randomUUID();
    for (const [name, value] of [
        ["model", parts.model],
        ["shopId", parts.shopId],
        ["recordId", parts.recordId],
        ["uuid", uuid],
    ])
        assertKeySegment(name, value);
    if (RESERVED_MODEL_NAMES.includes(parts.model))
        throw new Error(`invalid file key model: ${JSON.stringify(parts.model)} is reserved (a first key segment with its own meaning: ${RESERVED_MODEL_NAMES.join(", ")})`);
    const key = `${parts.public ? PUBLIC_PREFIX : ""}${parts.model}/${parts.shopId}/${parts.recordId}/${uuid}-${safeFileName(parts.fileName)}`;
    assertValidKey(key);
    return key;
}
export function servesSignedRequests(store) {
    return typeof store.checkSignedRequest === "function";
}
export function isPublicFileColumn(column) {
    const c = column;
    return c.allowPublicAccess === true || c.flags?.file?.allowPublicAccess === true;
}
