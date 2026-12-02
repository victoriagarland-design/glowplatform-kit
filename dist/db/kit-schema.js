export const KIT_SCHEMA_LOCK = `select pg_advisory_xact_lock(hashtext('glow-kit:kit-schema'))`;
export const CATALOG_RACE = new Set(["23505", "42P07", "42P06", "42710"]);
export async function applyKitSchema(db, ddl, present) {
    const once = () => db.transaction(async (tx) => {
        await tx.query(KIT_SCHEMA_LOCK);
        if (present && (await present(tx)))
            return;
        await tx.query(ddl);
    });
    try {
        await once();
    }
    catch (err) {
        if (!CATALOG_RACE.has(err?.code ?? ""))
            throw err;
        await once();
    }
}
export async function ensureKitSchema(db, presentSql, ddl) {
    const isPresent = async (q) => (await q.query(presentSql)).rows[0]?.present === true;
    if (await isPresent(db))
        return;
    await applyKitSchema(db, ddl, isPresent);
}
