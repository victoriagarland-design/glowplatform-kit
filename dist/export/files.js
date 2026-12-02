import { createHash } from "node:crypto";
import { Readable, Transform } from "node:stream";
import { crc32c, crc32cBase64, FileExistsError, fileKey } from "../files/index.js";
import { isGadgetUrl } from "./gadget.js";
import { filesDigest, quoteIdent as q } from "./rows.js";
export const URL_REFRESH_MARGIN_MS = 5 * 60 * 1000;
export const DEFAULT_URL_TTL_MS = 3 * 60 * 60 * 1000;
export function sourceIdentity(url) {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`;
}
export function urlExpiry(url) {
    let u;
    try {
        u = new URL(url);
    }
    catch {
        return null;
    }
    const p = u.searchParams;
    const date = p.get("X-Goog-Date") ?? p.get("X-Amz-Date");
    const expires = p.get("X-Goog-Expires") ?? p.get("X-Amz-Expires");
    if (date && expires && /^\d{8}T\d{6}Z$/.test(date)) {
        const start = Date.UTC(+date.slice(0, 4), +date.slice(4, 6) - 1, +date.slice(6, 8), +date.slice(9, 11), +date.slice(11, 13), +date.slice(13, 15));
        return new Date(start + Number(expires) * 1000);
    }
    const v2 = p.get("Expires");
    if (v2 && /^\d+$/.test(v2))
        return new Date(Number(v2) * 1000);
    return null;
}
export function sourceCrc32c(headers) {
    const h = headers.get("x-goog-hash");
    if (!h)
        return null;
    for (const part of h.split(",")) {
        const [k, ...v] = part.trim().split("=");
        if (k === "crc32c")
            return v.join("=");
    }
    return null;
}
export class Crc32cStream extends Transform {
    crc = 0;
    bytes = 0;
    _transform(chunk, _enc, done) {
        this.crc = crc32c(chunk, this.crc);
        this.bytes += chunk.length;
        done(null, chunk);
    }
    get base64() {
        return crc32cBase64(this.crc);
    }
}
export function rawFile(raw) {
    if (raw === null || raw === undefined)
        return null;
    const nameFromUrl = (url) => {
        try {
            return decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "") || null;
        }
        catch {
            return null;
        }
    };
    if (typeof raw === "string")
        return { identity: sourceIdentity(raw), file: { url: raw }, fileName: nameFromUrl(raw), mimeType: null, byteSize: null };
    if (typeof raw !== "object")
        return null;
    const v = raw;
    const fileName = typeof v.fileName === "string" && v.fileName ? v.fileName : null;
    const mimeType = typeof v.mimeType === "string" && v.mimeType ? v.mimeType : null;
    const byteSize = typeof v.byteSize === "number" ? v.byteSize : null;
    if (typeof v.url === "string" && v.url) {
        return { identity: sourceIdentity(v.url), file: { url: v.url, fileName, mimeType, byteSize }, fileName: fileName ?? nameFromUrl(v.url), mimeType, byteSize };
    }
    const stable = JSON.stringify(Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b))));
    return { identity: `value:sha256:${createHash("sha256").update(stable).digest("hex")}`, file: null, fileName, mimeType, byteSize };
}
export async function shopIdFor(db, manifest, plan, row) {
    const scope = plan.scope;
    if (scope.scope === "root")
        return String(row.id);
    if (scope.scope === "global")
        return "global";
    if (scope.scope === "shop") {
        const v = row[scope.field];
        const id = v && typeof v === "object" && "id" in v ? v.id : v;
        return id === null || id === undefined || id === "" ? null : String(id);
    }
    let ref = row[scope.path[0].field];
    for (let i = 1; i < scope.path.length && ref !== null && ref !== undefined; i++) {
        const from = manifest.models[scope.path[i - 1].model];
        const col = from?.columns[scope.path[i].column]?.column;
        if (!from || !col)
            return null;
        const res = await db.query(`select ${q(col)}::text as v from ${q(from.table)} where "id" = $1`, [String(ref)]);
        ref = res.rows[0]?.v;
    }
    return ref === null || ref === undefined || ref === "" ? null : String(ref);
}
export async function kitShopIdFor(db, manifest, plan, recordId) {
    const scope = plan.scope;
    if (scope.scope === "root" || scope.scope === "global")
        return shopIdFor(db, manifest, plan, { id: recordId });
    const hop = scope.scope === "shop" ? { field: scope.field, column: scope.column } : scope.path[0];
    const col = manifest.models[plan.model]?.columns[hop.column]?.column;
    if (!col)
        return null;
    const res = await db.query(`select ${q(col)}::text as v from ${q(plan.table)} where "id" = $1`, [recordId]);
    return shopIdFor(db, manifest, plan, { [hop.field]: res.rows[0]?.v ?? null });
}
export async function planFiles(tx, opts) {
    const { app, plan } = opts;
    const pending = [];
    let planned = 0;
    let skipped = 0;
    let unscoped = 0;
    for (const row of opts.rows) {
        const recordId = String(row.id);
        const shopId = opts.shopIds.get(recordId) ?? null;
        for (const f of plan.files) {
            const raw = rawFile(row[f.field]);
            if (!raw)
                continue;
            const fileName = raw.fileName;
            const destKey = shopId === null ? null : fileKey({ model: plan.model, shopId, recordId, fileName: fileName ?? undefined, public: f.public });
            const res = await tx.query(`insert into kit.file_migration (app, model, record_id, field, shop_id, source, dest_key, file_name, mime_type, expected_size, status)
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         on conflict (app, model, record_id, field) do update set
           source = excluded.source, dest_key = excluded.dest_key, file_name = excluded.file_name, mime_type = excluded.mime_type,
           expected_size = excluded.expected_size, shop_id = excluded.shop_id, status = excluded.status, size = null, crc32c = null,
           attempts = 0, last_error = null, copied_at = null, updated_at = now()
         where kit.file_migration.source is distinct from excluded.source
            or (kit.file_migration.status in ('redacted', 'row_gone', 'unscoped') and kit.file_migration.status is distinct from excluded.status)
         returning status, dest_key, file_name, mime_type, expected_size::text, true as fresh`, [app, plan.model, recordId, f.field, shopId, raw.identity, destKey, fileName, raw.mimeType, raw.byteSize, shopId === null ? "unscoped" : "pending"]);
            let row0 = res.rows[0];
            if (row0 && row0.status !== "unscoped")
                planned++;
            else if (!row0) {
                const cur = await tx.query(`select status, dest_key, file_name, mime_type, expected_size::text, coalesce(copied_at < $5::timestamptz, true) as earlier
           from kit.file_migration where app = $1 and model = $2 and record_id = $3 and field = $4`, [app, plan.model, recordId, f.field, opts.copiedBefore ?? "infinity"]);
                row0 = { ...cur.rows[0], fresh: false };
                if (row0.status === "done") {
                    if (cur.rows[0].earlier)
                        skipped++;
                    continue;
                }
            }
            if (row0.status === "unscoped") {
                unscoped++;
                continue;
            }
            if (row0.status === "done" || row0.status === "redacted" || row0.status === "row_gone" || row0.dest_key === null || shopId === null)
                continue;
            pending.push({
                recordId,
                field: f.field,
                column: f.column,
                shopId,
                destKey: row0.dest_key,
                fileName: row0.file_name,
                mimeType: row0.mime_type,
                expectedSize: row0.expected_size === null ? null : Number(row0.expected_size),
                url: raw.file,
            });
        }
    }
    return { pending, planned, skipped, unscoped };
}
class DownloadStatusError extends Error {
}
class RefreshFailedError extends Error {
}
export class CopyStopped extends Error {
    reason;
    constructor(reason) {
        super(String(reason?.message ?? reason));
        this.reason = reason;
    }
}
function gate(ctx, kind) {
    try {
        ctx.gadgetRequest?.(kind);
    }
    catch (error) {
        throw new CopyStopped(error);
    }
}
const RETRY_STATUSES = new Set([429, 500, 502, 503, 504]);
const MAX_RETRY_WAIT_MS = 5 * 60 * 1000;
export function retryWaitMs(retryAfter, n, now) {
    if (retryAfter !== null) {
        const v = retryAfter.trim();
        if (/^\d+$/.test(v))
            return Math.min(Number(v) * 1000, MAX_RETRY_WAIT_MS);
        const at = Date.parse(v);
        if (Number.isFinite(at))
            return Math.min(Math.max(0, at - now), MAX_RETRY_WAIT_MS);
    }
    return Math.min(1000 * 2 ** (n - 1), MAX_RETRY_WAIT_MS);
}
function describeError(error) {
    const e = error;
    const cause = e?.cause instanceof Error ? `: ${e.cause.message}` : "";
    return `${String(e?.message ?? error)}${cause}`.replace(/\?[^\s"']*/g, "?…").slice(0, 500);
}
const isExpiredStatus = (status) => status === 400 || status === 401 || status === 403;
async function setPointer(tx, ctx, f, value) {
    const table = q(ctx.plan.table);
    const col = q(f.column);
    const digest = filesDigest(ctx.plan, "t");
    const json = JSON.stringify(value);
    if (!digest) {
        await tx.query(`update ${table} t set ${col} = $1::jsonb where t."id" = $2 and t.${col} is distinct from $1::jsonb`, [json, f.recordId]);
        return "set";
    }
    const res = await tx.query(`with w as (
       update ${table} t set ${col} = $1::jsonb
        where t."id" = $2 and t.${col} is distinct from $1::jsonb
          and exists (select 1 from kit.export_row l where l.app = $3 and l.model = $4 and l.record_id = t."id"::text and l.files is not distinct from ${digest})
       returning t."id"::text as id, ${digest} as files),
     l as (update kit.export_row l set files = w.files from w where l.app = $3 and l.model = $4 and l.record_id = w.id)
     select case when exists (select 1 from w) then 'set'
                 when exists (select 1 from ${table} t where t."id" = $2 and t.${col} = $1::jsonb) then 'same'
                 else 'kit' end as outcome`, [json, f.recordId, ctx.app, ctx.plan.model]);
    return res.rows[0].outcome;
}
export async function copyPage(ctx, files, tally) {
    if (!files.length)
        return;
    const current = new Map();
    for (const f of files)
        current.set(`${f.recordId}\u0000${f.field}`, f.url);
    let generation = 0;
    let fetchedAt = ctx.now();
    let inFlight;
    const open = new Set(files.map((f) => `${f.recordId}\u0000${f.field}`));
    let refreshFailures = 0;
    const maxRefreshFailures = Math.max(1, ctx.maxRefreshFailures ?? 2);
    let stop;
    const refresh = (seen) => {
        if (seen !== generation)
            return Promise.resolve();
        if (!inFlight && refreshFailures >= maxRefreshFailures) {
            return Promise.reject(new RefreshFailedError(`URL refresh failed ${refreshFailures} times on this page; not asked again, left for the next run's sweep`));
        }
        inFlight ??= (async () => {
            gate(ctx, "refresh");
            const ids = [...new Set([...open].map((k) => k.split("\u0000")[0]))];
            let fresh;
            try {
                fresh = await ctx.refresh(ids);
            }
            catch (error) {
                if (error instanceof CopyStopped)
                    throw error;
                refreshFailures++;
                throw new RefreshFailedError(`URL refresh failed: ${describeError(error)}`);
            }
            tally.urlRefreshes++;
            for (const k of open) {
                const [id, field] = k.split("\u0000");
                current.set(k, fresh.get(id)?.[field] ?? null);
            }
            fetchedAt = ctx.now();
            generation++;
        })().finally(() => (inFlight = undefined));
        return inFlight;
    };
    const urlFor = async (k) => {
        let file = current.get(k) ?? null;
        const expiry = file ? (file.expiresAt ?? urlExpiry(file.url) ?? new Date(fetchedAt + DEFAULT_URL_TTL_MS)) : null;
        if (!file || (expiry && expiry.getTime() - ctx.now() < ctx.refreshMarginMs)) {
            await refresh(generation);
            file = current.get(k) ?? null;
        }
        return { file, gen: generation };
    };
    const one = async (f) => {
        const k = `${f.recordId}\u0000${f.field}`;
        let outcome;
        const attempts = Math.max(1, ctx.attempts ?? 3);
        for (let attempt = 1;; attempt++) {
            try {
                outcome = await copyOne(ctx, f, () => urlFor(k), (gen) => refresh(gen).then(() => ({ file: current.get(k) ?? null, gen: generation })));
                break;
            }
            catch (error) {
                if (error instanceof CopyStopped) {
                    stop ??= error.reason;
                    open.delete(k);
                    return;
                }
                outcome = { status: "failed", size: null, crc: null, error: describeError(error) };
                if (error instanceof DownloadStatusError || error instanceof RefreshFailedError || attempt >= attempts)
                    break;
                await (ctx.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(1000 * attempt);
            }
        }
        open.delete(k);
        let status = outcome.status;
        if (outcome.status === "done") {
            const done = outcome;
            const value = { key: f.destKey, size: done.size ?? 0, ...(f.fileName ? { fileName: f.fileName } : {}), ...(f.mimeType ? { mimeType: f.mimeType } : {}) };
            const finished = await (ctx.retry ?? ((fn) => fn()))(() => ctx.db.transaction((tx) => finishCopy(tx, ctx, f, done, value)));
            if (finished === "redacted")
                tally.redacted++;
            else if (finished === "row_gone")
                tally.rowGone++;
            else {
                tally.copied++;
                tally.bytes += done.size ?? 0;
                if (finished === "kit")
                    tally.kitKept++;
            }
            status = finished === "kit" ? "kit_kept" : finished === "set" || finished === "same" ? "done" : finished;
        }
        else {
            await setStatus(ctx.db, ctx, f, outcome);
            tally.failed++;
        }
        ctx.onEvent?.({ type: "file", model: ctx.plan.model, recordId: f.recordId, field: f.field, status, bytes: outcome.size ?? 0 });
    };
    const queue = [...files];
    const workers = Array.from({ length: Math.max(1, Math.min(ctx.concurrency, queue.length)) }, async () => {
        while (stop === undefined && queue.length)
            await one(queue.shift());
    });
    await Promise.all(workers);
    if (stop !== undefined)
        throw stop;
}
async function setStatus(db, ctx, f, outcome) {
    await db.query(`update kit.file_migration set status = $5, size = coalesce($6, size), crc32c = coalesce($7, crc32c), last_error = $8,
       attempts = attempts + 1, updated_at = now(), copied_at = case when $5 = 'done' then now() else copied_at end
     where app = $1 and model = $2 and record_id = $3 and field = $4`, [ctx.app, ctx.plan.model, f.recordId, f.field, outcome.status, outcome.size, outcome.crc, outcome.error]);
}
async function finishCopy(tx, ctx, f, outcome, value) {
    const stopped = async (status, why) => {
        await ctx.store.delete(f.destKey);
        await setStatus(tx, ctx, f, { status, size: outcome.size, crc: outcome.crc, error: why });
        return status;
    };
    if (ctx.shopRedacted && f.shopId !== "global" && (await ctx.shopRedacted(tx, f.shopId))) {
        return stopped("redacted", `the Kit redacted Shop ${f.shopId} (shop/redact) while the file was copied; the copy was deleted`);
    }
    const row = await tx.query(`select 1 from ${q(ctx.plan.table)} t where t."id" = $1 for no key update of t`, [f.recordId]);
    if (!row.rows.length)
        return stopped("row_gone", "the Kit no longer holds the row; the copy was deleted");
    if (ctx.shopOf && f.shopId !== "global") {
        const now = await ctx.shopOf(tx, f.recordId);
        if (now !== f.shopId) {
            return stopped("row_gone", `the Kit moved the row to ${now === null ? "no Shop" : `Shop ${now}`} while its file was copied under Shop ${f.shopId}; the copy was deleted`);
        }
    }
    const outcomeOfPointer = await setPointer(tx, ctx, f, value);
    await setStatus(tx, ctx, f, outcome);
    return outcomeOfPointer;
}
async function download(ctx, getUrl, refreshAfter) {
    let { file, gen } = await getUrl();
    let refreshed = false;
    let retries = 0;
    const maxRetries = Math.max(0, ctx.statusRetries ?? 4);
    for (;;) {
        if (!file)
            throw new DownloadStatusError("the source has no URL for this file");
        if (isGadgetUrl(file.url))
            gate(ctx, "download");
        const res = await ctx.fetch(file.url, { redirect: "follow" });
        if (res.ok && res.body)
            return { res, file };
        await res.body?.cancel().catch(() => { });
        if (isExpiredStatus(res.status) && !refreshed) {
            refreshed = true;
            ({ file, gen } = await refreshAfter(gen));
            continue;
        }
        if (RETRY_STATUSES.has(res.status) && retries < maxRetries) {
            retries++;
            await (ctx.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms))))(retryWaitMs(res.headers.get("retry-after"), retries, ctx.now()));
            continue;
        }
        throw new DownloadStatusError(`download failed: HTTP ${res.status}${retries ? ` (after ${retries} retries)` : ""}`);
    }
}
async function sourceChecksum(ctx, getUrl, refreshAfter) {
    const { res } = await download(ctx, getUrl, refreshAfter);
    const header = sourceCrc32c(res.headers);
    const hasher = new Crc32cStream();
    for await (const chunk of Readable.fromWeb(res.body).pipe(hasher))
        void chunk;
    if (header && header !== hasher.base64)
        throw new Error("the source's bytes do not match its own CRC32C");
    return { crc: hasher.base64, size: hasher.bytes };
}
async function copyOne(ctx, f, getUrl, refreshAfter) {
    const { res, file } = await download(ctx, getUrl, refreshAfter);
    const sourceCrc = sourceCrc32c(res.headers);
    const lengthHeader = res.headers.get("content-length");
    const expectedSize = lengthHeader !== null && /^\d+$/.test(lengthHeader) ? Number(lengthHeader) : (file.byteSize ?? f.expectedSize);
    const hasher = new Crc32cStream();
    const body = Readable.fromWeb(res.body).pipe(hasher);
    let info;
    try {
        info = await ctx.store.put(f.destKey, body, { ifNotExists: true, contentType: f.mimeType ?? file.mimeType ?? res.headers.get("content-type") ?? "application/octet-stream" });
    }
    catch (error) {
        body.destroy();
        if (!(error instanceof FileExistsError))
            throw error;
        const existing = await ctx.store.stat(f.destKey);
        if (!existing)
            throw error;
        const src = await sourceChecksum(ctx, getUrl, refreshAfter);
        if (existing.crc32c === src.crc && existing.size === src.size)
            return { status: "done", size: existing.size, crc: existing.crc32c, error: null };
        return { status: "conflict", size: existing.size, crc: existing.crc32c, error: `${f.destKey} already holds different bytes (crc32c ${existing.crc32c}, source ${src.crc}); not overwritten` };
    }
    const problems = [];
    if (info.crc32c !== hasher.base64)
        problems.push(`stored crc32c ${info.crc32c} != streamed ${hasher.base64}`);
    if (sourceCrc && sourceCrc !== hasher.base64)
        problems.push(`source crc32c ${sourceCrc} != streamed ${hasher.base64}`);
    if (info.size !== hasher.bytes)
        problems.push(`stored ${info.size} bytes != streamed ${hasher.bytes}`);
    if (expectedSize !== null && expectedSize !== undefined && expectedSize !== hasher.bytes)
        problems.push(`expected ${expectedSize} bytes, streamed ${hasher.bytes}`);
    if (problems.length) {
        await ctx.store.delete(f.destKey).catch(() => { });
        return { status: "crc_mismatch", size: hasher.bytes, crc: hasher.base64, error: problems.join("; ") };
    }
    return { status: "done", size: info.size, crc: info.crc32c, error: null };
}
