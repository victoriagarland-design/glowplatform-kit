import { CopyStopped, copyPage, kitShopIdFor, planFiles, rawFile, shopIdFor, URL_REFRESH_MARGIN_MS } from "./files.js";
import { CREDITS_BASIS, estimateCredits } from "./gadget.js";
import { redactedRows, redactedShopIds, redactionOf, shopRedactedForFile, shopRootOf, unappliedGadgetRedactions } from "./redaction.js";
import { castOf, columnValue, ExportPlanError, filesDigest, planModel, quoteIdent as q, rowDigest } from "./rows.js";
import { ensureExportSchema } from "./schema.js";
import { refuseDuplicateShopDomains } from "./shop-domains.js";
export const DEFAULT_PAGE_SIZE = 250;
const MAX_PARAMS = 60000;
export class ExportBusyError extends Error {
    constructor(message) {
        super(message);
        this.name = "ExportBusyError";
    }
}
const LOCK_NAMESPACE = "glow-kit export";
export class ExportOrphanError extends Error {
    orphans;
    constructor(message, orphans) {
        super(message);
        this.orphans = orphans;
        this.name = "ExportOrphanError";
    }
}
export class ExportLimitError extends Error {
    constructor(message) {
        super(message);
        this.name = "ExportLimitError";
    }
}
async function tableInfo(db, table) {
    const cols = await db.query(`select a.attname as name, format_type(a.atttypid, a.atttypmod) as type
       from pg_attribute a where a.attrelid = to_regclass($1) and a.attnum > 0 and not a.attisdropped`, [q(table)]);
    if (!cols.rows.length)
        throw new ExportPlanError(`table ${table} does not exist: apply the App's port-schema migrations first`);
    const serialOf = (rel) => `(case when exists (select 1 from pg_attribute x where x.attrelid = ${rel} and x.attname = 'id' and x.attnum > 0 and not x.attisdropped)
           then pg_get_serial_sequence(${rel}::regclass::text, 'id') end) is not null`;
    const fks = await db.query(`select a.attname as column, pc.relname as parent_table, pa.attname as parent_column, format_type(pa.atttypid, pa.atttypmod) as parent_type,
            ${serialOf("c.confrelid")} as parent_serial
       from pg_constraint c
       join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
       join pg_class pc on pc.oid = c.confrelid
       join pg_attribute pa on pa.attrelid = c.confrelid and pa.attnum = c.confkey[1]
      where c.contype = 'f' and c.conrelid = to_regclass($1) and cardinality(c.conkey) = 1`, [q(table)]);
    const own = await db.query(`select ${serialOf("to_regclass($1)")} as serial`, [q(table)]);
    return {
        types: new Map(cols.rows.map((r) => [r.name, r.type])),
        fks: new Map(fks.rows.map((r) => [r.column, { table: r.parent_table, column: r.parent_column, type: r.parent_type, serial: r.parent_serial }])),
        serial: own.rows[0]?.serial === true,
    };
}
const emptyTally = () => ({ planned: 0, copied: 0, skipped: 0, failed: 0, kitKept: 0, urlRefreshes: 0, bytes: 0, redacted: 0, rowGone: 0, unscoped: 0, open: 0 });
const FINISHED_FILE_STATUSES = ["done", "redacted", "row_gone", "unscoped"];
const TRANSIENT_CODES = new Set(["40P01", "40001"]);
export function isTransient(error) {
    return TRANSIENT_CODES.has(String(error?.code ?? ""));
}
export async function retryTransient(fn, opts = {}) {
    const attempts = Math.max(1, opts.attempts ?? 4);
    const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    for (let attempt = 1;; attempt++) {
        try {
            return await fn();
        }
        catch (error) {
            if (!isTransient(error) || attempt >= attempts)
                throw error;
            opts.onRetry?.(error, attempt);
            await sleep(50 * 2 ** (attempt - 1) + Math.floor(Math.random() * 25));
        }
    }
}
async function withRunLock(db, app, fn) {
    return db.transaction(async (lock) => {
        await lock.query(`set local idle_in_transaction_session_timeout = 0`);
        const got = await lock.query(`select pg_try_advisory_lock(hashtext($1), hashtext($2)) as ok`, [LOCK_NAMESPACE, app]);
        if (!got.rows[0]?.ok) {
            const holder = await lock
                .query(`select pid from pg_locks where locktype = 'advisory' and database = (select oid from pg_database where datname = current_database()) and granted and objsubid = 2 and classid = hashtext($1)::oid and objid = hashtext($2)::oid limit 1`, [LOCK_NAMESPACE, app])
                .then((r) => r.rows[0]?.pid)
                .catch(() => undefined);
            throw new ExportBusyError(`another export of App ${JSON.stringify(app)} is already running on this database${holder ? ` (backend pid ${holder} holds the lock)` : ""}; refusing to start a second one. Wait for it to finish, or stop it, and run again.`);
        }
        try {
            return await fn(async () => {
                await lock.query(`select 1`);
            });
        }
        finally {
            try {
                await lock.query(`select pg_advisory_unlock(hashtext($1), hashtext($2))`, [LOCK_NAMESPACE, app]);
            }
            catch (error) {
                lock.abandon?.(error);
            }
        }
    });
}
async function openPass(db, app, models) {
    return db.transaction(async (tx) => {
        await tx.query(`select pg_advisory_xact_lock(hashtext('glow-kit export ' || $1))`, [app]);
        const cur = await tx.query(`select model, pass, done from kit.export_progress where app = $1`, [app]);
        const byModel = new Map(cur.rows.map((r) => [r.model, r]));
        const pass = Math.max(1, ...cur.rows.map((r) => r.pass));
        const allDone = models.every((m) => byModel.get(m)?.done === true);
        if (allDone && cur.rows.length) {
            const next = pass + 1;
            await tx.query(`update kit.export_progress set pass = $2, cursor = null, done = false, pages = 0, rows_seen = 0, inserted = 0, updated = 0, orphans = 0, requests = 0,
           started_at = now(), updated_at = now(), finished_at = null where app = $1 and model = any($3)`, [app, next, models]);
            return next;
        }
        for (const m of models) {
            await tx.query(`insert into kit.export_progress (app, model, pass) values ($1, $2, $3) on conflict (app, model) do nothing`, [app, m, pass]);
            await tx.query(`update kit.export_progress set pass = $3, cursor = null, done = false, pages = 0, rows_seen = 0, inserted = 0, updated = 0, orphans = 0, requests = 0,
           started_at = now(), updated_at = now(), finished_at = null where app = $1 and model = $2 and pass <> $3`, [app, m, pass]);
        }
        return pass;
    });
}
export async function runExport(opts) {
    const { app, manifest, db, source } = opts;
    const pageSize = opts.pageSize ?? DEFAULT_PAGE_SIZE;
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 250)
        throw new ExportPlanError("pageSize must be 1..250");
    const wanted = opts.models ? new Set(opts.models) : null;
    if (wanted)
        for (const m of wanted)
            if (!manifest.models[m])
                throw new ExportPlanError(`the manifest has no model ${JSON.stringify(m)}`);
    const models = manifest.importOrder.filter((m) => !wanted || wanted.has(m));
    const plans = models.map((m) => planModel(manifest, m));
    const store = opts.skipFiles ? null : (opts.store ?? null);
    const withFiles = plans.filter((p) => p.files.length);
    if (withFiles.length && !store && !opts.skipFiles) {
        throw new ExportPlanError(`${withFiles.map((p) => p.model).join(", ")} ha${withFiles.length > 1 ? "ve" : "s"} file fields: give a file store, or skip files explicitly`);
    }
    return withRunLock(db, app, async (alive) => {
        await db.query(`select 1`).catch((error) => {
            throw new ExportPlanError(`the export needs 2 database connections at once (one holds the run lock for the whole run) and could not open a second: ${error.message}. Set DB_POOL_MAX to 2 or more.`);
        });
        await opts.preflight?.();
        const startRequests = total(source.requests());
        const before = source.requests();
        const startDbReads = source.dbReads?.() ?? 0;
        source.setRequestGate?.(() => {
            const n = total(source.requests()) - startRequests;
            if (opts.maxRequests !== undefined && n >= opts.maxRequests)
                throw new ExportLimitError(`stopped: ${n} source requests reached the limit of ${opts.maxRequests}`);
        });
        try {
            await refuseDuplicateShopDomains(db, source, manifest, models);
        }
        finally {
            source.setRequestGate?.(undefined);
        }
        await ensureExportSchema(db);
        const pass = await openPass(db, app, models);
        const startedAt = (await db.query(`select now()::text as t`)).rows[0].t;
        const report = {
            app,
            source: source.label,
            pass,
            models: [],
            requests: {},
            gadget: { requests: 0, dbReads: 0, estimatedCredits: 0, basis: CREDITS_BASIS },
            conflicts: 0,
            kitDeleted: 0,
            redacted: 0,
            notSeen: 0,
            filesUnscoped: 0,
            unappliedRedactions: [],
            complete: false,
        };
        let rowsRead = 0;
        let gadgetDownloads = 0;
        const made = () => total(source.requests()) - startRequests + gadgetDownloads;
        const guard = () => {
            const n = made();
            if (opts.maxRequests !== undefined && n >= opts.maxRequests)
                throw new ExportLimitError(`stopped: ${n} source requests reached the limit of ${opts.maxRequests}`);
            if (opts.maxRows !== undefined && rowsRead >= opts.maxRows)
                throw new ExportLimitError(`stopped: ${rowsRead} rows read reached the limit of ${opts.maxRows}`);
        };
        const gadgetRequest = (kind) => {
            guard();
            if (kind === "download")
                gadgetDownloads++;
        };
        source.setRequestGate?.(() => {
            const n = made();
            if (opts.maxRequests !== undefined && n >= opts.maxRequests)
                throw new ExportLimitError(`stopped: ${n} source requests reached the limit of ${opts.maxRequests}`);
        });
        try {
            for (const plan of plans) {
                const r = await exportModel({ ...opts, store, pageSize, startedAt }, plan, pass, { guard, gadgetRequest, alive }, (n) => (rowsRead += n));
                report.models.push(r);
            }
        }
        finally {
            source.setRequestGate?.(undefined);
        }
        const after = source.requests();
        for (const k of Object.keys(after)) {
            const d = (after[k] ?? 0) - (before[k] ?? 0);
            if (d)
                report.requests[k] = d;
        }
        if (gadgetDownloads)
            report.requests._fileDownloads = gadgetDownloads;
        const dbReads = (source.dbReads?.() ?? 0) - startDbReads;
        report.gadget = { requests: made(), dbReads, estimatedCredits: estimateCredits(made(), dbReads), basis: CREDITS_BASIS };
        report.conflicts = report.models.reduce((n, m) => n + m.conflicts, 0);
        report.kitDeleted = report.models.reduce((n, m) => n + m.kitDeleted, 0);
        report.redacted = report.models.reduce((n, m) => n + m.redacted, 0);
        report.notSeen = report.models.reduce((n, m) => n + (m.notSeen ?? 0), 0);
        report.filesUnscoped = report.models.reduce((n, m) => n + m.files.unscoped, 0);
        report.unappliedRedactions = await unappliedGadgetRedactions(db, manifest, opts.customerHashKeys ?? []);
        report.complete = report.models.every((m) => m.done && m.files.failed === 0 && m.files.open === 0);
        return report;
    });
}
const total = (r) => Object.values(r).reduce((a, b) => a + b, 0);
async function exportModel(opts, plan, pass, run, countRows) {
    const { guard } = run;
    const { app, db, source, manifest } = opts;
    const info = await tableInfo(db, plan.table);
    for (const c of plan.columns)
        if (!info.types.has(c.column))
            throw new ExportPlanError(`${plan.table}.${c.column} does not exist: the table does not match the manifest`);
    const requestsBefore = source.requests()[plan.model] ?? 0;
    const progress = await db.query(`select cursor, done from kit.export_progress where app = $1 and model = $2`, [app, plan.model]);
    const state = progress.rows[0];
    const report = {
        model: plan.model,
        pages: 0,
        rows: 0,
        inserted: 0,
        updated: 0,
        unchanged: 0,
        keptNewer: 0,
        conflicts: 0,
        kitDeleted: 0,
        redacted: 0,
        notSeen: null,
        orphans: 0,
        files: emptyTally(),
        requests: 0,
        resumed: state.cursor !== null && !state.done,
        done: state.done,
    };
    opts.onEvent?.({ type: "model-start", model: plan.model, resumed: report.resumed, done: state.done });
    const retry = (fn) => retryTransient(fn, { attempts: opts.transientAttempts, ...(opts.sleep ? { sleep: opts.sleep } : {}) });
    const shopRoot = await shopRootOf(db, manifest);
    const copyCtx = opts.store && plan.files.length
        ? {
            app,
            db,
            store: opts.store,
            plan,
            refresh: (ids) => source.fileUrls(plan.model, plan.files.map((f) => f.field), ids).catch((error) => {
                throw error instanceof ExportLimitError ? new CopyStopped(error) : error;
            }),
            fetch: opts.fetch ?? fetch,
            now: opts.now ?? Date.now,
            concurrency: opts.fileConcurrency ?? 8,
            attempts: opts.fileAttempts,
            sleep: opts.sleep,
            refreshMarginMs: opts.refreshMarginMs ?? URL_REFRESH_MARGIN_MS,
            gadgetRequest: run.gadgetRequest,
            maxRefreshFailures: opts.maxRefreshFailures,
            statusRetries: opts.downloadRetries,
            ...(shopRoot ? { shopRedacted: (tx, shopId) => shopRedactedForFile(tx, shopRoot, shopId) } : {}),
            shopOf: (tx, recordId) => kitShopIdFor(tx, manifest, plan, recordId),
            retry,
            onEvent: opts.onEvent,
        }
        : null;
    const idType = info.types.get("id") ?? "bigint";
    if (copyCtx)
        await sweep(copyCtx, report.files, { idType, shopRoot });
    let after = state.cursor;
    let done = state.done;
    const rowGuard = guardOf(plan);
    const redaction = await redactionOf(db, manifest, plan, opts.redaction);
    while (!done) {
        guard();
        await run.alive();
        const requestsBeforePage = source.requests()[plan.model] ?? 0;
        const page = await source.listPage(plan.model, { first: opts.pageSize, after, select: plan.select });
        countRows(page.rows.length);
        report.pages++;
        report.rows += page.rows.length;
        const next = page.hasNextPage ? page.endCursor : null;
        if (page.hasNextPage && !next)
            throw new ExportPlanError(`${plan.model}: the source said there is a next page but gave no cursor`);
        let pending = [];
        const counts = await retry(() => db.transaction(async (tx) => {
            pending = [];
            const fileCounts = { planned: 0, skipped: 0, unscoped: 0 };
            await tx.query(`set local timezone = 'UTC'; set local datestyle = 'ISO, YMD'; set local intervalstyle = 'postgres'; set local extra_float_digits = 1`);
            const rows = dedupeById(page.rows);
            const red = await redactedRows(tx, { app, model: plan.model, rule: redaction, gdpr: opts.redaction !== undefined, hashKeys: opts.customerHashKeys ?? [] }, rows);
            const redacted = new Set([...red.shop, ...red.customer]);
            const kitDeleted = await kitDeletedIds(tx, { app, plan, idType }, rows.filter((r) => !redacted.has(String(r.id))));
            const live = rows.filter((r) => !redacted.has(String(r.id)) && !kitDeleted.has(String(r.id)));
            const orphans = [];
            const keep = [];
            const up = { inserted: 0, updated: 0, unchanged: 0, keptNewer: 0, ok: [], conflicts: [], filesKept: [] };
            const unsettled = new Set(live.map((r) => String(r.id)));
            const upserted = new Set();
            for (let batch = live; batch.length;) {
                const found = await findOrphans(tx, app, manifest, plan, info, batch, { unsettled, settled: upserted });
                const roundOrphans = found.orphans;
                const orphanIds = new Set(roundOrphans.map((o) => o.recordId));
                const roundKeep = batch.filter((r) => !found.deferred.has(String(r.id)) && !orphanIds.has(String(r.id)));
                if (!roundKeep.length && !roundOrphans.length) {
                    const again = await findOrphans(tx, app, manifest, plan, info, batch, { unsettled: new Set(), settled: upserted });
                    orphans.push(...again.orphans);
                    break;
                }
                orphans.push(...roundOrphans);
                if (roundOrphans.length && (opts.orphans ?? "fail") === "fail")
                    break;
                const out = await upsertRows(tx, { app, plan, info, guard: rowGuard, shopifyId: !info.serial && manifest.models[plan.model]?.shopify === true }, roundKeep);
                for (const k of ["inserted", "updated", "unchanged", "keptNewer"])
                    up[k] += out[k];
                up.ok.push(...out.ok);
                up.conflicts.push(...out.conflicts);
                up.filesKept.push(...out.filesKept);
                keep.push(...roundKeep);
                for (const id of out.ok)
                    upserted.add(id);
                for (const r of roundKeep)
                    unsettled.delete(String(r.id));
                for (const id of orphanIds)
                    unsettled.delete(id);
                batch = batch.filter((r) => found.deferred.has(String(r.id)));
            }
            if (orphans.length) {
                if ((opts.orphans ?? "fail") === "fail") {
                    const sample = orphans.slice(0, 5).map((o) => `${o.model} ${o.recordId}.${o.field} -> ${o.parentModel} ${o.parentId}`).join("; ");
                    throw new ExportOrphanError(`${plan.model}: ${orphans.length} row(s) on this page reference a missing parent (${sample}); fix the source or run with orphans "skip"`, orphans);
                }
                for (const o of orphans) {
                    await tx.query(`insert into kit.export_orphan (app, model, record_id, field, parent_model, parent_id) values ($1, $2, $3, $4, $5, $6)
             on conflict (app, model, record_id, field) do update set parent_model = excluded.parent_model, parent_id = excluded.parent_id, seen_at = now()`, [app, o.model, o.recordId, o.field, o.parentModel, o.parentId]);
                }
            }
            if (up.filesKept.length) {
                const kept = new Set(up.filesKept);
                for (const id of await gadgetFilesChanged(tx, { app, plan }, keep.filter((r) => kept.has(String(r.id))))) {
                    up.keptNewer--;
                    up.conflicts.push({ id, reason: "kit_changed" });
                }
            }
            for (const id of kitDeleted)
                up.conflicts.push({ id, reason: "kit_deleted" });
            const orphaned = new Set(orphans.map((o) => o.recordId));
            const seen = rows.map((r) => String(r.id)).filter((id) => !orphaned.has(id));
            if (keep.length)
                await tx.query(`delete from kit.export_orphan where app = $1 and model = $2 and record_id = any($3::text[])`, [app, plan.model, keep.map((r) => String(r.id))]);
            if (seen.length) {
                await tx.query(`insert into kit.export_row (app, model, record_id, pass, redacted) select $1, $2, unnest($3::text[]), $4, unnest($5::boolean[])
           on conflict (app, model, record_id) do update set pass = excluded.pass, redacted = kit.export_row.redacted or excluded.redacted
            where (kit.export_row.pass, kit.export_row.redacted) is distinct from (excluded.pass, kit.export_row.redacted or excluded.redacted)`, [app, plan.model, seen, pass, seen.map((id) => red.customer.has(id))]);
            }
            const settled = [...up.ok, ...redacted];
            if (settled.length)
                await tx.query(`delete from kit.export_conflict where app = $1 and model = $2 and record_id = any($3::text[])`, [app, plan.model, settled]);
            if (up.ok.length) {
                const files = filesDigest(plan, "t");
                await tx.query(`update kit.export_row l set digest = d.digest${files ? ", files = coalesce(l.files, d.files)" : ""}
             from (select t."id"::text as id, ${rowDigest(plan, "t")} as digest${files ? `, ${files} as files` : ""} from ${q(plan.table)} t where t."id" = any($3::${idType}[])) d
            where l.app = $1 and l.model = $2 and l.record_id = d.id and (l.digest is distinct from d.digest${files ? " or l.files is null" : ""})`, [app, plan.model, up.ok]);
            }
            for (const c of up.conflicts) {
                await tx.query(`insert into kit.export_conflict (app, model, record_id, reason, pass) values ($1, $2, $3, $4, $5)
           on conflict (app, model, record_id) do update set reason = excluded.reason, pass = excluded.pass, seen_at = now()`, [app, plan.model, c.id, c.reason, pass]);
            }
            if (copyCtx) {
                const refused = new Set(up.conflicts.map((c) => c.id));
                const fileRows = keep.filter((r) => !refused.has(String(r.id)));
                const shopIds = new Map();
                for (const r of fileRows)
                    if (plan.files.some((f) => r[f.field] != null))
                        shopIds.set(String(r.id), await shopIdFor(tx, manifest, plan, r));
                const planned = await planFiles(tx, { app, manifest, plan, rows: fileRows, shopIds, copiedBefore: opts.startedAt });
                fileCounts.planned = planned.planned;
                fileCounts.skipped = planned.skipped;
                fileCounts.unscoped = planned.unscoped;
                pending.push(...planned.pending);
            }
            await tx.query(`update kit.export_progress set cursor = $3, done = $4, pages = pages + 1, rows_seen = rows_seen + $5, inserted = inserted + $6, updated = updated + $7,
           orphans = orphans + $8, requests = requests + $9, updated_at = now(), finished_at = case when $4 then now() else null end
         where app = $1 and model = $2 and pass = $10`, [app, plan.model, next ?? after ?? page.endCursor, !page.hasNextPage, page.rows.length, up.inserted, up.updated, orphans.length, (source.requests()[plan.model] ?? 0) - requestsBeforePage, pass]);
            return { ...up, orphans: orphans.length, redacted: redacted.size, files: fileCounts };
        }));
        report.files.planned += counts.files.planned;
        report.files.skipped += counts.files.skipped;
        report.files.unscoped += counts.files.unscoped;
        report.inserted += counts.inserted;
        report.updated += counts.updated;
        report.unchanged += counts.unchanged;
        report.keptNewer += counts.keptNewer;
        report.conflicts += counts.conflicts.length;
        report.kitDeleted += counts.conflicts.filter((c) => c.reason === "kit_deleted").length;
        report.redacted += counts.redacted;
        report.orphans += counts.orphans;
        opts.onEvent?.({ type: "page", model: plan.model, page: report.pages, rows: page.rows.length, inserted: counts.inserted, updated: counts.updated, unchanged: counts.unchanged });
        if (copyCtx && pending.length)
            await copyPage(copyCtx, pending, report.files);
        after = next;
        done = !page.hasNextPage;
    }
    await advanceIdSequence(db, plan.table);
    report.done = true;
    const unseen = await db.query(`select t."id"::text as id,
            case when exists (select 1 from kit.export_orphan o join kit.export_progress p on p.app = o.app and p.model = o.model
                               where o.app = $1 and o.model = $2 and o.record_id = t."id"::text and o.seen_at >= p.started_at) then 'orphaned'
                 when l.digest is null then 'kit_created' else 'gadget_deleted' end as reason
       from ${q(plan.table)} t
       left join kit.export_row l on l.app = $1 and l.model = $2 and l.record_id = t."id"::text
      where l.pass is distinct from $3
      order by t."id"`, [app, plan.model, pass]);
    report.notSeen = unseen.rows.length;
    if (unseen.rows.length)
        await opts.onNotSeen?.(plan.model, unseen.rows.map((r) => ({ id: r.id, reason: r.reason })));
    if (!opts.skipFiles) {
        const open = await db.query(`select count(*)::text as n from kit.file_migration where app = $1 and model = $2 and status <> all($3::text[])`, [app, plan.model, FINISHED_FILE_STATUSES]);
        report.files.open = Number(open.rows[0]?.n ?? 0);
    }
    report.requests = (source.requests()[plan.model] ?? 0) - requestsBefore;
    opts.onEvent?.({ type: "model-done", model: plan.model, report });
    return report;
}
export async function* openFilePages(db, app, model, pageSize = SWEEP_PAGE) {
    let last = null;
    for (;;) {
        const { rows } = await db.query(`select record_id, field, shop_id, dest_key, file_name, mime_type, expected_size::text from kit.file_migration
        where app = $1 and model = $2 and status <> all($3::text[]) and ($4::text is null or (record_id, field) > ($4::text, $5::text))
        order by record_id, field limit $6`, [app, model, FINISHED_FILE_STATUSES, last?.id ?? null, last?.field ?? null, pageSize]);
        if (!rows.length)
            return;
        yield rows;
        const tail = rows[rows.length - 1];
        last = { id: tail.record_id, field: tail.field };
        if (rows.length < pageSize)
            return;
    }
}
async function sweep(ctx, tally, opts) {
    for await (const rows of openFilePages(ctx.db, ctx.app, ctx.plan.model)) {
        const open = { rows };
        const columns = new Map(ctx.plan.files.map((f) => [f.field, f.column]));
        const ids = [...new Set(open.rows.map((r) => r.record_id))];
        const present = await ctx.db.query(`select t."id"::text as id from ${q(ctx.plan.table)} t where t."id" = any($1::text[]::${opts.idType}[])`, [ids]);
        const exists = new Set(present.rows.map((r) => r.id));
        const shopIds = [...new Set(open.rows.map((r) => r.shop_id).filter((s) => s !== null && s !== "global"))];
        const redShops = opts.shopRoot ? await redactedShopIds(ctx.db, opts.shopRoot, shopIds) : new Set();
        const files = [];
        for (const r of open.rows) {
            const stop = r.shop_id !== null && redShops.has(r.shop_id) ? "redacted" : !exists.has(r.record_id) ? "row_gone" : null;
            if (stop || r.dest_key === null || r.shop_id === null) {
                const status = stop ?? "unscoped";
                if (r.dest_key !== null)
                    await ctx.store.delete(r.dest_key);
                await ctx.db.query(`update kit.file_migration set status = $5, last_error = $6, updated_at = now() where app = $1 and model = $2 and record_id = $3 and field = $4`, [ctx.app, ctx.plan.model, r.record_id, r.field, status, status === "redacted" ? `the Kit redacted Shop ${r.shop_id} (shop/redact); not copied` : status === "row_gone" ? "the Kit no longer holds the row; not copied" : "no Shop to key the file under; not copied"]);
                if (status === "redacted")
                    tally.redacted++;
                else if (status === "row_gone")
                    tally.rowGone++;
                else
                    tally.unscoped++;
                ctx.onEvent?.({ type: "file", model: ctx.plan.model, recordId: r.record_id, field: r.field, status, bytes: 0 });
                continue;
            }
            if (!columns.has(r.field))
                continue;
            files.push({
                recordId: r.record_id,
                field: r.field,
                column: columns.get(r.field),
                shopId: r.shop_id,
                destKey: r.dest_key,
                fileName: r.file_name,
                mimeType: r.mime_type,
                expectedSize: r.expected_size === null ? null : Number(r.expected_size),
                url: null,
            });
        }
        await copyPage(ctx, files, tally);
    }
}
export const SWEEP_PAGE = 250;
function dedupeById(rows) {
    const byId = new Map();
    for (const r of rows) {
        if (r.id === null || r.id === undefined)
            throw new ExportPlanError("a source row has no id");
        byId.set(String(r.id), r);
    }
    return [...byId.values()];
}
function rawOf(c, row) {
    return row[c.source] !== undefined ? row[c.source] : row[c.key];
}
async function findOrphans(tx, app, manifest, plan, info, rows, page) {
    const out = [];
    const deferred = new Set();
    const pageIds = new Set(rows.map((r) => String(r.id)));
    for (const c of plan.columns) {
        const fk = info.fks.get(c.column);
        const selfRef = !fk && c.parent === plan.model;
        if (!fk && !selfRef)
            continue;
        const parent = fk ?? { table: plan.table, column: "id", type: info.types.get("id") ?? "bigint", serial: info.serial };
        const refs = new Map();
        for (const r of rows) {
            const v = columnValue(c, rawOf(c, r));
            if (v === null)
                continue;
            const id = String(v);
            refs.set(id, [...(refs.get(id) ?? []), String(r.id)]);
        }
        if (!refs.size)
            continue;
        const found = await tx.query(`select ${q(parent.column)}::text as id from ${q(parent.table)} where ${q(parent.column)} = any($1::${parent.type}[])`, [[...refs.keys()]]);
        const present = new Set(found.rows.map((r) => r.id));
        const parentModel = c.parent ?? Object.entries(manifest.models).find(([, m]) => m.table === parent.table)?.[0] ?? parent.table;
        const sequenced = parent.serial && manifest.models[parentModel] !== undefined && !("shopifyUpdatedAt" in manifest.models[parentModel].columns);
        const own = new Set();
        const collided = new Set();
        const samePage = parent.table === plan.table;
        if (present.size) {
            const kitOwn = await tx.query(`select i.id, exists (select 1 from kit.export_conflict x where x.app = $1 and x.model = $2 and x.record_id = i.id and x.reason = 'id_collision') as collided
           from unnest($3::text[]) as i(id)
          where exists (select 1 from kit.export_conflict x where x.app = $1 and x.model = $2 and x.record_id = i.id and x.reason = 'id_collision')
             or ($4 and not exists (select 1 from kit.export_row l where l.app = $1 and l.model = $2 and l.record_id = i.id and l.digest is not null))`, [app, parentModel, [...present], sequenced]);
            for (const r of kitOwn.rows) {
                if (!r.collided && samePage && page.settled.has(r.id))
                    continue;
                own.add(r.id);
                if (r.collided)
                    collided.add(r.id);
            }
        }
        for (const [id, children] of refs) {
            if (own.has(id) && !collided.has(id) && samePage && page.unsettled.has(id) && !children.includes(id)) {
                for (const child of children)
                    deferred.add(child);
                continue;
            }
            if (own.has(id)) {
                for (const child of children)
                    out.push({ model: plan.model, recordId: child, field: c.source, parentModel, parentId: id });
                continue;
            }
            if (present.has(id) || selfRef || (parent.table === plan.table && pageIds.has(id)))
                continue;
            for (const child of children)
                out.push({ model: plan.model, recordId: child, field: c.source, parentModel, parentId: id });
        }
    }
    for (const o of out)
        deferred.delete(o.recordId);
    return { orphans: out, deferred };
}
function guardOf(plan) {
    const version = plan.columns.find((c) => c.key === "shopifyUpdatedAt");
    if (!version)
        return { kind: "digest" };
    const owner = plan.scope.scope === "shop" ? plan.columns.find((c) => c.key === plan.scope.column) : undefined;
    return { kind: "version", version, ...(owner ? { owner } : {}) };
}
async function upsertRows(tx, ctx, rows) {
    const { plan, info, guard } = ctx;
    const result = { inserted: 0, updated: 0, unchanged: 0, keptNewer: 0, ok: [], conflicts: [], filesKept: [] };
    if (!rows.length)
        return result;
    const cols = plan.columns;
    const casts = cols.map((c) => castOf(c, info.types.get(c.column)));
    const names = cols.map((c) => q(c.column));
    const nonId = cols.filter((c) => c.key !== "id").map((c) => q(c.column));
    const table = q(plan.table);
    const differs = (a, b) => (nonId.length ? `(${nonId.map((n) => `${a}.${n}`).join(", ")}) is distinct from (${nonId.map((n) => `${b}.${n}`).join(", ")})` : "false");
    const ledger = (alias, cond) => `exists (select 1 from kit.export_row l where l.app = $1::text and l.model = $2::text and l.record_id = ${alias}."id"::text and ${cond})`;
    const tracked = (alias) => ledger(alias, "l.digest is not null");
    const known = (alias) => `(${tracked(alias)} or ${openConflict(`${alias}."id"::text`, "$1::text", "$2::text")})`;
    const kitFilesSame = (alias) => {
        const f = filesDigest(plan, alias);
        return f ? ` and l.files is not distinct from ${f}` : "";
    };
    const kitSame = (alias) => ledger(alias, `l.digest = ${rowDigest(plan, alias)}${kitFilesSame(alias)}`);
    const eFiles = filesDigest(plan, "e");
    const kitFiles = eFiles ? ledger("e", `l.digest is not null and l.files is distinct from ${eFiles}`) : "false";
    let allowed;
    let versionWhy = "false as kit_newer, false as other_shop";
    if (guard.kind === "version") {
        const ver = q(guard.version.column);
        const owner = guard.owner ? q(guard.owner.column) : undefined;
        const sameShop = owner ? `t.${owner} is not distinct from excluded.${owner}` : "true";
        allowed = `${sameShop} and (t.${ver} < excluded.${ver} or ((t.${ver} is null or excluded.${ver} is null or t.${ver} = excluded.${ver}) and ${kitSame("t")}))`;
        versionWhy = `coalesce(e.${ver} > v.${ver}, false) as kit_newer, ${owner ? `e.${owner} is distinct from v.${owner}` : "false"} as other_shop`;
    }
    else {
        allowed = kitSame("t");
    }
    let sameShopAs = "false";
    if (ctx.shopifyId) {
        const scope = plan.scope;
        const shopCol = scope.scope === "shop" ? plan.columns.find((c) => c.key === scope.column) : undefined;
        sameShopAs = scope.scope === "root" ? "true" : shopCol ? `(e.${q(shopCol.column)} is not distinct from v.${q(shopCol.column)})` : "false";
    }
    const insertable = `not (${known("v")} and not exists (select 1 from ${table} x where x."id" = v."id"))`;
    const per = Math.max(1, Math.floor(MAX_PARAMS / cols.length));
    for (let start = 0; start < rows.length; start += per) {
        const chunk = rows.slice(start, start + per);
        const params = [ctx.app, plan.model];
        const tuples = chunk.map((row) => {
            const slots = cols.map((c, i) => {
                let v;
                try {
                    v = columnValue(c, rawOf(c, row));
                }
                catch (error) {
                    throw new ExportPlanError(`${plan.model} ${String(row.id)}: ${error.message}`);
                }
                params.push(v);
                return `$${params.length}::${casts[i]}`;
            });
            return `(${slots.join(", ")})`;
        });
        const set = nonId.length ? `do update set ${nonId.map((n) => `${n} = excluded.${n}`).join(", ")} where ${differs("t", "excluded")} and ${allowed}` : "do nothing";
        const sql = `with v (${names.join(", ")}) as (values ${tuples.join(", ")}), ` +
            `w as (insert into ${table} as t (${names.join(", ")}) select ${names.join(", ")} from v where ${insertable} on conflict ("id") ${set} returning t."id", (xmax = 0) as inserted) ` +
            `select v."id"::text as id, (w."id" is not null) as written, coalesce(w.inserted, false) as inserted, (e."id" is null) as missing, ` +
            `${differs("e", "v")} as differs, ${kitFiles} as kit_files, ${tracked("v")} as tracked, ${known("v")} as known, ${ledger("v", `l.digest = ${rowDigest(plan, "v")}`)} as gadget_same, ${versionWhy}, ${sameShopAs} as same_shop ` +
            `from v left join w on w."id" = v."id" left join ${table} e on e."id" = v."id"`;
        let res;
        try {
            res = await tx.query(sql, params);
        }
        catch (error) {
            if (isTransient(error))
                throw error;
            const e = error;
            throw new ExportPlanError(`${plan.model}: upsert of ${chunk.length} rows (ids ${String(chunk[0].id)}..${String(chunk[chunk.length - 1].id)}) failed: ${e.code ?? ""} ${e.message}${e.constraint ? ` [${e.constraint}]` : ""}`);
        }
        for (const r of res.rows) {
            if (r.written) {
                if (r.inserted)
                    result.inserted++;
                else
                    result.updated++;
                result.ok.push(r.id);
            }
            else if (r.missing) {
                result.conflicts.push({ id: r.id, reason: r.known ? "kit_deleted" : "id_collision" });
            }
            else if (r.other_shop) {
                result.conflicts.push({ id: r.id, reason: "other_shop" });
            }
            else if (!r.differs && !r.kit_files) {
                result.unchanged++;
                result.ok.push(r.id);
            }
            else if (r.kit_newer || r.gadget_same) {
                result.keptNewer++;
                if (r.kit_files)
                    result.filesKept.push(r.id);
            }
            else {
                result.conflicts.push({ id: r.id, reason: r.tracked || guard.kind === "version" || (ctx.shopifyId && r.same_shop) ? "kit_changed" : "id_collision" });
            }
        }
    }
    return result;
}
function openConflict(id, app, model) {
    return `exists (select 1 from kit.export_conflict c where c.app = ${app} and c.model = ${model} and c.record_id = ${id} and c.reason in ('kit_changed', 'other_shop', 'kit_deleted'))`;
}
async function kitDeletedIds(tx, ctx, rows) {
    if (!rows.length)
        return new Set();
    const res = await tx.query(`select i.id from unnest($3::text[]) as i(id)
      where (exists (select 1 from kit.export_row l where l.app = $1 and l.model = $2 and l.record_id = i.id and l.digest is not null)
             or ${openConflict("i.id", "$1", "$2")})
        and not exists (select 1 from ${q(ctx.plan.table)} t where t."id" = i.id::${ctx.idType})`, [ctx.app, ctx.plan.model, rows.map((r) => String(r.id))]);
    return new Set(res.rows.map((r) => r.id));
}
async function gadgetFilesChanged(tx, ctx, rows) {
    const out = new Set();
    if (!rows.length || !ctx.plan.files.length)
        return out;
    const res = await tx.query(`select record_id, field, source from kit.file_migration where app = $1 and model = $2 and record_id = any($3::text[])`, [ctx.app, ctx.plan.model, rows.map((r) => String(r.id))]);
    const known = new Map(res.rows.map((r) => [`${r.record_id}\u0000${r.field}`, r.source]));
    for (const row of rows) {
        for (const f of ctx.plan.files) {
            const now = rawFile(row[f.field])?.identity ?? null;
            if (now !== (known.get(`${String(row.id)}\u0000${f.field}`) ?? null)) {
                out.add(String(row.id));
                break;
            }
        }
    }
    return out;
}
async function advanceIdSequence(db, table) {
    const seq = await db.query(`select pg_get_serial_sequence($1, 'id') as seq`, [q(table)]);
    const name = seq.rows[0]?.seq;
    if (!name)
        return;
    await db.query(`select setval($1::regclass, m) from (select max("id") as m from ${q(table)}) x
      where m is not null and m > (select case when is_called then last_value else last_value - 1 end from ${name})`, [name]);
}
