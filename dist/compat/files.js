import { randomUUID } from "node:crypto";
import { fileKey, isPublicFileColumn, PUBLIC_PREFIX, UPLOADS_PREFIX } from "../files/index.js";
import { errors } from "./errors.js";
import { q } from "./sql.js";
export const DEFAULT_DIRECT_UPLOAD_MAX_BYTES = 50 * 1024 * 1024;
const TOKEN = /^(internal|[0-9]{1,20})\.([0-9a-f-]{36})$/;
const segmentOf = (principal) => (principal.kind === "shop" ? principal.shopId : "internal");
export function defaultUploadHooks(files, maxBytes = DEFAULT_DIRECT_UPLOAD_MAX_BYTES) {
    return {
        async issueDirectUploadToken(principal) {
            const segment = segmentOf(principal);
            if (!/^(internal|[0-9]{1,20})$/.test(segment))
                throw new Error(`direct uploads: Shop id ${JSON.stringify(segment)} is not numeric`);
            const uuid = randomUUID();
            const signed = await files().getSignedUrl(`${UPLOADS_PREFIX}${segment}/${uuid}`, { action: "write", maxBytes });
            return { url: signed.url, token: `${segment}.${uuid}`, headers: signed.headers, maxBytes, expiresAt: signed.expiresAt.toISOString() };
        },
        async resolveDirectUpload({ token, principal }) {
            const m = TOKEN.exec(token);
            if (!m)
                return null;
            if (principal.kind === "shop" && m[1] !== principal.shopId)
                return null;
            const info = await files().stat(`${UPLOADS_PREFIX}${m[1]}/${m[2]}`);
            return info && { key: info.key, size: info.size, mimeType: info.contentType, generation: info.generation };
        },
    };
}
export async function fileShopId(ctx, model, values, id) {
    if (ctx.principal.kind === "shop")
        return ctx.principal.shopId;
    let current = model;
    let vals = values;
    let rowId = id;
    for (let depth = 0; depth < 8; depth++) {
        const rule = current.scope;
        if (rule.scope === "global")
            return "global";
        if (rule.scope === "root")
            return rowId ?? null;
        const column = rule.scope === "shop" ? rule.column : rule.path[0].column;
        let ref = vals[column];
        if (!Object.hasOwn(vals, column) && rowId !== undefined) {
            const col = current.columns.get(column);
            if (col) {
                const res = await ctx.runner.query(`select ${q(col.column)} as v from ${q(current.table)} where "id" = $1`, [rowId]);
                ref = res.rows[0]?.v;
            }
        }
        if (ref === undefined || ref === null)
            return null;
        if (rule.scope === "shop")
            return String(ref);
        const parent = ctx.schema.model(rule.path[0].model);
        if (!parent)
            return null;
        current = parent;
        vals = {};
        rowId = String(ref);
    }
    return null;
}
export function ownFileKeyShop(key, model, id) {
    const parts = (key.startsWith(PUBLIC_PREFIX) ? key.slice(PUBLIC_PREFIX.length) : key).split("/");
    return parts.length === 4 && parts[0] === model && parts[2] === String(id) ? parts[1] : null;
}
export async function reserveId(ctx, model) {
    const idColumn = model.columns.get("id")?.column ?? "id";
    const res = await ctx.runner.query(`select nextval(pg_get_serial_sequence($1, $2))::text as id`, [q(model.table), idColumn]);
    const id = res.rows[0]?.id;
    if (!id)
        throw new Error(`${model.name}: cannot reserve an id (no identity sequence on ${model.table}.${idColumn})`);
    return id;
}
export function checkFileSize(model, c, size, apiIdentifier) {
    const range = c.validations?.fileSizeRange;
    if (!range)
        return;
    const problems = [];
    if (range.min !== null && range.min !== undefined && size < range.min)
        problems.push({ apiIdentifier, message: `must be at least ${range.min} bytes` });
    if (range.max !== null && range.max !== undefined && size > range.max)
        problems.push({ apiIdentifier, message: `must be smaller than ${range.max} bytes` });
    if (problems.length)
        throw errors.invalidRecord(model.name, problems);
}
export const isPublicField = (c) => isPublicFileColumn(c);
export function fieldFileKey(model, c, shopId, recordId, fileName) {
    return fileKey({ model: model.name, shopId, recordId, fileName, public: isPublicField(c) });
}
export function defaultFileUrl(files, log) {
    return async (file) => {
        if (!file.key)
            return null;
        const store = files();
        if (file.key.startsWith("public/"))
            return store.publicUrl(file.key);
        try {
            return (await store.getSignedUrl(file.key, { action: "read", purpose: "download", fileName: file.fileName })).url;
        }
        catch (error) {
            log?.warn({ err: error, key: file.key }, "files: cannot sign a download URL; the field's url is null");
            return null;
        }
    };
}
export async function withReadableUrl(file, opts) {
    if (!file || typeof file !== "object" || Array.isArray(file))
        return file;
    const out = { ...file };
    delete out.url;
    const fileName = typeof out.fileName === "string" && out.fileName ? out.fileName : "file";
    let url;
    if (typeof out.directUploadToken === "string") {
        const resolve = opts.uploads?.resolveDirectUpload;
        if (resolve && opts.files) {
            const staged = await resolve({ token: out.directUploadToken, principal: opts.principal }).catch(() => null);
            if (staged)
                url = (await defaultFileUrl(opts.files, opts.log)({ key: staged.key, fileName })) ?? undefined;
        }
    }
    else if (typeof out.base64 === "string") {
        const b64 = out.base64;
        const type = typeof out.mimeType === "string" && /^[\w.+-]+\/[\w.+-]+$/.test(out.mimeType) ? out.mimeType : "application/octet-stream";
        Object.defineProperty(out, "url", { get: () => `data:${type};base64,${b64}`, enumerable: false, configurable: true });
        return out;
    }
    else if (typeof out.key === "string" && opts.principal.kind === "internal" && opts.files) {
        url = (await defaultFileUrl(opts.files, opts.log)({ key: out.key, fileName })) ?? undefined;
    }
    if (url !== undefined)
        Object.defineProperty(out, "url", { value: url, enumerable: false, configurable: true, writable: true });
    return out;
}
export async function readFileParam(file, opts) {
    const v = (file ?? {});
    if (typeof v.directUploadToken === "string") {
        const resolve = opts.uploads?.resolveDirectUpload;
        if (!resolve || !opts.files)
            throw errors.badRequest("reading an uploaded file needs a file store");
        const staged = await resolve({ token: v.directUploadToken, principal: opts.principal });
        const bytes = staged ? await opts.files().get(staged.key) : null;
        if (!bytes)
            throw errors.badRequest("the uploaded file is unknown, expired, already attached or not this Shop's");
        return Buffer.from(bytes);
    }
    if (typeof v.base64 === "string")
        return Buffer.from(v.base64, "base64");
    if (typeof v.key === "string" && opts.principal.kind === "internal" && opts.files) {
        const bytes = await opts.files().get(v.key);
        if (bytes)
            return Buffer.from(bytes);
        throw errors.badRequest("the stored file is gone");
    }
    throw errors.badRequest("not a file param: pass { base64 }, { directUploadToken } or (from the backend) { key }");
}
