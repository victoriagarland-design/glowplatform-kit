export const UNINSTALL_STAMPS_TABLE = "kit.shop_uninstall_stamps";
async function usable(q, privileges) {
    const { rows } = await q.query(`select case when to_regclass($1) is null then false
                 else (select bool_and(has_table_privilege(to_regclass($1), p)) from unnest($2::text[]) p) end as ok`, [UNINSTALL_STAMPS_TABLE, privileges]);
    return rows[0]?.ok === true;
}
export async function recordUninstallStamp(q, domain, stamp) {
    if (!(await usable(q, ["INSERT", "UPDATE", "SELECT"])))
        return false;
    await q.query(`insert into ${UNINSTALL_STAMPS_TABLE} (shop_domain, token_generation, token_created_at, uninstalled_at) values (lower($1), $2, $3, now())
     on conflict (shop_domain) do update set token_generation = excluded.token_generation, token_created_at = excluded.token_created_at, uninstalled_at = now()
      where excluded.token_generation is not null or ${UNINSTALL_STAMPS_TABLE}.token_generation is null`, [domain, stamp?.generation ?? null, stamp?.createdAt ?? null]);
    return true;
}
export async function readUninstallStamp(q, domain) {
    if (!(await usable(q, ["SELECT"])))
        return undefined;
    const { rows } = await q.query(`select token_generation as g, token_created_at as c from ${UNINSTALL_STAMPS_TABLE} where shop_domain = lower($1)`, [domain]);
    if (!rows[0])
        return undefined;
    return rows[0].g === null || rows[0].c === null ? null : { generation: Number(rows[0].g), createdAt: rows[0].c };
}
