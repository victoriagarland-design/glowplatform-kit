import { fileKeyOf, ownFileKeyShop } from "./redact.js";
const IDENT = /^[a-z_][a-z0-9_]*$/;
function q(name) {
    if (!IDENT.test(name))
        throw new Error(`gdpr: unsafe SQL identifier ${JSON.stringify(name)}`);
    return `"${name}"`;
}
export function shopExpression(manifest, name) {
    const m = manifest.models[name];
    if (!m)
        return null;
    const col = (model, key) => q(model.columns[key]?.column ?? key);
    const rule = m.scope;
    if (rule.scope === "root")
        return `t.${col(m, "id")}::text`;
    if (rule.scope === "shop")
        return `t.${col(m, rule.column)}::text`;
    if (rule.scope !== "via")
        return null;
    const models = [m];
    for (const step of rule.path) {
        const next = manifest.models[step.model];
        if (!next)
            return null;
        models.push(next);
    }
    const last = models[models.length - 1];
    if (last.scope.scope !== "shop")
        return null;
    let expr = `a${rule.path.length}.${col(last, last.scope.column)}::text`;
    for (let j = rule.path.length - 1; j >= 0; j--) {
        const from = j === 0 ? "t" : `a${j}`;
        expr = `(select ${expr} from ${q(models[j + 1].table)} a${j + 1} where a${j + 1}.${col(models[j + 1], "id")} = ${from}.${col(models[j], rule.path[j].column)})`;
    }
    return expr;
}
const fileFields = (m) => Object.entries(m.columns).filter(([, c]) => c.file);
function actionFor(kind, rowShop) {
    if (kind === "orphan")
        return "no row names it: delete it";
    if (kind === "missing")
        return "the file is gone from the store (nothing to delete): set the field to null, or upload the file again, through the api";
    if (rowShop === null)
        return "the row has no Shop: set the row's Shop through the api (the file moves under it), or delete the row (its file goes with it)";
    return "write the row's Shop again through the api (the file moves under it); meanwhile the old Shop's shop/redact keeps it, and the row's Shop's shop/redact and customers/redact delete it with the row";
}
const PAGE = 1000;
export async function listStrayFiles(deps) {
    const { db, files, manifest } = deps;
    const out = [];
    const rowOf = async (name, id) => {
        const m = manifest.models[name];
        const expr = shopExpression(manifest, name);
        const ff = fileFields(m);
        if (!/^\d+$/.test(id))
            return null;
        const { rows } = await db.query(`select ${expr ?? "null::text"} as shop${ff.map(([, c], i) => `, t.${q(c.column)} as f${i}`).join("")} from ${q(m.table)} t where t.${q(m.columns.id?.column ?? "id")} = $1`, [id]);
        const row = rows[0];
        if (!row)
            return null;
        return { shop: row.shop ?? null, fields: Object.fromEntries(ff.map(([k], i) => [k, fileKeyOf(row[`f${i}`])])) };
    };
    for (const name of Object.keys(manifest.models).sort()) {
        for (const prefix of [`${name}/unscoped/`, `public/${name}/unscoped/`]) {
            let cursor = null;
            do {
                const page = await files.list(prefix, { limit: 1000, ...(cursor ? { cursor } : {}) });
                for (const f of page.files) {
                    const recordId = f.key.slice(prefix.length).split("/")[0] ?? "";
                    const row = await rowOf(name, recordId);
                    const field = row ? (Object.entries(row.fields).find(([, k]) => k === f.key)?.[0] ?? null) : null;
                    const kind = field ? "unscoped" : "orphan";
                    const rowShop = row?.shop ?? null;
                    out.push({ key: f.key, kind, model: name, recordId, keyShop: "unscoped", rowShop, field, action: actionFor(kind, rowShop) });
                }
                cursor = page.cursor;
            } while (cursor);
        }
    }
    for (const [name, m] of Object.entries(manifest.models).sort(([a], [b]) => a.localeCompare(b))) {
        const ff = fileFields(m);
        const expr = shopExpression(manifest, name);
        if (!ff.length || !expr || m.scope.scope === "root")
            continue;
        const id = q(m.columns.id?.column ?? "id");
        let after = null;
        for (;;) {
            const params = [PAGE];
            if (after !== null)
                params.push(after);
            const res = await db.query(`select t.${id}::text as id, ${expr} as shop${ff.map(([, c], i) => `, t.${q(c.column)} as f${i}`).join("")}
           from ${q(m.table)} t
          where (${ff.map(([, c]) => `t.${q(c.column)} is not null`).join(" or ")})${after !== null ? ` and t.${id} > $2` : ""}
          order by t.${id} limit $1`, params);
            const rows = res.rows;
            for (const row of rows) {
                const rowShop = row.shop ?? null;
                for (const [i, [field]] of ff.entries()) {
                    const key = fileKeyOf(row[`f${i}`]);
                    const at = key === null ? null : ownFileKeyShop(key, name, String(row.id));
                    if (key === null || at === null || at === "unscoped" || at === rowShop)
                        continue;
                    const kind = (await files.exists(key)) ? "moved" : "missing";
                    out.push({ key, kind, model: name, recordId: String(row.id), keyShop: at, rowShop, field, action: actionFor(kind, rowShop) });
                }
            }
            if (rows.length < PAGE)
                break;
            after = String(rows[rows.length - 1].id);
        }
    }
    return out;
}
export function formatStrayFiles(strays) {
    const head = ["key", "kind", "model", "record_id", "key_shop", "row_shop", "field", "action"];
    const lines = strays.map((s) => [s.key, s.kind, s.model, s.recordId, s.keyShop, s.rowShop ?? "", s.field ?? "", s.action].join("\t"));
    return [head.join("\t"), ...lines].join("\n") + "\n";
}
