import { quoteIdent as q } from "./rows.js";
export function shopExpr(manifest, model, alias) {
    const m = manifest.models[model];
    if (!m)
        return null;
    const scope = m.scope;
    const colOf = (mm, key) => {
        const c = manifest.models[mm]?.columns[key]?.column;
        if (!c)
            throw new Error(`${mm}: the scope rule names ${key}, which the manifest does not have`);
        return c;
    };
    if (scope.scope === "global")
        return null;
    if (scope.scope === "root")
        return `${alias}."id"::text`;
    if (scope.scope === "shop")
        return `${alias}.${q(colOf(model, scope.column))}::text`;
    let expr = `${alias}.${q(colOf(model, scope.path[0].column))}`;
    for (let i = 1; i < scope.path.length; i++) {
        const from = scope.path[i - 1].model;
        const t = manifest.models[from]?.table;
        if (!t)
            throw new Error(`${model}: the scope path names ${from}, which the manifest does not have`);
        expr = `(select s${i}.${q(colOf(from, scope.path[i].column))} from ${q(t)} s${i} where s${i}."id" = ${expr})`;
    }
    return `${expr}::text`;
}
export async function checkLinks(db, manifest, opts = {}) {
    const out = [];
    const limit = opts.limit ?? 1000;
    for (const [model, m] of Object.entries(manifest.models)) {
        if (opts.models && !opts.models.includes(model))
            continue;
        const childShop = shopExpr(manifest, model, "c");
        if (!childShop)
            continue;
        for (const [field, col] of Object.entries(m.columns)) {
            const parentModel = col.references;
            if (col.gadgetType !== "belongsTo" || !parentModel)
                continue;
            const parent = manifest.models[parentModel];
            const parentShop = shopExpr(manifest, parentModel, "p");
            if (!parent || !parentShop)
                continue;
            const res = await db.query(`select c."id"::text as id, c.${q(col.column)}::text as parent_id, ${childShop} as shop, ${parentShop} as parent_shop
           from ${q(m.table)} c join ${q(parent.table)} p on p."id" = c.${q(col.column)}
          where ${childShop} is not null and ${parentShop} is not null and ${childShop} <> ${parentShop}
          order by c."id" limit ${Number(limit)}`);
            for (const r of res.rows)
                out.push({ model, recordId: r.id, field, parentModel, parentId: r.parent_id, shopId: r.shop, parentShopId: r.parent_shop });
        }
    }
    return out;
}
