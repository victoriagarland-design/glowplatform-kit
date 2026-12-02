import { ensureFilesSchema } from "../files/pending-deletes.js";
import { deleteIfUnreferenced, fileKeyOfValue, keyOwner, recordShare } from "./file-refs.js";
export const SWEEP_MIN_AGE_FLOOR_MS = 60 * 60 * 1000;
export const SWEEP_MIN_AGE_DEFAULT_MS = 24 * 60 * 60 * 1000;
const PAGE = 5000;
const ident = (name) => `"${name.replaceAll('"', '""')}"`;
const fileColumnsOf = (model) => [...model.columns.values()].filter((c) => c.gadgetType === "file");
async function tablePresent(db, name) {
    const { rows } = await db.query(`select to_regclass($1) is not null as present`, [name]);
    return rows[0]?.present === true;
}
async function scanReferences(db, schema) {
    const named = new Set();
    const shares = [];
    for (const model of [...schema.models.values()].sort((a, b) => a.name.localeCompare(b.name))) {
        const cols = fileColumnsOf(model);
        if (!cols.length)
            continue;
        const id = ident(model.columns.get("id")?.column ?? "id");
        const select = `select ${id}::text as rid, ${id} as cursor${cols.map((c, i) => `, ${ident(c.column)} as f${i}`).join("")} from ${ident(model.table)}`;
        let after = undefined;
        for (;;) {
            const { rows } = await db.query(after === undefined ? `${select} order by ${id} limit ${PAGE}` : `${select} where ${id} > $1 order by ${id} limit ${PAGE}`, after === undefined ? [] : [after]);
            for (const row of rows) {
                for (const [i, c] of cols.entries()) {
                    const key = fileKeyOfValue(row[`f${i}`]);
                    if (!key)
                        continue;
                    named.add(key);
                    const owner = keyOwner(key);
                    if (!owner || owner.model !== model.name || owner.recordId !== row.rid)
                        shares.push({ key, model: model.name, recordId: String(row.rid), field: c.key });
                }
            }
            if (rows.length < PAGE)
                break;
            after = rows[rows.length - 1].cursor;
        }
    }
    return { named, shares };
}
async function backfillShare(db, schema, s) {
    const model = schema.models.get(s.model);
    const column = model?.columns.get(s.field);
    if (!model || !column)
        return;
    const id = ident(model.columns.get("id")?.column ?? "id");
    await db.transaction(async (tx) => {
        const { rows } = await tx.query(`select ${ident(column.column)} as f from ${ident(model.table)} where ${id} = $1 for update`, [s.recordId]);
        if (rows[0] && fileKeyOfValue(rows[0].f) === s.key)
            await recordShare(tx, s);
    });
}
export async function sweepOrphanFiles(deps) {
    const { db, files, schema } = deps;
    const minAgeMs = deps.minAgeMs ?? SWEEP_MIN_AGE_DEFAULT_MS;
    if (!(minAgeMs >= SWEEP_MIN_AGE_FLOOR_MS))
        throw new Error(`files sweep: the grace window must be at least ${SWEEP_MIN_AGE_FLOOR_MS / 3_600_000} hour (got ${minAgeMs} ms)`);
    const cutoff = (deps.now?.() ?? new Date()).getTime() - minAgeMs;
    const { named, shares } = await scanReferences(db, schema);
    if (await tablePresent(db, "kit.file_refs"))
        for (const r of (await db.query(`select distinct key from kit.file_refs`)).rows)
            named.add(r.key);
    if (await tablePresent(db, "kit.pending_file_deletes"))
        for (const r of (await db.query(`select distinct key from kit.pending_file_deletes`)).rows)
            named.add(r.key);
    const result = { orphans: [], listed: 0, young: 0, shares: shares.length };
    const models = [...schema.models.values()].filter((m) => fileColumnsOf(m).length).sort((a, b) => a.name.localeCompare(b.name));
    for (const model of models) {
        for (const prefix of [`${model.name}/`, `public/${model.name}/`]) {
            let cursor = null;
            do {
                const page = await files.list(prefix, { limit: 1000, ...(cursor ? { cursor } : {}) });
                for (const f of page.files) {
                    result.listed++;
                    if (keyOwner(f.key)?.model !== model.name || named.has(f.key))
                        continue;
                    if (f.updated.getTime() > cutoff) {
                        result.young++;
                        continue;
                    }
                    result.orphans.push({ key: f.key, model: model.name, size: f.size, updated: f.updated, outcome: "would-delete" });
                }
                cursor = page.cursor;
            } while (cursor);
        }
    }
    if (!deps.apply)
        return result;
    await ensureFilesSchema(db);
    for (const s of shares)
        await backfillShare(db, schema, s);
    for (const o of result.orphans) {
        try {
            o.outcome = await db.transaction((tx) => deleteIfUnreferenced(tx, schema, files, o.key)) === "deleted" ? "deleted" : "kept";
        }
        catch (error) {
            o.outcome = `failed: ${error instanceof Error ? error.message : String(error)}`;
        }
    }
    return result;
}
export function formatSweep(result) {
    const lines = ["key\tmodel\tsize\tupdated\toutcome"];
    for (const o of result.orphans)
        lines.push([o.key, o.model, String(o.size), o.updated.toISOString(), o.outcome].join("\t"));
    return lines.join("\n") + "\n";
}
