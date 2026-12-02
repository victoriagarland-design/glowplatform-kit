import { FIELD_TYPES, SHOPIFY_MANAGED } from "./field-types.js";
import { BUILTIN_FIELDS } from "./convert.js";
export function inventory(apps) {
    const names = Object.keys(apps);
    const counts = {};
    for (const t of [...Object.keys(FIELD_TYPES), SHOPIFY_MANAGED])
        counts[t] = Object.fromEntries(names.map((a) => [a, 0]));
    for (const [app, files] of Object.entries(apps)) {
        for (const f of files) {
            for (const def of Object.values(f.schema.fields)) {
                if (!counts[def.type])
                    counts[def.type] = Object.fromEntries(names.map((a) => [a, 0]));
                counts[def.type][app] += 1;
            }
            counts[SHOPIFY_MANAGED][app] += Object.keys(f.schema.shopify?.fields ?? {}).length;
        }
    }
    const has = (app, model) => (apps[app].some((f) => f.model === model) ? 1 : 0);
    const shop = BUILTIN_FIELDS.Shop;
    const builtins = {
        recordState: Object.fromEntries(names.map((a) => [a, has(a, "shopifyShop")])),
        shop: Object.fromEntries(names.map((a) => [a, has(a, "shopifyShop") * (shop.length - 1)])),
        gdpr: Object.fromEntries(names.map((a) => [a, has(a, "shopifyGdprRequest") * BUILTIN_FIELDS.GdprRequest.length])),
    };
    return { counts, apps: names, builtins, models: Object.fromEntries(names.map((a) => [a, apps[a].length])) };
}
export function inventoryTable(inv) {
    const head = ["Field type", "Status", ...inv.apps, "Becomes"];
    const rows = [];
    for (const [type, info] of Object.entries(FIELD_TYPES)) {
        rows.push([`\`${type}\``, info.status, ...inv.apps.map((a) => String(inv.counts[type][a])), info.storage]);
    }
    rows.push([
        "`shopify.fields` entry",
        "handled",
        ...inv.apps.map((a) => String(inv.counts[SHOPIFY_MANAGED][a])),
        "typed from the introspected Gadget snapshot (String and money-as-String to `text`, Float to `double precision`, Int to `bigint`, JSON to `jsonb`, enums to `text` with no CHECK, lists of scalars to arrays); a field missing from the snapshot stops the run; relationships become relation metadata",
    ]);
    rows.push(["`RecordState` (Shop `state`)", "handled", ...inv.apps.map((a) => String(inv.builtins.recordState[a])), "`text` NOT NULL, dotted form (`created.installed`); a built-in, not listed in `shopify.fields`"]);
    rows.push([`Shop built-ins (${BUILTIN_FIELDS.Shop.filter((f) => f !== "state").map((f) => `\`${f}\``).join(", ")})`, "handled", ...inv.apps.map((a) => String(inv.builtins.shop[a])), "typed from the snapshot. Access tokens are not stored: the auth module keeps them in its own table"]);
    rows.push([`GdprRequest built-ins (${BUILTIN_FIELDS.GdprRequest.map((f) => `\`${f}\``).join(", ")})`, "handled", ...inv.apps.map((a) => String(inv.builtins.gdpr[a])), "typed from the snapshot"]);
    rows.push(["**Models**", "", ...inv.apps.map((a) => String(inv.models[a])), ""]);
    const line = (cells) => `| ${cells.join(" | ")} |`;
    return [line(head), line(head.map(() => "---")), ...rows.map(line)].join("\n");
}
