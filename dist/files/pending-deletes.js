import { ensureKitSchema, KIT_SCHEMA_LOCK } from "../db/kit-schema.js";
import { deleteIfUnreferenced, FILE_REFS_SQL } from "../compat/file-refs.js";
export const PENDING_FILE_DELETES = "kit.pending_file_deletes";
export const FILES_SCHEMA_SQL = `
create schema if not exists kit;
create table if not exists kit.pending_file_deletes (
  id bigint generated always as identity primary key,
  key text not null,
  model text not null,
  record_id text not null,
  old_shop text,
  new_shop text,
  attempts integer not null default 0,
  last_error text,
  created_at timestamptz not null default now(),
  next_at timestamptz not null default now() + interval '1 minute'
);
create index if not exists pending_file_deletes_due on kit.pending_file_deletes (next_at);
comment on table kit.pending_file_deletes is 'glow-kit: a file key a committed write dropped (a replaced file, or the old key after a Shop move), written in that write''s transaction and deleted once the store has deleted the key. The Kit''s upkeep drains rows whose after-commit delete failed or never ran.';
${FILE_REFS_SQL}`;
const PRESENT = `select to_regclass('kit.pending_file_deletes') is not null and to_regclass('kit.file_refs') is not null as present`;
const QUEUE_PRESENT = `select to_regclass('kit.pending_file_deletes') is not null as present`;
export async function ensureFilesSchema(db) {
    await ensureKitSchema(db, PRESENT, FILES_SCHEMA_SQL);
}
const seen = new WeakSet();
export async function filesTableInTransaction(q, key, afterCommit) {
    if (seen.has(key))
        return;
    const present = async () => (await q.query(PRESENT)).rows[0]?.present === true;
    if (await present()) {
        await afterCommit(() => void seen.add(key));
        return;
    }
    await q.query(KIT_SCHEMA_LOCK);
    if (!(await present()))
        await q.query(FILES_SCHEMA_SQL);
    await afterCommit(() => void seen.add(key));
}
export async function recordPendingDelete(q, d) {
    const res = await q.query(`insert into kit.pending_file_deletes (key, model, record_id, old_shop, new_shop) values ($1, $2, $3, $4, $5) returning id::text as id`, [d.key, d.model, d.recordId, d.oldShop, d.newShop]);
    return res.rows[0].id;
}
export async function forgetPendingDelete(q, id) {
    await q.query(`delete from kit.pending_file_deletes where id = $1`, [id]);
}
export const DRAIN_LIMIT = 200;
export async function drainPendingDeletes(deps) {
    const out = { deleted: 0, failed: 0, kept: 0 };
    const present = await deps.db.query(QUEUE_PRESENT);
    if (present.rows[0]?.present !== true)
        return out;
    const { rows } = await deps.db.query(`update kit.pending_file_deletes p
        set attempts = p.attempts + 1,
            next_at = now() + least(interval '6 hours', (p.attempts + 1) * interval '10 minutes')
      where p.id = any(array(select id from kit.pending_file_deletes where next_at <= now() order by next_at limit $1 for update skip locked))
      returning p.id::text as id, p.key, p.model, p.record_id, p.old_shop, p.new_shop, p.attempts`, [deps.limit ?? DRAIN_LIMIT]);
    if (!rows.length)
        return out;
    const store = deps.files();
    for (const r of rows) {
        let outcome;
        try {
            outcome = await deps.db.transaction((tx) => deleteIfUnreferenced(tx, deps.schema, store, r.key));
        }
        catch (error) {
            out.failed++;
            const message = safeMessage(error);
            await deps.db.query(`update kit.pending_file_deletes set last_error = $2 where id = $1`, [r.id, message.slice(0, 500)]).catch(() => { });
            deps.logger.error({ key: r.key, model: r.model, recordId: r.record_id, oldShop: r.old_shop, ...(r.new_shop ? { newShop: r.new_shop } : {}), attempts: r.attempts, err: message }, "a dropped file still could not be deleted; it is retried on a later upkeep run");
            continue;
        }
        await forgetPendingDelete(deps.db, r.id);
        if (outcome === "deleted")
            out.deleted++;
        else
            out.kept++;
    }
    if (out.deleted || out.kept)
        deps.logger.info({ deleted: out.deleted, failed: out.failed, kept: out.kept }, "deleted files that committed writes dropped and an earlier delete missed");
    return out;
}
export function safeMessage(error) {
    try {
        if (error instanceof Error)
            return error.message;
        return typeof error === "string" ? error : JSON.stringify(error) ?? Object.prototype.toString.call(error);
    }
    catch {
        return Object.prototype.toString.call(error);
    }
}
