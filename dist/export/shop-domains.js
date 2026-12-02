import { shopRootOf } from "./redaction.js";
import { ExportPlanError, quoteIdent as q } from "./rows.js";
const stateText = (v) => (v === null || v === undefined ? "unknown" : typeof v === "string" ? v : JSON.stringify(v));
export async function refuseDuplicateShopDomains(db, source, manifest, models) {
    const rootName = Object.keys(manifest.models).find((m) => manifest.models[m].scope.scope === "root");
    if (!rootName || !models.includes(rootName))
        return;
    const root = await shopRootOf(db, manifest);
    if (!root?.domain)
        return;
    const columns = manifest.models[rootName].columns;
    const stateKey = Object.keys(columns).find((k) => columns[k].gadgetType === "recordState");
    const byDomain = new Map();
    const claim = (domain, c) => {
        if (typeof domain !== "string" || !domain)
            return;
        const key = domain.toLowerCase();
        const ids = byDomain.get(key) ?? new Map();
        if (!ids.has(c.id))
            ids.set(c.id, c);
        byDomain.set(key, ids);
    };
    const inGadget = new Set();
    let after = null;
    for (;;) {
        const page = await source.listPage(rootName, { first: 250, after, select: ["id", "myshopifyDomain", ...(stateKey ? [stateKey] : [])] });
        for (const row of page.rows) {
            const id = String(row.id);
            inGadget.add(id);
            claim(row.myshopifyDomain, { id, where: "Gadget", state: stateText(stateKey ? row[stateKey] : undefined) });
        }
        if (!page.hasNextPage || !page.endCursor)
            break;
        after = page.endCursor;
    }
    const kit = await db.query(`select ${q(root.id)}::text as id, ${q(root.domain)} as domain, ${root.state ? q(root.state) : "null"} as state from ${q(root.table)}`);
    for (const row of kit.rows)
        if (!inGadget.has(row.id))
            claim(row.domain, { id: row.id, where: "the Kit", state: stateText(row.state) });
    const shared = [...byDomain].filter(([, ids]) => ids.size > 1);
    if (!shared.length)
        return;
    const lines = shared.map(([domain, ids]) => `  ${domain}: ${[...ids.values()].map((c) => `${rootName} ${c.id} in ${c.where} (state ${c.state})`).join("; ")}`);
    throw new ExportPlanError(`refused before writing anything: ${shared.length} myshopify domain${shared.length > 1 ? "s are" : " is"} held by more than one Shop once lower-cased, ` +
        `and the Kit's unique index on lower(${root.domain}) admits one Shop per domain:\n${lines.join("\n")}\n` +
        `Keep the installed Shop and remove the other row (in Gadget for a Gadget row, in the Kit for a Kit row), then run the export again. ` +
        `See the Kit README, "Shops that share a domain".`);
}
