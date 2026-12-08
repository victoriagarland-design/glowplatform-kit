import { randomUUID } from "node:crypto";
import { deleteShopJobs } from "../jobs/shop-jobs.js";
import { readInstallState } from "./state.js";
const IDENT = /^[a-z_][a-z0-9_]*$/;
function q(name) {
    if (!IDENT.test(name))
        throw new Error(`gdpr: unsafe SQL identifier ${JSON.stringify(name)}`);
    return `"${name}"`;
}
export const PURGE_DEFAULTS = Object.freeze({ batchSize: 5000, passMs: 240_000, leaseMs: 300_000 });
class Stop extends Error {
    outcome;
    constructor(outcome, message) {
        super(message);
        this.outcome = outcome;
    }
}
export function shopPredicate(pm, shopParam, domainParam) {
    if (!pm.shop)
        throw new Error(`gdpr: ${pm.model} has no Shop field`);
    let pred;
    if ("via" in pm.shop) {
        let inner = `${q(pm.shop.column)} = ${shopParam}`;
        for (let i = pm.shop.via.length - 1; i >= 0; i--) {
            const step = pm.shop.via[i];
            inner = `${q(step.column)} in (select ${q(step.idColumn)} from ${q(step.table)} where ${inner})`;
        }
        pred = inner;
    }
    else {
        pred = `${q(pm.shop.column)} = ${shopParam}`;
    }
    if (pm.shopDomain && domainParam)
        pred = `(${pred} or lower(${q(pm.shopDomain)}) = ${domainParam}::text)`;
    else if (domainParam)
        pred = `(${pred} and ${domainParam}::text is not null)`;
    return pred;
}
export const COMPLIANCE_TOPICS = Object.freeze(["customers/data_request", "customers/redact", "shop/redact"]);
export const SHOP_REQUEST_LOCK = `select pg_advisory_xact_lock(hashtext('glow-kit:gdpr-shop:' || lower($1::text)))`;
export const CUSTOMER_ID_TOPICS = Object.freeze(["customers_marketing_consent/update", "customer.tags_added", "customer.tags_removed"]);
export const REDUCED_PAYLOAD = (col) => `jsonb_strip_nulls(jsonb_build_object('shop_id', ${col}->'shop_id', 'shop_domain', ${col}->'shop_domain', 'data_request', ${col}->'data_request'))`;
export const KIT_SHOP_TABLES = Object.freeze([
    {
        table: "kit.webhook_inbox",
        sql: `delete from kit.webhook_inbox where id = any(array(
            select id from kit.webhook_inbox where lower(shop_domain) = $1 and topic <> all('{${COMPLIANCE_TOPICS.join(",")}}'::text[]) limit $2))`,
    },
    {
        table: "kit.webhook_events",
        sql: `delete from kit.webhook_events where (topic, event_id, resource) in (
            select topic, event_id, resource from kit.webhook_events where lower(shop_domain) = $1 limit $2)`,
    },
    {
        table: "kit.sync_seen",
        sql: `delete from kit.sync_seen where ctid = any(array(
            select ctid from kit.sync_seen where run_id in (select id from kit.sync_runs where lower(shop_domain) = $1) limit $2))`,
    },
    { table: "kit.sync_runs", sql: `delete from kit.sync_runs where id = any(array(select id from kit.sync_runs where lower(shop_domain) = $1 limit $2))` },
    { table: "kit.sync_models", sql: `delete from kit.sync_models where ctid = any(array(select ctid from kit.sync_models where lower(shop_domain) = $1 limit $2))` },
]);
async function kitTablesPresent(db) {
    const { rows } = await db.query(`select t from unnest($1::text[]) t where to_regclass(t) is not null`, [KIT_SHOP_TABLES.map((k) => k.table)]);
    const present = new Set(rows.map((r) => r.t));
    return KIT_SHOP_TABLES.filter((k) => present.has(k.table));
}
const kitName = (table) => table.replace(/^kit\./, "");
export function purgeSteps(plan, shopId) {
    const steps = [];
    for (const pm of plan.models) {
        if (pm.retain || !pm.shop)
            continue;
        for (const child of pm.cascade)
            steps.push({ key: `cascade:${pm.model}:${child.model}.${child.column}`, kind: "cascade", pm, child });
        steps.push({ key: `rows:${pm.model}`, kind: "rows", pm });
    }
    const sid = String(shopId);
    if (!/^[A-Za-z0-9_-]+$/.test(sid))
        throw new Error(`gdpr: unexpected Shop id ${JSON.stringify(sid)}`);
    for (const model of plan.fileModels) {
        steps.push({ key: `files:${model}/${sid}/`, kind: "files", prefix: `${model}/${sid}/` });
        steps.push({ key: `files:public/${model}/${sid}/`, kind: "files", prefix: `public/${model}/${sid}/` });
    }
    steps.push({ key: `files:_uploads/${sid}/`, kind: "files", prefix: `_uploads/${sid}/` });
    if (plan.root)
        steps.push({ key: "root", kind: "root" });
    return steps;
}
export async function runPurgePass(deps, requestId) {
    const { db, plan, settings } = deps;
    const token = randomUUID();
    const claimed = await db.query(`update kit.gdpr_requests
        set lease_until = now() + make_interval(secs => $2::double precision / 1000), lease_token = $3, passes = passes + 1,
            started_at = coalesce(started_at, now()), updated_at = now()
      where id = $1 and status = 'running' and (lease_until is null or lease_until < now())
      returning *`, [requestId, settings.leaseMs, token]);
    const req = claimed.rows[0];
    if (!req) {
        const { rows } = await db.query(`select status, lease_until from kit.gdpr_requests where id = $1`, [requestId]);
        if (rows[0]?.status === "running")
            return { outcome: "busy", leaseUntil: rows[0].lease_until ?? new Date() };
        return { outcome: "finished-already" };
    }
    const logger = deps.logger.child({ gdpr: { requestId, topic: "shop/redact", shop: req.shop_domain, pass: req.passes } });
    const shopId = String(req.shop_id);
    const progress = { done: [], deleted: {}, files: {}, kit: {}, passMs: [], ...(req.progress ?? {}) };
    progress.kit ??= {};
    const done = new Set(progress.done);
    const started = Date.now();
    let batches = 0;
    let rows = 0;
    const root = plan.root;
    const lockShop = async (tx) => {
        const { rows: shop } = await tx.query(`select ${q(root.stateColumn)} as state from ${q(root.table)} where ${q(root.idColumn)} = $1 for share`, [shopId]);
        const state = readInstallState(shop[0]?.state);
        if (state !== "uninstalled") {
            throw new Stop("halted", shop[0] ? `the Shop reads as ${state} (state ${JSON.stringify(shop[0].state)}), not uninstalled` : "the Shop row is gone");
        }
    };
    const save = async (tx, add, finish) => {
        progress.done = [...done];
        const res = await tx.query(`update kit.gdpr_requests
          set progress = $3::jsonb, batches = batches + $4, rows_deleted = rows_deleted + $5, files_deleted = files_deleted + $6,
              lease_until = case when $7 then null else now() + make_interval(secs => $8::double precision / 1000) end,
              lease_token = case when $7 then null else lease_token end,
              status = case when $7 then 'done' else status end,
              finished_at = case when $7 then now() else finished_at end,
              updated_at = now()
        where id = $1 and lease_token = $2 and status = 'running'`, [requestId, token, JSON.stringify(progress), add.batches ?? 0, add.rows ?? 0, add.files ?? 0, finish === "done", settings.leaseMs]);
        if (res.rowCount !== 1)
            throw new Stop("lost", "another pass took over this request (the lease lapsed)");
    };
    const release = async (status, reason) => {
        progress.passMs = [...(progress.passMs ?? []), Date.now() - started];
        progress.done = [...done];
        await db.query(`update kit.gdpr_requests set lease_until = null, lease_token = null, progress = $3::jsonb,
              status = coalesce($4, status), reason = coalesce($5, reason), finished_at = case when $4 is null then finished_at else now() end, updated_at = now()
        where id = $1 and lease_token = $2`, [requestId, token, JSON.stringify(progress), status, reason ?? null]);
    };
    try {
        await db.transaction(lockShop);
        for (const step of purgeSteps(plan, shopId)) {
            if (done.has(step.key))
                continue;
            if (step.kind === "files") {
                const store = deps.files();
                let cursor = null;
                let n = 0;
                let pageNo = 0;
                for (;;) {
                    if (Date.now() - started >= settings.passMs)
                        return await handOver();
                    const t = { asked: performance.now(), began: 0, locked: 0, listed: 0, checked: 0, deleted: 0, saved: 0 };
                    const counts = { listed: 0, kept: 0, deleted: 0 };
                    await db.transaction(async (tx) => {
                        t.began = performance.now();
                        await lockShop(tx);
                        t.locked = performance.now();
                        const page = await store.list(step.prefix, { limit: Math.min(1000, settings.batchSize), ...(cursor ? { cursor } : {}) });
                        t.listed = performance.now();
                        const live = await namedElsewhere(tx, plan, shopId, req.shop_domain, page.files.map((f) => f.key));
                        t.checked = performance.now();
                        if (live.size)
                            logger.warn({ prefix: step.prefix, kept: [...live.values()] }, "gdpr: shop/redact kept files under the Shop's prefix that a row of another Shop names (glow-kit gdpr stray-files lists them as moved)");
                        const keys = page.files.map((f) => f.key).filter((k) => !live.has(k));
                        for (let i = 0; i < keys.length; i += FILE_DELETE_CONCURRENCY)
                            await Promise.all(keys.slice(i, i + FILE_DELETE_CONCURRENCY).map((k) => store.delete(k)));
                        t.deleted = performance.now();
                        n += keys.length;
                        counts.listed = page.files.length;
                        counts.kept = live.size;
                        counts.deleted = keys.length;
                        if (keys.length)
                            progress.files[step.prefix] = (progress.files[step.prefix] ?? 0) + keys.length;
                        cursor = page.cursor;
                        if (!cursor)
                            done.add(step.key);
                        await save(tx, { files: keys.length });
                        t.saved = performance.now();
                    });
                    logger.info({ filePage: filePageTimings(++pageNo, counts, t, performance.now()) }, "gdpr: shop/redact file page");
                    if (!cursor)
                        break;
                }
                if (n)
                    logger.info({ prefix: step.prefix, files: n }, "gdpr: shop/redact deleted the Shop's files under a prefix");
                continue;
            }
            if (step.kind === "root") {
                const domain = req.shop_domain.toLowerCase();
                const kitTables = await kitTablesPresent(db);
                for (const t of kitTables) {
                    for (;;) {
                        if (Date.now() - started >= settings.passMs)
                            return await handOver();
                        const n = await db.transaction(async (tx) => {
                            await lockShop(tx);
                            const deleted = (await tx.query(t.sql, [domain, settings.batchSize])).rowCount ?? 0;
                            if (deleted)
                                progress.kit[kitName(t.table)] = (progress.kit[kitName(t.table)] ?? 0) + deleted;
                            await save(tx, { batches: deleted ? 1 : 0 });
                            return deleted;
                        });
                        if (n)
                            batches++;
                        if (n < settings.batchSize)
                            break;
                    }
                }
                const full = await db.transaction(async (tx) => {
                    await lockShop(tx);
                    await tx.query(SHOP_REQUEST_LOCK, [domain]);
                    if (root.tombstone.length) {
                        await tx.query(`update ${q(root.table)} set ${root.tombstone.map((c) => `${q(c)} = null`).join(", ")} where ${q(root.idColumn)} = $1`, [shopId]);
                    }
                    if (kitTables.some((t) => t.table === "kit.sync_runs"))
                        await tx.query(`lock table kit.sync_runs in row exclusive mode`);
                    for (const t of kitTables) {
                        const deleted = (await tx.query(t.sql, [domain, null])).rowCount ?? 0;
                        if (deleted)
                            progress.kit[kitName(t.table)] = (progress.kit[kitName(t.table)] ?? 0) + deleted;
                    }
                    const jobs = await deleteShopJobs(tx, shopId, deps.jobsSchema);
                    if (jobs)
                        progress.kit.jobs = (progress.kit.jobs ?? 0) + jobs;
                    if (kitTables.some((t) => t.table === "kit.webhook_inbox")) {
                        await tx.query(`update kit.webhook_inbox set payload = ${REDUCED_PAYLOAD("payload")}, last_error = null, updated_at = now()
                where lower(shop_domain) = $1 and topic in ('customers/data_request', 'customers/redact')`, [domain]);
                    }
                    await tx.query(`update kit.gdpr_requests
                set payload = ${REDUCED_PAYLOAD("payload")},
                    updated_at = now()
              where (shop_domain = $1 or shop_id = $2) and id <> $3 and topic <> 'shop/redact'`, [req.shop_domain, shopId, requestId]);
                    const full = await unclearedHoldingData(tx, root, shopId);
                    progress.passMs = [...(progress.passMs ?? []), Date.now() - started];
                    if (full.length) {
                        const reason = `the Shop row's NOT NULL ${full.length > 1 ? "columns" : "column"} ${full.join(", ")} still ${full.length > 1 ? "hold" : "holds"} data the Kit cannot null; clear ${full.length > 1 ? "them" : "it"} by hand, or keep ${full.length > 1 ? "them" : "it"} with a reason in gdpr.shopKeep`;
                        progress.done = [...done];
                        const res = await tx.query(`update kit.gdpr_requests set status = 'halted', reason = $3, progress = $4::jsonb, lease_until = null, lease_token = null, finished_at = now(), updated_at = now()
                where id = $1 and lease_token = $2 and status = 'running'`, [requestId, token, reason, JSON.stringify(progress)]);
                        if (res.rowCount !== 1)
                            throw new Stop("lost", "another pass took over this request (the lease lapsed)");
                        return full;
                    }
                    done.add(step.key);
                    await save(tx, {}, "done");
                    return full;
                });
                if (full.length) {
                    logger.error({ columns: full }, "gdpr: shop/redact halted at the tombstone: the Shop row keeps data in NOT NULL columns the Kit cannot clear");
                    return { outcome: "halted", pass: req.passes, batches, rows };
                }
                logger.info({ batches: req.batches + batches, rows: Number(req.rows_deleted) + rows, kit: progress.kit, passes: req.passes, ms: progress.passMs }, "gdpr: shop/redact finished");
                const cdnPaths = Object.entries(progress.files ?? {}).filter(([p, n]) => p.startsWith("public/") && n > 0).map(([p]) => `/_files/${p}*`);
                if (cdnPaths.length)
                    logger.warn({ cdnPaths }, "gdpr: shop/redact deleted public files; the CDN can serve cached copies until these paths are invalidated");
                return { outcome: "done", pass: req.passes, batches, rows };
            }
            for (;;) {
                if (Date.now() - started >= settings.passMs)
                    return await handOver();
                const n = await db.transaction(async (tx) => {
                    await lockShop(tx);
                    const { deleted, strays } = step.kind === "rows" ? await deleteShopBatch(tx, step.pm, shopId, req.shop_domain, settings.batchSize) : await deleteCascadeBatch(tx, step.pm, step.child, shopId, req.shop_domain, settings.batchSize);
                    const model = step.kind === "rows" ? step.pm.model : step.child.model;
                    if (deleted)
                        progress.deleted[model] = (progress.deleted[model] ?? 0) + deleted;
                    const files = await deleteStrayFiles(deps.files(), strays, progress.files);
                    if (files)
                        logger.info({ model, files }, "gdpr: shop/redact deleted files of the Shop's rows stored outside its prefixes");
                    if (deleted < settings.batchSize)
                        done.add(step.key);
                    await save(tx, { batches: 1, rows: deleted, files });
                    return deleted;
                });
                batches++;
                rows += n;
                if (n < settings.batchSize)
                    break;
            }
        }
        await db.query(`update kit.gdpr_requests set status = 'done', finished_at = coalesce(finished_at, now()), lease_until = null, lease_token = null, updated_at = now() where id = $1 and lease_token = $2`, [requestId, token]);
        return { outcome: "done", pass: req.passes, batches, rows };
    }
    catch (error) {
        if (error instanceof Stop) {
            if (error.outcome === "halted") {
                await release("halted", error.message);
                logger.warn({ reason: error.message, batches, rows }, "gdpr: shop/redact halted: the Shop is no longer uninstalled; nothing more is deleted");
                return { outcome: "halted", pass: req.passes, batches, rows };
            }
            logger.warn({ reason: error.message }, "gdpr: shop/redact pass stopped");
            return { outcome: "busy", leaseUntil: new Date(Date.now() + settings.leaseMs) };
        }
        await release(null).catch(() => { });
        throw error;
    }
    async function handOver() {
        await release(null);
        logger.info({ batches, rows, ms: Date.now() - started }, "gdpr: shop/redact pass used its time; the next pass continues");
        return { outcome: "continue", pass: req.passes, batches, rows };
    }
}
const FILE_DELETE_CONCURRENCY = 16;
export function filePageTimings(page, counts, t, committed) {
    const ms = (a, b) => Math.max(0, Math.round(b - a));
    return {
        page,
        ...counts,
        connectMs: ms(t.asked, t.began),
        lockWaitMs: ms(t.began, t.locked),
        listMs: ms(t.locked, t.listed),
        checkMs: ms(t.listed, t.checked),
        deleteMs: ms(t.checked, t.deleted),
        saveMs: ms(t.deleted, t.saved),
        commitMs: ms(t.saved, committed),
        lockHeldMs: ms(t.locked, committed),
        connectionHeldMs: ms(t.began, committed),
    };
}
async function unclearedHoldingData(tx, root, shopId) {
    if (!root.uncleared.length)
        return [];
    const holds = (c) => {
        const col = q(c.column);
        if (c.pg === "text")
            return `coalesce(${col}, '') <> ''`;
        if (c.pg === "jsonb")
            return `(${col} is not null and ${col} not in ('{}'::jsonb, '[]'::jsonb, 'null'::jsonb))`;
        if (c.pg === "textArray")
            return `coalesce(cardinality(${col}), 0) > 0`;
        return `${col} is not null`;
    };
    const { rows } = await tx.query(`select ${root.uncleared.map((c, i) => `${holds(c)} as h${i}`).join(", ")} from ${q(root.table)} where ${q(root.idColumn)} = $1`, [shopId]);
    const row = rows[0];
    return row ? root.uncleared.filter((_, i) => row[`h${i}`]).map((c) => c.field) : [];
}
const fileSelect = (idColumn, fileColumns) => `${q(idColumn)}::text as id${fileColumns.map((c, i) => `, ${q(c)} as f${i}`).join("")}`;
async function deleteShopBatch(tx, pm, shopId, domain, limit) {
    const t = q(pm.table);
    const id = q(pm.idColumn);
    const returning = pm.fileColumns.length ? ` returning ${fileSelect(pm.idColumn, pm.fileColumns)}` : "";
    const res = await tx.query(`delete from ${t} where ${id} in (select ${id} from ${t} where ${shopPredicate(pm, "$1", "$2")} limit $3)${returning}`, [shopId, domain.toLowerCase(), limit]);
    return { deleted: res.rowCount ?? 0, strays: strayKeys(pm.model, shopId, res.rows, pm.fileColumns.length) };
}
async function deleteCascadeBatch(tx, pm, child, shopId, domain, limit) {
    const c = q(child.table);
    const cid = q(child.idColumn);
    const parents = `select ${q(pm.idColumn)} from ${q(pm.table)} where ${shopPredicate(pm, "$1", "$2")}`;
    const returning = child.fileColumns.length ? ` returning ${fileSelect(child.idColumn, child.fileColumns)}` : "";
    const res = await tx.query(`delete from ${c} where ${cid} in (select ${cid} from ${c} where ${q(child.column)} in (${parents}) limit $3)${returning}`, [shopId, domain.toLowerCase(), limit]);
    return { deleted: res.rowCount ?? 0, strays: strayKeys(child.model, shopId, res.rows, child.fileColumns.length) };
}
export function ownFileKeyShop(key, model, id) {
    const parts = (key.startsWith("public/") ? key.slice("public/".length) : key).split("/");
    return parts.length === 4 && parts[0] === model && parts[2] === String(id) ? parts[1] : null;
}
function shopValue(pm) {
    if (!pm.shop)
        throw new Error(`gdpr: ${pm.model} has no Shop field`);
    if (!("via" in pm.shop))
        return `t.${q(pm.shop.column)}`;
    let ref = `t.${q(pm.shop.via[0].column)}`;
    for (let i = 0; i < pm.shop.via.length; i++) {
        const step = pm.shop.via[i];
        const next = i < pm.shop.via.length - 1 ? pm.shop.via[i + 1].column : pm.shop.column;
        ref = `(select ${q(next)} from ${q(step.table)} where ${q(step.idColumn)} = ${ref})`;
    }
    return ref;
}
export async function namedElsewhere(db, plan, shopId, domain, keys) {
    const out = new Map();
    const byModel = new Map();
    for (const key of keys) {
        const parts = (key.startsWith("public/") ? key.slice("public/".length) : key).split("/");
        if (parts.length !== 4 || parts[1] !== String(shopId) || !/^\d+$/.test(parts[2]))
            continue;
        const ids = byModel.get(parts[0]) ?? new Map();
        ids.set(parts[2], [...(ids.get(parts[2]) ?? []), key]);
        byModel.set(parts[0], ids);
    }
    for (const [model, ids] of byModel) {
        const pm = plan.models.find((m) => m.model === model);
        if (!pm?.shop || !pm.fileColumns.length)
            continue;
        const shop = shopValue(pm);
        const params = [String(shopId), [...ids.keys()]];
        let where = `t.${q(pm.idColumn)}::text = any($2::text[]) and ${shop} is not null and ${shop}::text <> $1::text`;
        if (pm.shopDomain) {
            params.push(domain.toLowerCase());
            where += ` and lower(coalesce(t.${q(pm.shopDomain)}, '')) <> $3::text`;
        }
        const { rows } = await db.query(`select t.${q(pm.idColumn)}::text as id${pm.fileColumns.map((c, i) => `, t.${q(c)} as f${i}`).join("")} from ${q(pm.table)} t where ${where}`, params);
        for (const row of rows) {
            const named = new Set(pm.fileColumns.map((_, i) => fileKeyOf(row[`f${i}`])));
            for (const key of ids.get(String(row.id)) ?? [])
                if (named.has(key))
                    out.set(key, `${model}/${row.id}`);
        }
    }
    return out;
}
export function fileKeyOf(value) {
    if (value === null || value === undefined)
        return null;
    try {
        const file = (typeof value === "string" ? JSON.parse(value) : value);
        return typeof file?.key === "string" ? file.key : null;
    }
    catch {
        return null;
    }
}
function strayKeys(model, shopId, rows, fileColumns) {
    const out = [];
    for (const row of rows) {
        for (let i = 0; i < fileColumns; i++) {
            const key = fileKeyOf(row[`f${i}`]);
            const at = key === null ? null : ownFileKeyShop(key, model, String(row.id));
            if (key !== null && at !== null && at !== String(shopId))
                out.push(key);
        }
    }
    return out;
}
async function deleteStrayFiles(store, keys, counts) {
    for (let i = 0; i < keys.length; i += FILE_DELETE_CONCURRENCY)
        await Promise.all(keys.slice(i, i + FILE_DELETE_CONCURRENCY).map((k) => store.delete(k)));
    if (counts) {
        for (const key of keys) {
            const prefix = key.slice(0, key.lastIndexOf("/") + 1);
            counts[prefix] = (counts[prefix] ?? 0) + 1;
        }
    }
    return keys.length;
}
export function customerOf(payload, ordersKey) {
    const c = payload?.customer ?? {};
    const str = (v) => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" && Number.isFinite(v) ? String(v) : null);
    const orders = Array.isArray(payload?.[ordersKey]) ? payload[ordersKey].map(str).filter((v) => v !== null && /^\d+$/.test(v)) : [];
    const id = str(c.id);
    return { id: id && /^\d+$/.test(id) ? id : null, email: str(c.email), phone: str(c.phone), orders };
}
export function customerPredicate(pm, who, params) {
    const parts = [];
    const add = (v) => {
        params.push(v);
        return `$${params.length}`;
    };
    if (pm.customer.id && who.id)
        parts.push(`${q(pm.customer.id)}::text = ${add(who.id)}`);
    if (pm.customer.orderId && who.orders.length)
        parts.push(`${q(pm.customer.orderId)}::text = any(${add(who.orders)}::text[])`);
    if (pm.customer.email && who.email)
        parts.push(`lower(${q(pm.customer.email)}) = lower(${add(who.email)})`);
    if (pm.customer.phone && who.phone)
        parts.push(`${q(pm.customer.phone)} = ${add(who.phone)}`);
    return parts.length ? `(${parts.join(" or ")})` : null;
}
export async function redactCustomer(deps, shopId, domain, who) {
    const out = { deleted: {}, anonymised: {}, files: 0, batches: 0 };
    const limit = deps.settings.batchSize;
    for (const pm of deps.plan.models) {
        if (!pm.shop)
            continue;
        const params = [shopId, domain.toLowerCase()];
        const match = customerPredicate(pm, who, params);
        if (!match)
            continue;
        const where = `${shopPredicate(pm, "$1", "$2")} and ${match}`;
        const t = q(pm.table);
        const id = q(pm.idColumn);
        let cursor = null;
        for (;;) {
            const n = await deps.db.transaction(async (tx) => {
                const p = [...params];
                const fileCols = pm.action === "delete" && pm.files ? pm.fileColumns : [];
                let sql = `select ${fileSelect(pm.idColumn, fileCols)} from ${t} where ${where}`;
                if (pm.action !== "delete" && cursor !== null) {
                    p.push(cursor);
                    sql += ` and ${id} > $${p.length}`;
                }
                p.push(limit);
                sql += ` order by ${id} limit $${p.length}`;
                const found = (await tx.query(sql, p)).rows;
                const ids = found.map((r) => r.id);
                if (!ids.length)
                    return 0;
                if (pm.action === "delete") {
                    const fileKeys = [];
                    const strays = [];
                    for (const c of pm.cascade) {
                        if (!c.fileModel)
                            continue;
                        const kids = await tx.query(`select ${fileSelect(c.idColumn, c.fileColumns)} from ${q(c.table)} where ${q(c.column)}::text = any($1::text[])`, [ids]);
                        for (const r of kids.rows)
                            fileKeys.push([c.model, r.id]);
                        strays.push(...strayKeys(c.model, shopId, kids.rows, c.fileColumns.length));
                    }
                    if (pm.files) {
                        for (const r of ids)
                            fileKeys.push([pm.model, r]);
                        strays.push(...strayKeys(pm.model, shopId, found, fileCols.length));
                    }
                    for (const [model, rid] of fileKeys) {
                        for (const prefix of [`${model}/${shopId}/${rid}/`, `public/${model}/${shopId}/${rid}/`])
                            out.files += await deps.files().deletePrefix(prefix);
                    }
                    out.files += await deleteStrayFiles(deps.files(), strays);
                    for (const c of pm.cascade) {
                        const del = await tx.query(`delete from ${q(c.table)} where ${q(c.column)}::text = any($1::text[])`, [ids]);
                        if (del.rowCount)
                            out.deleted[c.model] = (out.deleted[c.model] ?? 0) + del.rowCount;
                    }
                    const del = await tx.query(`delete from ${t} where ${id}::text = any($1::text[]) and ${shopPredicate(pm, "$2", "$3")}`, [ids, shopId, domain.toLowerCase()]);
                    out.deleted[pm.model] = (out.deleted[pm.model] ?? 0) + (del.rowCount ?? 0);
                }
                else {
                    const sets = pm.action.anonymise;
                    const values = sets.map(([, v]) => v);
                    const assign = sets.map(([c], i) => `${q(c)} = $${i + 4}`).join(", ");
                    const upd = await tx.query(`update ${t} set ${assign} where ${id}::text = any($1::text[]) and ${shopPredicate(pm, "$2", "$3")}`, [ids, shopId, domain.toLowerCase(), ...values]);
                    out.anonymised[pm.model] = (out.anonymised[pm.model] ?? 0) + (upd.rowCount ?? 0);
                    cursor = ids[ids.length - 1];
                }
                return ids.length;
            });
            out.batches++;
            if (n < limit)
                break;
        }
    }
    return out;
}
const PHONE_EXTENSION = /\s*(?:,|;)?\s*(?:ext(?:ension)?\.?|x|#)\s*\d{1,6}\s*$/i;
export function phoneDigits(phone) {
    const digits = (phone ?? "").replace(PHONE_EXTENSION, "").replace(/[^0-9]/g, "");
    return digits.length >= 7 && digits.length <= 15 ? digits : null;
}
const PHONE_GAP = String.raw `(?:[-. ()/\t\f\v\u00a0\u1680\u180e\u2000-\u200b\u202f\u205f\u3000\ufeff]|\\[tf]|\\u000b)`;
const PHONE_SEPARATOR = `${PHONE_GAP}{0,3}`;
const PHONE_BOUNDARY = `${PHONE_GAP}*`;
const NOT_AN_ID = String.raw `(?<!gid://shopify/[A-Za-z]+/)(?<!"(?:[A-Za-z0-9_]*_)?id": "?)`;
export function phonePattern(phone) {
    const digits = phoneDigits(phone);
    if (!digits)
        return null;
    const forms = new Set([digits]);
    if (digits.length === 11 && digits.startsWith("1"))
        forms.add(digits.slice(1));
    if (digits.length === 10)
        forms.add(`1${digits}`);
    const written = [...forms].sort((a, b) => b.length - a.length).map((d) => d.split("").join(PHONE_SEPARATOR));
    return `${NOT_AN_ID}(?<![0-9]${PHONE_BOUNDARY})(?:${written.join("|")})(?!${PHONE_BOUNDARY}[0-9])`;
}
function emailPattern(email) {
    const esc = email.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return `(?:(?<![a-z0-9._%+-])|(?<=\\\\[ntr]))${esc}(?![a-z0-9_-]|\\.[a-z0-9])`;
}
export async function purgeCustomerDeliveries(db, domain, who, keepInboxId) {
    const phone = phonePattern(who.phone);
    if (!who.id && !who.email && !phone && !who.orders.length)
        return 0;
    const present = await db.query(`select to_regclass('kit.webhook_inbox') is not null as ok`);
    if (!present.rows[0]?.ok)
        return 0;
    const ids = (xs) => `[${[...xs, ...xs.map((x) => JSON.stringify(x))].join(",")}]`;
    const vars = `{"c":${ids(who.id ? [who.id] : [])},"o":${ids(who.orders)}}`;
    const gids = [...(who.id ? [`"gid://shopify/Customer/${who.id}"`] : []), ...who.orders.map((o) => `"gid://shopify/Order/${o}"`)];
    const res = await db.query(`delete from kit.webhook_inbox
      where lower(shop_domain) = lower($1) and status in ('dead', 'received') and id::text is distinct from $2::text
        and topic <> all($3::text[])
        and (
          jsonb_path_exists(payload, 'lax $.** ? (@.customer_id == $c[*] || @.customer.id == $c[*] || @.order_id == $o[*])', $4::jsonb)
          or ((topic like 'customers/%' or topic = any($9::text[])) and payload->>'id' = any($5::text[]))
          or (topic like 'orders/%' and payload->>'id' = any($6::text[]))
          or exists (select 1 from unnest($7::text[]) g where strpos(payload::text, g) > 0)
          or ($8::text is not null and lower(payload::text) ~ $8::text)
          or ($10::text is not null and payload::text ~ $10::text)
        )`, [
        domain,
        keepInboxId,
        [...COMPLIANCE_TOPICS],
        vars,
        who.id ? [who.id] : [],
        who.orders,
        gids,
        who.email ? emailPattern(who.email) : null,
        [...CUSTOMER_ID_TOPICS],
        phone,
    ]);
    return res.rowCount ?? 0;
}
export async function countCustomerRows(deps, shopId, domain, who) {
    const counts = {};
    for (const pm of deps.plan.models) {
        if (!pm.shop)
            continue;
        const params = [shopId, domain.toLowerCase()];
        const match = customerPredicate(pm, who, params);
        if (!match)
            continue;
        const { rows } = await deps.db.query(`select count(*)::text as n from ${q(pm.table)} where ${shopPredicate(pm, "$1", "$2")} and ${match}`, params);
        counts[pm.model] = Number(rows[0]?.n ?? 0);
    }
    return counts;
}
export async function collectCustomerRows(deps, shopId, domain, who, limit = 10_000) {
    const out = {};
    for (const pm of deps.plan.models) {
        if (!pm.shop)
            continue;
        const params = [shopId, domain.toLowerCase()];
        const match = customerPredicate(pm, who, params);
        if (!match)
            continue;
        params.push(limit);
        const { rows } = await deps.db.query(`select * from ${q(pm.table)} where ${shopPredicate(pm, "$1", "$2")} and ${match} order by ${q(pm.idColumn)} limit $${params.length}`, params);
        if (rows.length)
            out[pm.model] = rows;
    }
    return out;
}
