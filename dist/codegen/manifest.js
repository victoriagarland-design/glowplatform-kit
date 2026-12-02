import { PortSchemaError } from "./convert.js";
import { exportName } from "./emit-schema.js";
export function dependencyOrder(models) {
    const names = new Set(models.map((m) => m.name));
    const deps = new Map();
    for (const m of models) {
        const set = new Set();
        for (const c of m.columns)
            if (c.references?.foreignKey && c.references.model !== m.name && names.has(c.references.model))
                set.add(c.references.model);
        deps.set(m.name, set);
    }
    const order = [];
    const remaining = new Set([...names].sort());
    while (remaining.size) {
        const ready = [...remaining].filter((n) => [...deps.get(n)].every((d) => !remaining.has(d)));
        if (ready.length === 0) {
            throw new PortSchemaError(`belongsTo cycle between ${[...remaining].join(", ")}: break it by hand (make one side's foreign key optional) before porting`);
        }
        for (const n of ready) {
            order.push(n);
            remaining.delete(n);
        }
    }
    return order;
}
export const DEFAULT_RETAIN = {
    shopifyShop: "Gadget's install record: the Apps keep it so the Shop still reads as uninstalled; it holds the shop's contact details, so decide before cutover whether the Kit deletes it",
    shopifyAppSubscription: "billing history, kept by the Apps",
    shopifyGdprRequest: "the record of the redaction request itself",
};
export function buildManifest(app, models, retain = Object.keys(DEFAULT_RETAIN)) {
    const importOrder = dependencyOrder(models);
    const byName = new Map(models.map((m) => [m.name, m]));
    const out = {
        generatedFrom: { app, models: models.length },
        tokens: "Shopify access tokens are not columns: the auth module keeps them in its own encrypted table, so App code cannot select them.",
        models: {},
        scoping: { root: "shopifyShop", shopOwned: [], via: [], global: [] },
        redaction: { deleteOrder: [], filePrefixes: [], retained: [] },
        importOrder,
    };
    for (const m of [...models].sort((a, b) => a.name.localeCompare(b.name))) {
        const columns = {};
        for (const c of m.columns) {
            columns[c.key] = {
                column: c.column,
                gadgetType: c.gadgetType,
                pg: c.pg,
                notNull: c.notNull,
                ...(c.required ? { required: true } : {}),
                ...(c.enumOptions ? { enumOptions: c.enumOptions } : {}),
                ...(c.enumValues ? { enumValues: c.enumValues } : {}),
                ...(c.unique ? { unique: c.unique.scopeByKey ? { scopeByKey: c.unique.scopeByKey } : true } : {}),
                ...(c.references ? { references: c.references.model } : {}),
                ...(c.flags.encrypted ? { encrypted: true } : {}),
                ...(c.flags.richText ? { richText: true } : {}),
                ...(c.flags.file ? { file: true } : {}),
                ...(c.flags.file?.allowPublicAccess ? { allowPublicAccess: true } : {}),
                ...(c.flags.email ? { email: true } : {}),
                ...(c.default !== undefined ? { default: c.default } : {}),
                ...(c.flags.validations ? { validations: c.flags.validations } : {}),
                ...(c.flags.filterIndex === false ? { filterable: false } : {}),
                ...(c.flags.searchIndex === false ? { searchable: false } : {}),
                ...(c.origin === "snapshot" ? { shopify: true } : {}),
            };
        }
        out.models[m.name] = { table: m.table, export: exportName(m.name), shopify: !!m.shopify, externalId: m.externalId, ...(m.searchIndex === false ? { search: false } : {}), scope: m.scope, columns, relations: m.relations };
        if (m.scope.scope === "shop")
            out.scoping.shopOwned.push(m.name);
        else if (m.scope.scope === "via")
            out.scoping.via.push(m.name);
        else if (m.scope.scope === "global")
            out.scoping.global.push({ model: m.name, reason: m.scope.reason });
    }
    const retained = new Set(retain);
    const deletable = new Set([...out.scoping.shopOwned, ...out.scoping.via].filter((n) => !retained.has(n)));
    const deleteOrder = importOrder.filter((n) => deletable.has(n)).reverse();
    for (const name of deleteOrder) {
        const m = byName.get(name);
        const entry = {
            model: name,
            table: m.table,
            by: m.scope.scope === "shop" ? { column: m.scope.column } : { via: m.scope.path.map((p) => ({ column: p.column, model: p.model })) },
        };
        const domain = m.columns.find((c) => c.field === "shopDomain" && c.pg === "text");
        if (domain)
            entry.alsoMatch = [{ column: domain.key, match: "lowerCaseEquals" }];
        out.redaction.deleteOrder.push(entry);
        for (const c of m.columns) {
            if (c.flags.file)
                out.redaction.filePrefixes.push({ model: name, field: c.field, prefix: `${c.flags.file.allowPublicAccess ? "public/" : ""}${name}/{shopId}/` });
        }
    }
    const root = byName.get(out.scoping.root);
    if (root && !retained.has(root.name))
        out.redaction.deleteOrder.push({ model: root.name, table: root.table, by: { column: "id" }, note: "the Shop row itself, last" });
    out.redaction.retained = [
        ...out.scoping.global.map((g) => ({ model: g.model, reason: g.reason })),
        ...[...retained].filter((n) => byName.has(n)).sort().map((n) => ({ model: n, reason: DEFAULT_RETAIN[n] ?? "kept by the App's choice" })),
    ];
    return out;
}
