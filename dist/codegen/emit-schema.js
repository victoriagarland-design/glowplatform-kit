import { pgName, upperFirst } from "./naming.js";
const IMPORT_NAMES = new Set([
    "sql", "pgTable", "customType", "text", "boolean", "bigint", "doublePrecision", "timestamp", "date", "jsonb",
    "index", "uniqueIndex", "foreignKey", "check", "gadgetId", "generatedId", "schema", "StoredFile",
]);
export function exportName(model) {
    return IMPORT_NAMES.has(model) ? `${model}Table` : model;
}
const lit = (v) => JSON.stringify(v);
const oneLine = (v) => v.replace(/\s+/g, " ").replace(/\*\//g, "* /");
const sqlString = (v) => `'${v.replace(/'/g, "''")}'`;
function builder(m, c) {
    let expr;
    switch (c.pg) {
        case "gadgetId":
            expr = c.field === "id" && !m.externalId ? `generatedId("id")` : `gadgetId(${lit(c.column)})`;
            break;
        case "text":
            expr = `text(${lit(c.column)})`;
            if (c.enumOptions)
                expr += `.$type<${[...c.enumOptions.map(lit), ...(c.enumCheck ? [] : ["(string & {})"])].join(" | ") || "string"}>()`;
            break;
        case "bigint":
            expr = `bigint(${lit(c.column)}, { mode: "number" })`;
            break;
        case "doublePrecision":
            expr = `doublePrecision(${lit(c.column)})`;
            break;
        case "boolean":
            expr = `boolean(${lit(c.column)})`;
            break;
        case "timestamptz":
            expr = `timestamp(${lit(c.column)}, { withTimezone: true, mode: "date" })`;
            break;
        case "date":
            expr = `date(${lit(c.column)}, { mode: "string" })`;
            break;
        case "jsonb":
            expr = `jsonb(${lit(c.column)})`;
            if (c.tsType)
                expr += `.$type<${c.tsType}>()`;
            break;
        case "textArray":
            expr = `text(${lit(c.column)}).array()`;
            if (c.enumOptions?.length)
                expr += `.$type<(${c.enumOptions.map(lit).join(" | ")})[]>()`;
            break;
    }
    if (c.field === "id")
        expr += ".primaryKey()";
    if (c.notNull && c.field !== "id")
        expr += ".notNull()";
    if (c.default === "now" && c.pg === "timestamptz")
        expr += ".defaultNow()";
    else if (c.default !== undefined)
        expr += `.default(${lit(c.default)})`;
    if (c.field === "updatedAt")
        expr += ".$onUpdate(() => new Date())";
    return expr;
}
function comment(c) {
    const notes = [];
    if (["email", "url", "color", "richText", "encryptedString", "file", "roleList", "belongsTo"].includes(c.gadgetType))
        notes.push(c.gadgetType);
    if (c.flags.encrypted)
        notes.push("encrypted: ciphertext, kept as exported");
    if (c.flags.richText)
        notes.push("markdown source");
    if (c.gadgetType === "recordState")
        notes.push("RecordState, dotted: created.installed");
    return notes.length ? ` // ${notes.join("; ")}` : "";
}
export function emitModel(m) {
    const t = m.table;
    const lines = [];
    const extra = [];
    for (const c of m.columns) {
        lines.push(`    ${c.key}: ${builder(m, c)},${comment(c)}`);
        if (c.references) {
            extra.push(`    index(${lit(pgName(`${t}_${c.column}_idx`))}).on(t.${c.key}),`);
            if (c.references.omitted !== undefined)
                extra.push(`    // No foreign key on ${c.key}: ${oneLine(c.references.omitted)} (port-schema.json).`);
            if (c.references.foreignKey) {
                extra.push(`    foreignKey({ name: ${lit(pgName(`${t}_${c.column}_fk`))}, columns: [t.${c.key}], foreignColumns: [${exportName(c.references.model)}.id] }),`);
            }
        }
        if (c.unique) {
            const cols = c.unique.scopeByKey ? `t.${c.unique.scopeByKey}, t.${c.key}` : `t.${c.key}`;
            const suffix = c.unique.scopeByKey ? "scoped_key" : "key";
            extra.push(`    uniqueIndex(${lit(pgName(`${t}_${c.column}_${suffix}`))}).on(${cols}),`);
        }
        if (c.enumOptions && c.enumCheck) {
            const list = c.enumOptions.map(sqlString).join(", ");
            const expr = c.pg === "textArray" ? `\${t.${c.key}} <@ ARRAY[${list}]::text[]` : `\${t.${c.key}} in (${list})`;
            extra.push(`    check(${lit(pgName(`${t}_${c.column}_check`))}, sql\`${expr}\`),`);
        }
    }
    const domain = shopDomainColumn(m);
    if (domain) {
        extra.push(`    uniqueIndex(${lit(pgName(`${t}_${domain.column}_lower_key`))}).on(sql\`lower(\${t.${domain.key}})\`),`);
    }
    const doc = m.comment ? `/** ${m.comment.replace(/\*\//g, "*\\/")} */\n` : "";
    const typeName = upperFirst(m.name);
    return [
        `${doc}export const ${exportName(m.name)} = pgTable(`,
        `  ${lit(t)},`,
        `  {`,
        ...lines,
        `  },`,
        extra.length ? `  (t) => [\n${extra.join("\n")}\n  ],` : "",
        `);`,
        `export type ${typeName} = typeof ${exportName(m.name)}.$inferSelect;`,
        `export type New${typeName} = typeof ${exportName(m.name)}.$inferInsert;`,
    ]
        .filter((l) => l !== "")
        .join("\n");
}
function shopDomainColumn(m) {
    return m.name === "shopifyShop" ? m.columns.find((c) => c.key === "myshopifyDomain") : undefined;
}
export function emitSchema(app, models, importOrder) {
    const byName = new Map(models.map((m) => [m.name, m]));
    const ordered = importOrder.map((n) => byName.get(n));
    const usesFile = models.some((m) => m.columns.some((c) => c.flags.file));
    const used = new Set(["pgTable", "customType", "timestamp", "index", "foreignKey"]);
    for (const m of models) {
        for (const c of m.columns) {
            if (c.pg === "text" || c.pg === "textArray")
                used.add("text");
            if (c.pg === "bigint")
                used.add("bigint");
            if (c.pg === "doublePrecision")
                used.add("doublePrecision");
            if (c.pg === "boolean")
                used.add("boolean");
            if (c.pg === "date")
                used.add("date");
            if (c.pg === "jsonb")
                used.add("jsonb");
            if (c.unique)
                used.add("uniqueIndex");
            if (c.enumOptions && c.enumCheck)
                used.add("check");
        }
    }
    if (models.some(shopDomainColumn))
        used.add("uniqueIndex");
    const needsSql = models.some((m) => shopDomainColumn(m) || m.columns.some((c) => c.enumOptions && c.enumCheck));
    const imports = [...used].sort();
    const out = [
        `// Generated by \`glow-kit port-schema\` from ${app}'s Gadget models (api/models/*/schema.gadget.ts).`,
        `// It runs once: from here on this file belongs to ${app}. Change it by hand and write each change`,
        `// as a migration with \`drizzle-kit generate\` (never \`push\`); expand first, contract later.`,
        ``,
        ...(needsSql ? [`import { sql } from "drizzle-orm";`] : []),
        `import {\n${imports.map((i) => `  ${i},`).join("\n")}\n} from "drizzle-orm/pg-core";`,
        ``,
        `// Gadget record ids are numeric strings. They are bigint in Postgres and strings in TypeScript.`,
        `const gadgetId = customType<{ data: string; driverData: string }>({ dataType: () => "bigint" });`,
        `// Ids Gadget assigned itself. They accept explicit values, so an import keeps every id;`,
        `// after an import, move each sequence past the largest id (see the README).`,
        `const generatedId = customType<{ data: string; driverData: string }>({ dataType: () => "bigint generated by default as identity" });`,
        ``,
        ...(usesFile
            ? [
                `/** What a Gadget \`file\` field holds. \`key\` is the FileStore key: <model>/<shopId>/<recordId>/<uuid>-<filename>. */`,
                `export interface StoredFile {\n  key: string;\n  fileName: string;\n  mimeType: string;\n  size?: number;\n}`,
                ``,
            ]
            : []),
        ordered.map(emitModel).join("\n\n"),
        ``,
        `/** Every table by Gadget model name, for \`drizzle(pool, { schema })\`. */`,
        `export const schema = {\n${[...models].sort((a, b) => a.name.localeCompare(b.name)).map((m) => `  ${m.name}: ${exportName(m.name)},`).join("\n")}\n};`,
        ``,
    ];
    return out.join("\n");
}
