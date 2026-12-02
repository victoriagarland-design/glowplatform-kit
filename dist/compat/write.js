import { randomUUID } from "node:crypto";
import { recordPendingDelete, forgetPendingDelete, safeMessage, filesTableInTransaction } from "../files/pending-deletes.js";
import { deleteIfUnreferenced, dropShare, lockKeyShared, recordShare } from "./file-refs.js";
import { FileChangedError, FileExistsError, FileNotFoundError, fileKey, isPublicKey, servableType } from "../files/index.js";
import { scopeCondition } from "../tenancy/index.js";
import { SHOP_SESSION_ROLE } from "./permissions.js";
import { fieldsOf, GadgetRecord, recordMeta } from "./client/records.js";
import { errors, KitApiError } from "./errors.js";
import { MAX_SQL_PARAMS, asScopeTarget, compileFilter, compileSearch, findMany, scopeSql, scopeTargetResolver } from "./read.js";
import { q, Sql } from "./sql.js";
import { encodeValue, linkId, parseId } from "./values.js";
import { checkFileSize, fieldFileKey, fileShopId, ownFileKeyShop, reserveId } from "./files.js";
export const DIRECT_UPLOAD_LOCK = "glow-kit:direct-upload:";
const RESERVED_ID = Symbol("reservedId");
const PENDING_FILES = Symbol("pendingFiles");
const UNRESOLVED_SHOP = Symbol("unresolvedShop");
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AUTO = new Set(["createdAt", "updatedAt"]);
export function apiIdentifierOf(model, key) {
    for (const ref of model.fields.values())
        if (ref.kind === "belongsTo" && ref.column.key === key)
            return ref.name;
    return key;
}
export function validate(model, values, creating) {
    const out = [];
    const fail = (key, message) => out.push({ apiIdentifier: apiIdentifierOf(model, key), message });
    for (const c of model.columns.values()) {
        if (c.key === "id" && !model.externalId)
            continue;
        if (AUTO.has(c.key))
            continue;
        const present = Object.hasOwn(values, c.key);
        const v = values[c.key];
        if ((c.notNull || c.required === true) && ((creating && (!present || v === null || v === undefined) && c.default === undefined) || (present && v === null))) {
            fail(c.key, "is required");
            continue;
        }
        if (!present || v === null || v === undefined)
            continue;
        const rules = (c.validations ?? {});
        if ((c.email || c.gadgetType === "email") && !EMAIL.test(String(v)))
            fail(c.key, "is not a valid email address");
        for (const pattern of [rules.regex ?? []].flat()) {
            if (!new RegExp(pattern).test(String(v)))
                fail(c.key, `does not match the required pattern ${pattern}`);
        }
        const range = rules.numberRange;
        if (range && typeof v === "number") {
            if (range.min !== null && range.min !== undefined && v < range.min)
                fail(c.key, `must be greater than or equal to ${range.min}`);
            if (range.max !== null && range.max !== undefined && v > range.max)
                fail(c.key, `must be less than or equal to ${range.max}`);
        }
        const length = (rules.stringLength ?? rules.length);
        if (length && typeof v === "string") {
            if (length.min !== null && length.min !== undefined && v.length < length.min)
                fail(c.key, `must be at least ${length.min} characters long`);
            if (length.max !== null && length.max !== undefined && v.length > length.max)
                fail(c.key, `must be at most ${length.max} characters long`);
        }
        const size = rules.fileSizeRange;
        if (size && c.gadgetType === "file") {
            const bytes = (typeof v === "string" ? JSON.parse(v) : v).size ?? 0;
            if (size.min !== null && size.min !== undefined && bytes < size.min)
                fail(c.key, `must be at least ${size.min} bytes`);
            if (size.max !== null && size.max !== undefined && bytes > size.max)
                fail(c.key, `must be smaller than ${size.max} bytes`);
        }
        if (c.enumOptions && rules.acceptUnlistedOptions !== true && typeof v === "string" && !c.enumOptions.includes(v)) {
            fail(c.key, `must be one of ${c.enumOptions.join(", ")}`);
        }
    }
    return out;
}
export async function columnValues(ctx, model, fields, only, target = {}) {
    const values = {};
    const files = [];
    const viaRelation = new Set();
    for (const [name, value] of Object.entries(fields)) {
        const ref = model.fields.get(name);
        if (ref?.kind === "belongsTo" && value !== undefined && (!only || only.has(name)))
            viaRelation.add(ref.column.key);
    }
    for (const [name, value] of Object.entries(fields)) {
        if (value === undefined || (only && !only.has(name)))
            continue;
        const ref = model.fields.get(name);
        if (!ref)
            continue;
        if (ref.kind === "belongsTo") {
            values[ref.column.key] = linkId(value, name);
            continue;
        }
        if (ref.kind !== "column")
            continue;
        const c = ref.column;
        if (c.gadgetType === "belongsTo") {
            if (!viaRelation.has(c.key))
                values[c.key] = linkId(value, name);
        }
        else if (c.gadgetType === "file")
            files.push([c, value]);
        else
            values[c.key] = value === null ? null : encodeValue(c, value);
    }
    const key = async (c, fileName) => {
        if (target.id === undefined) {
            if (model.externalId) {
                if (values.id === undefined || values.id === null)
                    throw errors.badRequest(`${model.name}.${c.key}: set the record's id before attaching a file`);
                target.id = String(values.id);
            }
            else {
                target.id = await reserveId(ctx, model);
                values.id = target.id;
                values[RESERVED_ID] = true;
            }
        }
        const shopId = await fileShopId(ctx, model, values, target.id);
        if (shopId === null) {
            const unresolved = (values[UNRESOLVED_SHOP] ??= []);
            unresolved.push(c.key);
            return fieldFileKey(model, c, "unscoped", target.id, fileName);
        }
        return fieldFileKey(model, c, shopId, target.id, fileName);
    };
    const pending = [];
    for (const [c, value] of files)
        values[c.key] = await fileValue(ctx, model, c, value, key, pending);
    if (pending.length)
        values[PENDING_FILES] = pending;
    return values;
}
async function fileValue(ctx, model, c, value, keyFor, pending) {
    if (value === null)
        return null;
    const v = value;
    const field = apiIdentifierOf(model, c.key);
    if (typeof v.key === "string") {
        if (ctx.principal.kind === "shop")
            throw errors.badRequest(`${model.name}.${c.key}: a stored file { key } can only be set by the App's backend; upload with a direct upload token`);
        return JSON.stringify(v);
    }
    const fileName = typeof v.fileName === "string" && v.fileName ? v.fileName : "file";
    if (typeof v.directUploadToken === "string") {
        const resolve = ctx.uploads?.resolveDirectUpload;
        if (!resolve || !ctx.files)
            throw errors.badRequest(`${model.name}.${c.key}: direct uploads need a file store`);
        if (ctx.runner.inTransaction)
            await ctx.runner.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`${DIRECT_UPLOAD_LOCK}${v.directUploadToken}`]);
        const staged = await resolve({ token: v.directUploadToken, principal: ctx.principal });
        if (!staged)
            throw errors.invalidRecord(model.name, [{ apiIdentifier: field, message: "refers to no uploaded file (the direct upload token is unknown, expired or not this Shop's)" }]);
        checkFileSize(model, c, staged.size, field);
        const mimeType = servableType(typeof v.mimeType === "string" && v.mimeType ? v.mimeType : staged.mimeType);
        const storedType = servableType(staged.mimeType);
        const key = await keyFor(c, fileName);
        pending.push({
            key,
            column: c.key,
            staged: staged.key,
            async write(store) {
                try {
                    await store.copy(staged.key, key, { ifNotExists: true, ifSourceGeneration: staged.generation, contentType: storedType });
                }
                catch (error) {
                    if (error instanceof FileChangedError)
                        throw errors.invalidRecord(model.name, [{ apiIdentifier: field, message: "the uploaded file changed while it was being attached; upload it again" }]);
                    if (error instanceof FileNotFoundError && error.key === staged.key)
                        throw errors.invalidRecord(model.name, [{ apiIdentifier: field, message: "the uploaded file is gone (it expired or was already attached); upload it again" }]);
                    throw error;
                }
            },
        });
        return JSON.stringify({ key, fileName, mimeType, size: staged.size });
    }
    if (v.copyURL !== undefined)
        throw errors.badRequest(`${model.name}.${c.key}: { copyURL } is not supported; upload with a direct upload token or pass { base64 } from the backend`);
    if (typeof v.base64 !== "string")
        throw errors.badRequest(`${model.name}.${c.key}: pass { base64, fileName } or { directUploadToken }`);
    if (!ctx.files)
        throw errors.badRequest(`${model.name}.${c.key}: no file store is configured`);
    const mimeType = servableType(typeof v.mimeType === "string" && v.mimeType ? v.mimeType : undefined);
    const body = Buffer.from(v.base64, "base64");
    checkFileSize(model, c, body.byteLength, field);
    const key = await keyFor(c, fileName);
    pending.push({
        key,
        column: c.key,
        async write(store) {
            await store.put(key, body, { contentType: mimeType, ifNotExists: true });
        },
    });
    return JSON.stringify({ key, fileName, mimeType, size: body.byteLength });
}
function pgToKitError(model, error) {
    const e = error;
    if (e?.code === "23505") {
        const cols = /Key \(([^)]+)\)/.exec(e.detail ?? "")?.[1]?.split(", ") ?? [];
        const key = [...model.columns.values()].find((c) => c.column === cols[0])?.key ?? cols[0] ?? "id";
        return errors.invalidRecord(model.name, [{ apiIdentifier: apiIdentifierOf(model, key), message: "must be unique" }]);
    }
    if (e?.code === "23503") {
        const col = /Key \(([^)]+)\)/.exec(e.detail ?? "")?.[1];
        const key = [...model.columns.values()].find((c) => c.column === col)?.key ?? col ?? "id";
        return errors.invalidRecord(model.name, [{ apiIdentifier: apiIdentifierOf(model, key), message: "must refer to an existing record" }]);
    }
    if (e?.code === "23502") {
        const key = [...model.columns.values()].find((c) => c.column === e.column)?.key ?? e.column ?? "?";
        return errors.invalidRecord(model.name, [{ apiIdentifier: apiIdentifierOf(model, key), message: "is required" }]);
    }
    return error;
}
const protectedKeys = new WeakMap();
export function shopProtectedKeys(model) {
    let keys = protectedKeys.get(model);
    if (keys === undefined) {
        const owned = [...model.columns.values()].filter((c) => c.shopify === true).map((c) => c.key);
        keys = owned.length ? new Set(["id", ...owned]) : null;
        protectedKeys.set(model, keys);
    }
    return keys;
}
async function guardShopWrite(ctx, model, v, creating) {
    const principal = ctx.principal;
    if (principal.kind !== "shop")
        return;
    await guardShopRow(ctx, model, v, creating);
    await guardShopLinks(ctx, model, v, creating);
}
async function guardShopLinks(ctx, model, v, creating) {
    const principal = ctx.principal;
    if (principal.kind !== "shop")
        return;
    const refuse = () => errors.permissionDenied(SHOP_SESSION_ROLE, creating ? "create" : "update", model.name);
    for (const ref of model.fields.values()) {
        if (ref.kind !== "belongsTo" || !Object.hasOwn(v, ref.column.key))
            continue;
        const id = v[ref.column.key];
        if (id === null || id === undefined)
            continue;
        const target = ctx.schema.model(ref.relation.model);
        if (!target || target.scope.scope === "global")
            continue;
        if (target.scope.scope === "root") {
            if (String(id) !== principal.shopId)
                throw refuse();
            continue;
        }
        const page = await findMany({ ...ctx, canRead: undefined }, target, { select: { id: true }, filter: { id: { equals: String(id) } }, first: 1 });
        if (!page.records.length)
            throw refuse();
    }
}
async function guardShopRow(ctx, model, v, creating) {
    const principal = ctx.principal;
    if (principal.kind !== "shop")
        return;
    const refuse = () => errors.permissionDenied(SHOP_SESSION_ROLE, creating ? "create" : "update", model.name);
    const rule = model.scope;
    const same = (x) => x !== null && x !== undefined && String(x) === principal.shopId;
    switch (rule.scope) {
        case "global":
            throw refuse();
        case "root": {
            if (creating)
                throw errors.shopFieldsProtected(SHOP_SESSION_ROLE, "create", []);
            const keys = shopProtectedKeys(model);
            if (!keys)
                throw new Error(`compat: the manifest marks no ${model.name} field as Shopify-owned (it predates port-schema's \`shopify\` column flag), so a Shop session cannot write the row; re-run port-schema`);
            const touched = Object.keys(v).filter((k) => keys.has(k));
            if (touched.length)
                throw errors.shopFieldsProtected(SHOP_SESSION_ROLE, "update", touched.map((k) => apiIdentifierOf(model, k)));
            return;
        }
        case "shop":
            if (creating ? !same(v[rule.column]) : Object.hasOwn(v, rule.column) && !same(v[rule.column]))
                throw refuse();
            return;
        case "via": {
            const step = rule.path[0];
            if (!creating && !Object.hasOwn(v, step.column))
                return;
            const parentId = v[step.column];
            const parent = ctx.schema.model(step.model);
            if (parentId === null || parentId === undefined || !parent)
                throw refuse();
            const page = await findMany(ctx, parent, { select: { id: true }, filter: { id: { equals: String(parentId) } }, first: 1 });
            if (!page.records.length)
                throw refuse();
            return;
        }
    }
}
const pendingOf = (values) => values[PENDING_FILES] ?? [];
function refuseUnresolvedShop(model, values) {
    const fields = values[UNRESOLVED_SHOP];
    if (!fields?.length)
        return;
    const via = shopColumnOf(model);
    const shop = via ? apiIdentifierOf(model, via) : "its Shop";
    throw errors.invalidRecord(model.name, fields.map((k) => ({
        apiIdentifier: apiIdentifierOf(model, k),
        message: `cannot be stored while the record has no Shop (${shop} is not set, or does not lead to a Shop): the file would sit outside every Shop's files and survive shop/redact; set ${shop} first`,
    })));
}
function shopColumnOf(model) {
    const rule = model.scope;
    return rule.scope === "shop" ? rule.column : rule.scope === "via" ? rule.path[0].column : undefined;
}
async function moveFilesWithShop(ctx, model, id, v) {
    const column = shopColumnOf(model);
    if (!ctx.files || !column || !Object.hasOwn(v, column))
        return [];
    const own = fileColumns(model, model.columns.keys()).filter((c) => !Object.hasOwn(v, c.key));
    const below = descendantsWithFiles(ctx, model);
    if (!own.length && !below.length)
        return [];
    const shopField = apiIdentifierOf(model, column);
    const next = await fileShopId(ctx, model, v, id);
    if (below.length && (await fileShopId(ctx, model, {}, id)) !== next) {
        for (const d of below) {
            const hit = await ctx.runner.query(d.sql, [id]);
            if (hit.rowCount) {
                throw errors.invalidRecord(model.name, [
                    { apiIdentifier: shopField, message: `cannot move to another Shop while ${d.model} records under it have files (they are keyed by this record's Shop); remove or move those files first` },
                ]);
            }
        }
    }
    if (!own.length)
        return [];
    const res = await ctx.runner.query(`select ${own.map((c, i) => `${q(c.column)} as f${i}`).join(", ")} from ${q(model.table)} where "id" = $1 for update`, [id]);
    const row = res.rows[0];
    if (!row)
        return [];
    const store = ctx.files();
    const moves = [];
    for (const [i, c] of own.entries()) {
        const file = storedFile(row[`f${i}`]);
        if (!file)
            continue;
        const at = ownFileKeyShop(file.key, model.name, id);
        if (at === null || at === next)
            continue;
        if (next === null) {
            throw errors.invalidRecord(model.name, [
                { apiIdentifier: shopField, message: `cannot be cleared while the record has files: they would sit outside every Shop's files and survive shop/redact; remove the files first` },
            ]);
        }
        if (!(await store.exists(file.key)))
            continue;
        const from = file.key;
        const key = fileKey({ model: model.name, shopId: next, recordId: id, fileName: file.fileName, public: isPublicKey(from) });
        v[c.key] = JSON.stringify({ ...file, key });
        moves.push({
            key,
            async write(s) {
                await s.copy(from, key, { ifNotExists: true });
            },
        });
    }
    return moves;
}
function descendantsWithFiles(ctx, model) {
    const out = [];
    for (const d of ctx.schema.models.values()) {
        const rule = d.scope;
        if (rule.scope !== "via")
            continue;
        const at = rule.path.findIndex((step) => step.model === model.name);
        const files = fileColumns(d, d.columns.keys());
        if (at < 0 || !files.length)
            continue;
        const tables = [d, ...rule.path.slice(0, at).map((step) => ctx.schema.model(step.model))];
        if (tables.some((t) => !t))
            continue;
        const colOf = (j) => tables[j].columns.get(rule.path[j].column)?.column;
        if (rule.path.slice(0, at + 1).some((_, j) => !colOf(j)))
            continue;
        let where = `${q(colOf(at))} = $1`;
        for (let j = at - 1; j >= 0; j--)
            where = `${q(colOf(j))} in (select "id" from ${q(tables[j + 1].table)} where ${where})`;
        out.push({ model: d.name, sql: `select 1 from ${q(d.table)} where ${where} and (${files.map((c) => `${q(c.column)} is not null`).join(" or ")}) limit 1` });
    }
    return out;
}
async function storeFiles(ctx, pending) {
    if (!pending.length)
        return [];
    const store = ctx.files();
    const stored = [];
    try {
        for (const file of pending) {
            await file.write(store);
            stored.push(file);
            if (file.staged && ctx.runner.inTransaction) {
                await store.delete(file.staged).then(() => void (file.stagedDeleted = true), () => { });
            }
        }
    }
    catch (error) {
        await discardFiles(ctx, stored);
        throw error;
    }
    return stored;
}
async function discardFiles(ctx, stored) {
    if (!stored.length)
        return;
    const store = ctx.files();
    await Promise.all(stored.map(async (f) => {
        if (f.stagedDeleted) {
            try {
                await store.copy(f.key, f.staged, { ifNotExists: true });
            }
            catch (error) {
                if (!(error instanceof FileExistsError)) {
                    ctx.runner.onAfterCommitError(new Error(`could not put the direct upload back at ${JSON.stringify(f.staged)} (${error?.message ?? error}); ` +
                        `kept ${JSON.stringify(f.key)}, now its only copy, for a sweep (the token no longer works)`, { cause: error }));
                    return;
                }
            }
            f.stagedDeleted = false;
        }
        await store.delete(f.key).catch(() => { });
    }));
}
export const COMMIT_IN_FLIGHT_WAIT_MS = 2_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function discardUncommitted(ctx, model, id, xid, stored) {
    const keys = stored.map((f) => JSON.stringify(f.key)).join(", ");
    const deadline = performance.now() + COMMIT_IN_FLIGHT_WAIT_MS;
    let status;
    for (let pause = 25;; pause = Math.min(pause * 2, 250)) {
        try {
            status = (await ctx.runner.query("select pg_xact_status($1::xid8) as status", [xid])).rows[0]?.status ?? null;
        }
        catch (error) {
            throw new Error(`${model.name} ${id}: the transaction's COMMIT failed with its outcome unknown, and its status (xid ${xid}) could not be read back (${error.message}); ` +
                `kept ${keys} for a sweep rather than risk deleting a committed row's file`, { cause: error });
        }
        if (status !== "in progress" || performance.now() >= deadline)
            break;
        await sleep(pause);
    }
    if (status === "aborted")
        return discardFiles(ctx, stored);
    if (status === "committed")
        return;
    throw new Error(`${model.name} ${id}: the transaction's COMMIT failed with its outcome unknown, and its status (xid ${xid}) is ${status === null ? "unknown to Postgres" : `still "${status}" after ${COMMIT_IN_FLIGHT_WAIT_MS} ms`}; ` +
        `kept ${keys} for a sweep rather than risk deleting a committed row's file`);
}
async function keepFiles(ctx, model, id, stored) {
    if (!stored.length)
        return;
    if (ctx.runner.inTransaction) {
        const xid = (await ctx.runner.query("select pg_current_xact_id()::text as xid")).rows[0].xid;
        ctx.runner.onRollback(({ commitUnknown }) => (commitUnknown ? discardUncommitted(ctx, model, id, xid, stored) : discardFiles(ctx, stored)));
    }
    const store = ctx.files();
    for (const f of stored)
        if (f.staged && !f.stagedDeleted)
            await ctx.runner.afterCommit(() => store.delete(f.staged).catch(() => { }));
}
export function isRecordFileKey(key, model, id) {
    return ownFileKeyShop(key, model.name, id) !== null;
}
function storedFile(value) {
    if (value === null || value === undefined)
        return undefined;
    try {
        const file = (typeof value === "string" ? JSON.parse(value) : value);
        return typeof file?.key === "string" ? file : undefined;
    }
    catch {
        return undefined;
    }
}
const storedKey = (value) => storedFile(value)?.key;
async function dropUnreferenced(ctx, model, id, keys, fields, replacedBy = [], deferred) {
    if (!ctx.files)
        return;
    const store = ctx.files();
    const seen = new Set();
    for (const [i, key] of keys.entries()) {
        if (!key)
            continue;
        const own = isRecordFileKey(key, model, id);
        if (!own)
            await dropShare(ctx.runner, { key, model: model.name, recordId: String(id), field: fields[i] ?? "" });
        if (seen.has(key))
            continue;
        seen.add(key);
        const oldShop = own ? ownFileKeyShop(key, model.name, id) : null;
        const next = replacedBy[i];
        const newShop = own && next ? ownFileKeyShop(next, model.name, id) : null;
        const pending = await recordPendingDelete(ctx.runner, {
            key,
            model: model.name,
            recordId: String(id),
            oldShop,
            newShop: newShop !== null && newShop !== oldShop ? newShop : null,
        });
        const cleanup = async () => {
            try {
                await ctx.runner.transaction(() => deleteIfUnreferenced(ctx.runner, ctx.schema, store, key));
            }
            catch (error) {
                try {
                    const fields = {
                        key,
                        model: model.name,
                        recordId: String(id),
                        oldShop,
                        ...(newShop !== null && newShop !== oldShop ? { newShop } : {}),
                        err: safeMessage(error),
                    };
                    ctx.logger?.error(fields, "a file this write dropped could not be deleted; it stays in the store under the old key (after a Shop move, under the old Shop) until the Kit's upkeep retries it");
                }
                catch {
                }
                return;
            }
            await forgetPendingDelete(ctx.runner, pending).catch(() => { });
        };
        if (deferred)
            deferred.push(cleanup);
        else
            await ctx.runner.afterCommit(cleanup);
    }
}
async function guardKeyRefs(ctx, model, id, v, fresh, before, beforeCols) {
    if (!ctx.files)
        return;
    const store = ctx.files();
    for (const c of fileColumns(model, Object.keys(v))) {
        const key = storedKey(v[c.key]);
        if (!key || fresh.has(key))
            continue;
        if (before && beforeCols) {
            const at = beforeCols.indexOf(c);
            if (at >= 0 && storedKey(before[`f${at}`]) === key)
                continue;
        }
        await lockKeyShared(ctx.runner, key);
        if (!(await store.exists(key))) {
            throw errors.invalidRecord(model.name, [{ apiIdentifier: apiIdentifierOf(model, c.key), message: "names a stored file that no longer exists" }]);
        }
        if (!isRecordFileKey(key, model, id))
            await recordShare(ctx.runner, { key, model: model.name, recordId: String(id), field: c.key });
    }
}
function setsKeyRef(model, values) {
    const fresh = new Set(pendingOf(values).map((f) => f.key));
    return fileColumns(model, Object.keys(values)).some((c) => {
        const key = storedKey(values[c.key]);
        return !!key && !fresh.has(key);
    });
}
const fileColumns = (model, keys) => [...keys].map((k) => model.columns.get(k)).filter((c) => c?.gadgetType === "file");
export function insertRow(ctx, model, values, opts = {}) {
    if (ctx.files && setsKeyRef(model, values))
        return dropsAtomically(ctx, model, () => insertRowNow(ctx, model, values, opts));
    return insertRowNow(ctx, model, values, opts);
}
async function insertRowNow(ctx, model, values, opts = {}) {
    if (opts.callerId)
        values[RESERVED_ID] = true;
    const v = withDefaults(model, values, true);
    await guardShopWrite(ctx, model, v, true);
    const problems = validate(model, v, true);
    if (problems.length)
        throw errors.invalidRecord(model.name, problems);
    refuseUnresolvedShop(model, values);
    const stored = await storeFiles(ctx, pendingOf(values));
    const keys = Object.keys(v).filter((k) => model.columns.has(k));
    const params = keys.map((k) => v[k]);
    const cols = keys.map((k) => q(model.columns.get(k).column));
    const text = keys.length
        ? `insert into ${q(model.table)} (${cols.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")}) returning "id"`
        : `insert into ${q(model.table)} default values returning "id"`;
    let id;
    try {
        const res = await ctx.runner.query(text, params);
        id = String(res.rows[0].id);
    }
    catch (error) {
        await discardFiles(ctx, stored);
        throw pgToKitError(model, error);
    }
    try {
        await guardKeyRefs(ctx, model, id, v, new Set(stored.map((f) => f.key)));
    }
    catch (error) {
        await discardFiles(ctx, stored);
        throw error;
    }
    await keepFiles(ctx, model, id, stored);
    if (opts.callerId && !model.externalId)
        await advanceIdSequence(ctx, model, id);
    return id;
}
async function advanceIdSequence(ctx, model, id) {
    const idColumn = model.columns.get("id")?.column ?? "id";
    await ctx.runner.query(`select setval(s, greatest($3::bigint, coalesce(pg_sequence_last_value(s), 0))) from (select pg_get_serial_sequence($1, $2)::regclass as s) x where s is not null`, [q(model.table), idColumn, id]);
}
async function dropsAtomically(ctx, model, fn) {
    if (!ctx.files || !fileColumns(model, model.columns.keys()).length)
        return fn();
    const body = async () => {
        await filesTableInTransaction(ctx.runner, ctx.runner.db, (hook) => ctx.runner.afterCommit(hook));
        return fn();
    };
    return ctx.runner.inTransaction ? body() : ctx.runner.transaction(body);
}
async function recheckPendingShop(ctx, model, id, v, values) {
    const pending = pendingOf(values);
    if (!pending.length)
        return;
    const now = await fileShopId(ctx, model, v, id);
    for (const file of pending) {
        const at = ownFileKeyShop(file.key, model.name, id);
        if (at !== null && at === now)
            continue;
        const field = file.column ? apiIdentifierOf(model, file.column) : "id";
        throw errors.invalidRecord(model.name, [
            { apiIdentifier: field, message: "the record's Shop changed while this file was being attached (another write moved or cleared it); try again" },
        ]);
    }
}
export function updateRow(ctx, model, id, values) {
    return dropsAtomically(ctx, model, () => updateRowNow(ctx, model, id, values));
}
async function updateRowNow(ctx, model, id, values) {
    const v = withDefaults(model, values, false);
    await guardShopWrite(ctx, model, v, false);
    const problems = validate(model, v, false);
    if (problems.length)
        throw errors.invalidRecord(model.name, problems);
    refuseUnresolvedShop(model, values);
    const moves = await moveFilesWithShop(ctx, model, id, v);
    const params = [];
    const p = (x) => (params.push(x), `$${params.length}`);
    const sets = Object.keys(v)
        .filter((k) => model.columns.has(k) && k !== "id")
        .map((k) => `${q(model.columns.get(k).column)} = ${p(v[k])}`);
    const scope = scopeCondition(asScopeTarget(model), "r", ctx.principal, p, scopeTargetResolver(ctx)) ?? "true";
    const text = `update ${q(model.table)} r set ${sets.join(", ")} where r."id" = ${p(id)} and ${scope} returning r."id"`;
    const replacing = ctx.files ? fileColumns(model, Object.keys(v)) : [];
    let before;
    if (replacing.length) {
        const res = await ctx.runner.query(`select ${replacing.map((c, i) => `${q(c.column)} as f${i}`).join(", ")} from ${q(model.table)} where "id" = $1 for update`, [id]);
        before = res.rows[0];
        if (before)
            await recheckPendingShop(ctx, model, id, v, values);
        if (before)
            await guardKeyRefs(ctx, model, id, v, new Set([...pendingOf(values), ...moves].map((f) => f.key)), before, replacing);
    }
    const stored = await storeFiles(ctx, [...pendingOf(values), ...moves]);
    let updated;
    try {
        const res = await ctx.runner.query(text, params);
        updated = res.rowCount === 1;
    }
    catch (error) {
        await discardFiles(ctx, stored);
        throw pgToKitError(model, error);
    }
    if (!updated)
        await discardFiles(ctx, stored);
    else {
        await keepFiles(ctx, model, id, stored);
        if (before) {
            await dropUnreferenced(ctx, model, id, replacing.map((c, i) => (storedKey(before[`f${i}`]) === storedKey(v[c.key]) ? undefined : storedKey(before[`f${i}`]))), replacing.map((c) => c.key), replacing.map((c) => storedKey(v[c.key])));
        }
    }
    return updated;
}
export function deleteRow(ctx, model, id) {
    return dropsAtomically(ctx, model, () => deleteRowNow(ctx, model, id));
}
async function deleteRowNow(ctx, model, id) {
    const params = [];
    const p = (x) => (params.push(x), `$${params.length}`);
    const scope = scopeCondition(asScopeTarget(model), "r", ctx.principal, p, scopeTargetResolver(ctx)) ?? "true";
    const files = ctx.files ? fileColumns(model, model.columns.keys()) : [];
    const returning = files.length ? ` returning ${files.map((c, i) => `r.${q(c.column)} as f${i}`).join(", ")}` : "";
    let res;
    try {
        res = await ctx.runner.query(`delete from ${q(model.table)} r where r."id" = ${p(parseId(id))} and ${scope}${returning}`, params);
    }
    catch (error) {
        throw pgToKitError(model, error);
    }
    if (res.rowCount !== 1)
        return false;
    if (files.length)
        await dropUnreferenced(ctx, model, String(parseId(id)), files.map((_, i) => storedKey(res.rows[0]?.[`f${i}`])), files.map((c) => c.key));
    return true;
}
export async function deleteMany(ctx, model, args = {}) {
    if (ctx.runner.inTransaction)
        return ctx.runner.transaction(() => dropsAtomically(ctx, model, () => deleteManyNow(ctx, model, args)));
    let total = 0;
    for (;;) {
        const n = await ctx.runner.transaction(() => dropsAtomically(ctx, model, () => deleteManyNow(ctx, model, args, true)));
        total += n;
        if (n < 250)
            return total;
    }
}
async function deleteManyNow(ctx, model, args = {}, singleChunk = false) {
    if (Object.hasOwn(args, "filter") && args.filter === undefined)
        throw errors.badRequest("deleteMany filter is undefined; omit it deliberately for an unfiltered delete");
    const extra = Object.keys(args).filter((k) => k !== "filter" && k !== "search" && args[k] !== undefined);
    if (extra.length)
        throw errors.badRequest(`deleteMany takes filter and search (got ${extra.join(", ")})`);
    const c = { sql: new Sql(), ctx, rootFilter: args.filter, strictDeleteFilter: true };
    const a = c.sql.alias();
    const filter = compileFilter(c, model, args.filter, a);
    if (Object.hasOwn(args, "filter") && filter === "true")
        throw errors.badRequest("deleteMany filter is unconditional; omit it deliberately for an unfiltered delete");
    const where = [scopeSql(c, model, a), filter, compileSearch(c, model, args.search, a)?.where ?? "true"];
    const files = ctx.files ? fileColumns(model, model.columns.keys()) : [];
    if (c.sql.params.length > MAX_SQL_PARAMS)
        throw errors.badRequest(`deleteMany filter has ${c.sql.params.length} values; the Kit allows ${MAX_SQL_PARAMS} per delete`);
    const returning = files.length ? ` returning ${a}."id" as rid, ${files.map((f, i) => `${a}.${q(f.column)} as f${i}`).join(", ")}` : "";
    const cursor = q(`delete_${randomUUID().replaceAll("-", "_")}`);
    let total = 0;
    try {
        await ctx.runner.query(`declare ${cursor} no scroll cursor for select ${a}."id" from ${q(model.table)} ${a} where ${where.join(" and ")} order by ${a}."id"${singleChunk ? " limit 250" : ""} for update of ${a}`, c.sql.params);
        for (;;) {
            const page = await ctx.runner.query(`fetch forward 250 from ${cursor}`);
            if (!page.rows.length)
                break;
            const ids = page.rows.map((row) => String(row.id));
            const res = await ctx.runner.query(`delete from ${q(model.table)} ${a} where ${a}."id" = any($1::bigint[])${returning}`, [ids]);
            total += res.rowCount ?? 0;
            const cleanups = [];
            if (files.length)
                for (const row of res.rows)
                    await dropUnreferenced(ctx, model, String(row.rid), files.map((_, i) => storedKey(row[`f${i}`])), files.map((c) => c.key), [], cleanups);
            if (cleanups.length)
                await ctx.runner.afterCommit(async () => { for (const cleanup of cleanups)
                    await cleanup(); });
            if (singleChunk || page.rows.length < 250)
                break;
        }
        await ctx.runner.query(`close ${cursor}`);
    }
    catch (error) {
        throw pgToKitError(model, error);
    }
    return total;
}
function withDefaults(model, values, creating) {
    const now = new Date().toISOString();
    const v = { ...values };
    if (model.columns.has("updatedAt"))
        v.updatedAt = now;
    if (creating) {
        if (model.columns.has("createdAt") && v.createdAt === undefined)
            v.createdAt = now;
        for (const c of model.columns.values()) {
            if (v[c.key] !== undefined || c.default === undefined || c.default === "now")
                continue;
            v[c.key] = encodeValue(c, c.default);
        }
        if (!model.externalId && !values[RESERVED_ID])
            delete v.id;
    }
    else {
        delete v.createdAt;
    }
    return v;
}
export async function loadRecord(ctx, model, id) {
    const page = await findMany(ctx, model, { filter: { id: { equals: id } }, first: 1 });
    const row = page.records[0];
    if (!row)
        return null;
    return recordFromRow(model, row, true);
}
export function recordFromRow(model, row, persisted) {
    const fields = { ...row };
    delete fields.__typename;
    for (const k of model.dateTimeFields)
        if (typeof fields[k] === "string")
            fields[k] = new Date(fields[k]);
    return new GadgetRecord(fields, { model: model.name, persisted });
}
export function newRecord(model) {
    const fields = {};
    for (const c of model.columns.values()) {
        if (c.key === "id" || AUTO.has(c.key))
            continue;
        fields[c.key] = c.default !== undefined && c.default !== "now" ? c.default : null;
    }
    return new GadgetRecord(fields, { model: model.name, persisted: false });
}
export async function saveRecord(ctx, model, record) {
    const meta = recordMeta(record);
    const fields = fieldsOf(record);
    if (!meta.persisted) {
        const values = await columnValues(ctx, model, fields, undefined, {});
        const id = await insertRow(ctx, model, values);
        await refresh(ctx, model, record, id);
        return;
    }
    const changed = new Set(Object.keys(fields).filter((k) => record.changed(k)));
    if (!changed.size)
        return;
    const id = String(record.id);
    const values = await columnValues(ctx, model, fields, changed, { id });
    if (!(await updateRow(ctx, model, id, values)))
        throw errors.recordNotFound(model.name, id);
    await refresh(ctx, model, record, id);
}
export async function deleteRecordRow(ctx, model, record) {
    const id = String(record.id);
    if (!(await deleteRow(ctx, model, id)))
        throw errors.recordNotFound(model.name, id);
    recordMeta(record).persisted = false;
}
async function refresh(ctx, model, record, id) {
    const fresh = await loadRecord({ ...ctx, principal: { kind: "internal" } }, model, id);
    if (!fresh)
        throw new KitApiError(500, { errors: [{ message: `${model.name} ${id} vanished after save`, extensions: { fromSandbox: false } }] });
    for (const ref of model.fields.values())
        if (ref.kind === "belongsTo")
            delete record[ref.name];
    Object.assign(record, fieldsOf(fresh));
    record.flushChanges();
    recordMeta(record).persisted = true;
}
