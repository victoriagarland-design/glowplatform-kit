import { q } from "./sql.js";
const normalise = (expr) => expr.replace(/"|::text|[()\s]/g, "");
export function shopDomainIndexCheck(schema, pool) {
    const shop = schema.model("shopifyShop");
    const domain = shop?.columns.get("myshopifyDomain");
    if (!shop || !domain)
        return undefined;
    const table = q(shop.table);
    const want = `lower${domain.column}`;
    return async (ctx) => {
        const db = ctx?.db ?? pool;
        const res = await db.query(`select pg_get_expr(i.indexprs, i.indrelid) as expr
         from pg_index i
        where i.indrelid = to_regclass($1)
          and i.indisunique and i.indisvalid and i.indpred is null
          and i.indnatts = 1 and i.indexprs is not null`, [table]);
        return res.rows.some((r) => normalise(r.expr) === want) ? { ok: true } : { ok: false, status: "missing" };
    };
}
