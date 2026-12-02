export const SHOP_TOMBSTONE_KEEP = Object.freeze(["id", "myshopifyDomain", "state", "createdAt", "updatedAt", "installedViaApiKey"]);
export class GdprConfigError extends Error {
    problems;
    constructor(problems) {
        super(`gdpr: the redaction map does not fit the App's models:\n  - ${problems.join("\n  - ")}`);
        this.problems = problems;
        this.name = "GdprConfigError";
    }
}
export function resolveRedaction(manifest, options = {}) {
    const problems = [];
    const map = options.redaction ?? {};
    const models = manifest.models;
    const rootName = manifest.scoping?.root ?? "shopifyShop";
    const fieldOf = (model, field, what) => {
        const m = models[model];
        if (!m)
            return null;
        const direct = m.columns[field];
        if (direct)
            return { key: field, col: direct };
        const rel = m.relations.find((r) => r.kind === "belongsTo" && r.field === field && r.column);
        if (rel && m.columns[rel.column])
            return { key: rel.column, col: m.columns[rel.column] };
        problems.push(`${model}: ${what} names the field ${JSON.stringify(field)}, which the model does not have`);
        return null;
    };
    const idCol = (model) => models[model]?.columns.id?.column ?? "id";
    const ID_TYPES = new Set(["gadgetId", "bigint", "text"]);
    const keyCol = (model, field, what, types) => {
        if (field === undefined)
            return undefined;
        if (typeof field !== "string" || !field) {
            problems.push(`${model}: ${what} must be a field name`);
            return undefined;
        }
        const f = fieldOf(model, field, what);
        if (!f)
            return undefined;
        if (!types.has(f.col.pg))
            problems.push(`${model}: ${what} ${JSON.stringify(field)} is stored as ${f.col.pg}, not one of ${[...types].join(", ")}`);
        return f.col.column;
    };
    for (const [name, entry] of Object.entries(map)) {
        if (!models[name])
            problems.push(`${name}: no such model in the App's manifest`);
        else if (name === rootName)
            problems.push(`${name}: the Shop row itself is not in the map; shop/redact keeps it as a tombstone (see gdpr.shopKeep)`);
        else if (!entry || typeof entry !== "object")
            problems.push(`${name}: the entry must be an object`);
        else {
            const known = new Set(["shop", "shopDomain", "customer", "action", "cascade", "retain"]);
            for (const k of Object.keys(entry))
                if (!known.has(k))
                    problems.push(`${name}: unknown option ${JSON.stringify(k)}`);
            if (entry.customer !== undefined) {
                if (!entry.customer || typeof entry.customer !== "object")
                    problems.push(`${name}: customer must be an object`);
                else
                    for (const k of Object.keys(entry.customer))
                        if (!["id", "orderId", "email", "phone"].includes(k))
                            problems.push(`${name}: unknown customer key ${JSON.stringify(k)}`);
            }
            if (entry.retain !== undefined && (typeof entry.retain !== "string" || !entry.retain.trim()))
                problems.push(`${name}: retain must be the reason, as a non-empty string`);
        }
    }
    const deleteOrder = manifest.redaction?.deleteOrder ?? [];
    const order = deleteOrder.map((e) => e.model).filter((n) => n !== rootName);
    for (const name of Object.keys(map))
        if (models[name] && name !== rootName && !order.includes(name))
            order.push(name);
    const planned = [];
    for (const name of order) {
        const m = models[name];
        const entry = map[name] ?? {};
        const def = deleteOrder.find((e) => e.model === name);
        let shop = null;
        if (entry.shop !== undefined) {
            const c = keyCol(name, entry.shop, "shop", new Set(["gadgetId", "bigint", "text"]));
            if (c)
                shop = { column: c };
        }
        else if (def && "column" in def.by) {
            shop = { column: m.columns[def.by.column]?.column ?? def.by.column };
        }
        else if (def && "via" in def.by) {
            const via = [];
            let ok = true;
            let at = name;
            for (const step of def.by.via) {
                const col = models[at]?.columns[step.column]?.column;
                const target = models[step.model];
                if (!col || !target) {
                    ok = false;
                    break;
                }
                via.push({ column: col, table: target.table, idColumn: idCol(step.model) });
                at = step.model;
            }
            const last = models[at]?.scope;
            if (ok && last && last.scope === "shop")
                shop = { via, column: models[at].columns[last.column]?.column ?? last.column };
            else
                problems.push(`${name}: its Shop path in the manifest does not end at a Shop-owned model`);
        }
        else if (m.scope.scope === "shop") {
            shop = { column: m.columns[m.scope.column]?.column ?? m.scope.column };
        }
        const shopDomain = entry.shopDomain !== undefined
            ? (keyCol(name, entry.shopDomain, "shopDomain", new Set(["text"])) ?? null)
            : def?.alsoMatch?.length
                ? (m.columns[def.alsoMatch[0].column]?.column ?? null)
                : null;
        const customer = {};
        const ck = entry.customer ?? {};
        const cid = keyCol(name, ck.id, "customer.id", ID_TYPES);
        const coid = keyCol(name, ck.orderId, "customer.orderId", ID_TYPES);
        const cem = keyCol(name, ck.email, "customer.email", new Set(["text"]));
        const cph = keyCol(name, ck.phone, "customer.phone", new Set(["text"]));
        if (cid)
            customer.id = cid;
        if (coid)
            customer.orderId = coid;
        if (cem)
            customer.email = cem;
        if (cph)
            customer.phone = cph;
        let action = "delete";
        if (entry.action !== undefined && entry.action !== "delete") {
            const an = entry.action?.anonymise;
            if (!an || typeof an !== "object" || Array.isArray(an) || !Object.keys(an).length) {
                problems.push(`${name}: action must be "delete" or { anonymise: { field: value, ... } } with at least one field`);
            }
            else {
                const sets = [];
                for (const [field, value] of Object.entries(an)) {
                    const f = fieldOf(name, field, "anonymise");
                    if (!f)
                        continue;
                    if (f.key === "id" || f.col.column === shop?.column)
                        problems.push(`${name}: anonymise cannot overwrite ${field} (it identifies the row or its Shop)`);
                    else if (value === null && f.col.notNull)
                        problems.push(`${name}: anonymise sets ${field} to null, but it is NOT NULL`);
                    else if (value !== null && !["string", "number", "boolean"].includes(typeof value))
                        problems.push(`${name}: anonymise value for ${field} must be a string, number, boolean or null`);
                    else if (typeof value === "string" && f.col.pg !== "text")
                        problems.push(`${name}: anonymise gives ${field} a string, but it is stored as ${f.col.pg}`);
                    else if (typeof value === "number" && !["bigint", "doublePrecision"].includes(f.col.pg))
                        problems.push(`${name}: anonymise gives ${field} a number, but it is stored as ${f.col.pg}`);
                    else if (typeof value === "boolean" && f.col.pg !== "boolean")
                        problems.push(`${name}: anonymise gives ${field} a boolean, but it is stored as ${f.col.pg}`);
                    else
                        sets.push([f.col.column, value]);
                }
                action = { anonymise: sets };
                if (hasFile(m))
                    problems.push(`${name}: anonymise keeps the row, and its files with it: a model with a file field needs action "delete"`);
            }
        }
        const cascade = [];
        for (const c of entry.cascade ?? []) {
            if (!c || typeof c !== "object" || !models[c.model]) {
                problems.push(`${name}: cascade names ${JSON.stringify(c?.model)}, which is not a model in the App's manifest`);
                continue;
            }
            if (action !== "delete")
                problems.push(`${name}: cascade needs action "delete" (an anonymised row keeps its children)`);
            const col = keyCol(c.model, c.field, `cascade from ${name}`, ID_TYPES);
            if (!col)
                continue;
            cascade.push({ model: c.model, table: models[c.model].table, idColumn: idCol(c.model), column: col, fileModel: hasFile(models[c.model]), fileColumns: fileColumnsOf(models[c.model]) });
        }
        if (shop === null && entry.retain === undefined && def)
            problems.push(`${name}: no Shop field to delete its rows by`);
        planned.push({
            model: name,
            table: m.table,
            idColumn: idCol(name),
            shop,
            shopDomain,
            customer,
            action,
            cascade,
            retain: entry.retain?.trim() || (def ? null : "kept by the manifest (retained or global); customer keys only"),
            files: hasFile(m),
            fileColumns: fileColumnsOf(m),
        });
    }
    let root = null;
    const r = models[rootName];
    if (r) {
        const domain = r.columns.myshopifyDomain?.column;
        const state = r.columns.state?.column;
        if (!domain)
            problems.push(`${rootName}: the manifest has no myshopifyDomain field`);
        if (!state)
            problems.push(`${rootName}: the manifest has no state field, so the install state cannot be read`);
        const keep = new Set(SHOP_TOMBSTONE_KEEP);
        const extra = options.shopKeep;
        if (extra !== undefined && (!extra || typeof extra !== "object" || Array.isArray(extra)))
            problems.push(`${rootName}: shopKeep must be an object: { field: "why it is kept" }`);
        else
            for (const [field, why] of Object.entries(extra ?? {})) {
                if (!r.columns[field])
                    problems.push(`${rootName}: shopKeep names ${JSON.stringify(field)}, which the model does not have`);
                else if (typeof why !== "string" || !why.trim())
                    problems.push(`${rootName}: shopKeep.${field} must give the reason it is kept, as a non-empty string`);
                else
                    keep.add(field);
            }
        const tombstone = [];
        const kept = [];
        const uncleared = [];
        for (const [field, c] of Object.entries(r.columns)) {
            if (keep.has(field))
                kept.push(c.column);
            else if (c.notNull)
                uncleared.push({ field, column: c.column, pg: c.pg });
            else
                tombstone.push(c.column);
        }
        if (domain && state)
            root = { model: rootName, table: r.table, idColumn: idCol(rootName), domainColumn: domain, stateColumn: state, tombstone, kept, uncleared };
    }
    else if ((options.redaction && Object.keys(options.redaction).length) || options.shopKeep) {
        problems.push(`${rootName}: the manifest has no Shop model`);
    }
    if (problems.length)
        throw new GdprConfigError(problems);
    return { root, models: planned, fileModels: Object.keys(models).sort() };
}
function hasFile(m) {
    return Object.values(m.columns).some((c) => c.file);
}
function fileColumnsOf(m) {
    return Object.values(m.columns)
        .filter((c) => c.file)
        .map((c) => c.column);
}
