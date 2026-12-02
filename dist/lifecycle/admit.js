import { q } from "../compat/sql.js";
import { COMPLIANCE_TOPICS } from "../webhooks/types.js";
import { readInstallState } from "./state.js";
const UNINSTALLED_TOPIC = "app/uninstalled";
export function installStateAdmit(schema) {
    const model = schema.model("shopifyShop");
    const domain = model?.columns.get("myshopifyDomain")?.column;
    const state = model?.columns.get("state")?.column;
    if (!model || !domain || !state)
        return undefined;
    const rowSql = `select ${q(state)} as state from ${q(model.table)} where lower(${q(domain)}) = $1 limit 1`;
    return async (db, topic, shopDomain) => {
        const t = topic.toLowerCase();
        if (t === UNINSTALLED_TOPIC || COMPLIANCE_TOPICS.includes(t))
            return true;
        const d = shopDomain.toLowerCase();
        const { rows } = await db.query(rowSql, [d]);
        if (rows[0])
            return readInstallState(rows[0].state) !== "uninstalled";
        const table = await db.query(`select to_regclass('kit.gdpr_requests')::text as t`);
        if (!table.rows[0]?.t)
            return true;
        const purged = await db.query(`select 1 from kit.gdpr_requests where topic = 'shop/redact' and status = 'done' and shop_domain = $1 limit 1`, [d]);
        return purged.rows.length === 0;
    };
}
export function shopJobGate(schema) {
    const model = schema.model("shopifyShop");
    const state = model?.columns.get("state")?.column;
    if (!model || !state)
        return undefined;
    const id = model.columns.get("id")?.column ?? "id";
    const rowSql = `select ${q(state)} as state from ${q(model.table)} where ${q(id)} = $1 limit 1`;
    return async (db, shopId) => {
        const { rows } = await db.query(rowSql, [shopId]);
        return rows[0] ? readInstallState(rows[0].state) : "none";
    };
}
