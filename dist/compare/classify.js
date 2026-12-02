import { planModel, quoteIdent, rowDigest } from "../export/rows.js";
export const BUCKETS = ["redacted", "kit_created", "kit_changed", "gadget_changed", "conflict", "kept_newer", "different"];
export const UNEXPLAINED = new Set(["kept_newer", "different"]);
export const EXPLAINED = new Set(BUCKETS.filter((b) => !UNEXPLAINED.has(b)));
export function classify(row, ledger) {
    if (row.shopId !== null && ledger.redactedShops.has(row.shopId) && !row.onPlatform)
        return "redacted";
    const rows = ledger.rows ?? ledger.available;
    if (rows && row.onPlatform && !row.onGadget && row.ledger === null)
        return "kit_created";
    if (rows &&
        row.onPlatform &&
        row.onGadget &&
        row.ledger !== null &&
        row.ledger.digest === null &&
        row.platformShopifyUpdatedAt != null &&
        row.gadgetShopifyUpdatedAt != null &&
        row.platformShopifyUpdatedAt > row.gadgetShopifyUpdatedAt)
        return "kept_newer";
    if (!ledger.available)
        return "different";
    if (row.onPlatform && row.ledger?.digest && row.platformDigest !== null && row.platformDigest !== row.ledger.digest)
        return "kit_changed";
    if (row.onGadget && row.gadgetUpdatedAt !== null && ledger.importedAt !== null && row.gadgetUpdatedAt > ledger.importedAt)
        return "gadget_changed";
    if (row.conflict)
        return "conflict";
    return "different";
}
const exists = async (db, table) => (await db.query(`select to_regclass($1)::text as t`, [table])).rows[0]?.t != null;
export async function loadLedger(db, app) {
    const redactedShops = new Set();
    const importedAt = new Map();
    try {
        if (await exists(db, "kit.gdpr_requests")) {
            const r = await db.query(`select distinct shop_id from kit.gdpr_requests where topic = 'shop/redact' and status = 'done' and shop_id is not null`);
            for (const x of r.rows)
                redactedShops.add(String(x.shop_id));
        }
        if (!(await exists(db, "kit.export_progress")) || !(await exists(db, "kit.export_row")))
            return { redactedShops, importedAt, available: false, reason: "no export ledger (kit.export_progress / kit.export_row) on this database" };
        const p = await db.query(`select model, (extract(epoch from coalesce(finished_at, updated_at)) * 1000)::bigint::text as ms from kit.export_progress where app = $1`, [app]);
        for (const x of p.rows)
            importedAt.set(x.model, Number(x.ms));
        if (!importedAt.size)
            return { redactedShops, importedAt, available: false, reason: `kit.export_progress has no rows for the App ${JSON.stringify(app)} (is --kit-app right?)` };
        return { redactedShops, importedAt, available: true };
    }
    catch (error) {
        return { redactedShops, importedAt, available: false, reason: `the login cannot read the export ledger (${error.code ?? "error"})` };
    }
}
export async function rowLedger(db, manifest, app, model, ids) {
    const out = new Map();
    for (const id of ids)
        out.set(id, { ledger: null, platformDigest: null, conflict: null });
    if (!ids.length)
        return out;
    const plan = planModel(manifest, model);
    await db.transaction(async (tx) => {
        await tx.query(`set local timezone = 'UTC'; set local datestyle = 'ISO, YMD'; set local intervalstyle = 'postgres'; set local extra_float_digits = 1`);
        const hasConflicts = (await tx.query(`select to_regclass('kit.export_conflict') is not null as p`)).rows[0]?.p === true;
        for (let i = 0; i < ids.length; i += 5000) {
            const chunk = ids.slice(i, i + 5000);
            const l = await tx.query(`select record_id, digest from kit.export_row where app = $1 and model = $2 and record_id = any($3::text[])`, [app, model, chunk]);
            for (const r of l.rows)
                out.get(r.record_id).ledger = { digest: r.digest };
            if (hasConflicts) {
                const c = await tx.query(`select record_id, reason from kit.export_conflict where app = $1 and model = $2 and record_id = any($3::text[])`, [app, model, chunk]);
                for (const r of c.rows)
                    out.get(r.record_id).conflict = r.reason;
            }
            const d = await tx.query(`select t."id"::text as id, ${rowDigest(plan, "t")} as digest from ${quoteIdent(plan.table)} t where t."id"::text = any($1::text[])`, [chunk]);
            for (const r of d.rows)
                out.get(r.id).platformDigest = r.digest;
        }
    });
    return out;
}
export async function verifyLedger(db, manifest, app, model, sameIds) {
    if (!sameIds.length)
        return { ok: false, reason: "no row compared the same, so the digests could not be checked (rows on the Platform only, with no export_row, are still kit_created)", checked: 0 };
    const facts = await rowLedger(db, manifest, app, model, sameIds);
    let checked = 0;
    for (const [, f] of facts) {
        if (!f.ledger?.digest || f.platformDigest === null)
            continue;
        checked++;
        if (f.ledger.digest !== f.platformDigest) {
            return { ok: false, reason: "the ledger's digests do not match the Platform's rows that compare the same (a manifest that drifted from the export's, or the wrong --kit-app)", checked };
        }
    }
    if (!checked)
        return { ok: false, reason: "no row that compared the same has a ledger digest (the export did not write this model for this App)", checked };
    return { ok: true, checked };
}
