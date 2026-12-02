import { JOBS_SCHEMA } from "./migrate.js";
const IDENT = /^[a-z_][a-z0-9_]*$/;
async function jobTable(db, schema) {
    if (!IDENT.test(schema))
        throw new Error(`jobs schema ${JSON.stringify(schema)} is not a plain identifier`);
    const { rows } = await db.query(`select to_regclass($1)::text as t`, [`${schema}.job`]);
    return rows[0]?.t ? `${schema}.job` : null;
}
export async function cancelShopJobs(db, shopId, schema = JOBS_SCHEMA) {
    const table = await jobTable(db, schema);
    if (!table)
        return 0;
    const res = await db.query(`update ${table} set state = 'cancelled', completed_on = ${schema}.job_now()
      where data->'shop'->>'shopId' = $1 and state in ('created', 'retry')`, [shopId]);
    return res.rowCount ?? 0;
}
export async function deleteShopJobs(db, shopId, schema = JOBS_SCHEMA) {
    const table = await jobTable(db, schema);
    if (!table)
        return 0;
    const res = await db.query(`delete from ${table} where data->'shop'->>'shopId' = $1`, [shopId]);
    return res.rowCount ?? 0;
}
