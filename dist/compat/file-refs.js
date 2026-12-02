export const FILE_REFS_SQL = `
create schema if not exists kit;
create table if not exists kit.file_refs (
  key text not null,
  model text not null,
  record_id text not null,
  field text not null,
  created_at timestamptz not null default now(),
  primary key (key, model, record_id, field)
);
comment on table kit.file_refs is 'glow-kit: a row whose file field names a stored file another row owns (a backend { key }). Written and removed in the transaction of the write that sets or drops it; a file is deleted only once neither its owner row nor any row here names it.';
`;
const LOCK = "glow-kit:file-key:";
const lockSql = (fn) => `select ${fn}(hashtextextended($1, 0))`;
export async function lockKeyShared(q, key) {
    await q.query(lockSql("pg_advisory_xact_lock_shared"), [LOCK + key]);
}
export async function lockKeyExclusive(q, key) {
    await q.query(lockSql("pg_advisory_xact_lock"), [LOCK + key]);
}
export async function recordShare(q, s) {
    await q.query(`insert into kit.file_refs (key, model, record_id, field) values ($1, $2, $3, $4) on conflict do nothing`, [s.key, s.model, s.recordId, s.field]);
}
export async function dropShare(q, s) {
    await q.query(`delete from kit.file_refs where key = $1 and model = $2 and record_id = $3 and field = $4`, [s.key, s.model, s.recordId, s.field]);
}
export function keyOwner(key) {
    const parts = (key.startsWith("public/") ? key.slice("public/".length) : key).split("/");
    return parts.length === 4 && parts[0] && parts[2] ? { model: parts[0], recordId: parts[2] } : null;
}
const fileColumnsOf = (model) => [...model.columns.values()].filter((c) => c.gadgetType === "file");
const ident = (name) => `"${name.replaceAll('"', '""')}"`;
export function fileKeyOfValue(value) {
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
export async function ownerNames(q, schema, key) {
    const owner = keyOwner(key);
    const model = owner ? schema.models.get(owner.model) : undefined;
    if (!owner || !model)
        return false;
    const cols = fileColumnsOf(model);
    if (!cols.length)
        return false;
    if (!model.externalId && !/^\d+$/.test(owner.recordId))
        return false;
    const idColumn = model.columns.get("id")?.column ?? "id";
    const { rows } = await q.query(`select ${cols.map((c, i) => `${ident(c.column)} as f${i}`).join(", ")} from ${ident(model.table)} where ${ident(idColumn)} = $1`, [owner.recordId]);
    const row = rows[0];
    return !!row && cols.some((_, i) => fileKeyOfValue(row[`f${i}`]) === key);
}
export async function sharedBy(q, key) {
    const { rows } = await q.query(`select case when to_regclass('kit.file_refs') is null then false else null end as shared`);
    if (rows[0]?.shared === false)
        return false;
    const res = await q.query(`select 1 from kit.file_refs where key = $1 limit 1`, [key]);
    return (res.rowCount ?? 0) > 0;
}
export async function deleteIfUnreferenced(tx, schema, store, key) {
    await lockKeyExclusive(tx, key);
    if (schema && (await ownerNames(tx, schema, key)))
        return "referenced";
    if (await sharedBy(tx, key))
        return "referenced";
    await store.delete(key);
    return "deleted";
}
