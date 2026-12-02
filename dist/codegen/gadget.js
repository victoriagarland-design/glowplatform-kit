import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
const EXPORT = /export\s+const\s+schema\b[^=]*=\s*/;
export function parseGadgetSchema(source, file = "schema.gadget.ts") {
    const match = EXPORT.exec(source);
    if (!match)
        throw new Error(`${file}: no \`export const schema = { ... }\``);
    let body = source.slice(match.index + match[0].length).trim();
    body = body.replace(/;\s*$/, "");
    let json;
    try {
        json = vm.runInNewContext(`JSON.stringify((${body}))`, Object.create(null), { timeout: 1000, microtaskMode: "afterEvaluate", filename: file });
    }
    catch (error) {
        throw new Error(`${file}: the schema is not a plain object literal (${error.message})`);
    }
    if (typeof json !== "string")
        throw new Error(`${file}: the schema is not a plain object literal`);
    const schema = JSON.parse(json);
    if (!schema || typeof schema !== "object" || typeof schema.fields !== "object" || typeof schema.storageKey !== "string") {
        throw new Error(`${file}: not a Gadget model schema (needs storageKey and fields)`);
    }
    return schema;
}
export function loadGadgetModels(modelsDir) {
    if (!fs.existsSync(modelsDir))
        throw new Error(`no Gadget models directory at ${modelsDir}`);
    const out = [];
    for (const entry of fs.readdirSync(modelsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
        if (!entry.isDirectory())
            continue;
        const file = path.join(modelsDir, entry.name, "schema.gadget.ts");
        if (!fs.existsSync(file))
            continue;
        out.push({ model: entry.name, file, schema: parseGadgetSchema(fs.readFileSync(file, "utf8"), file) });
    }
    return out;
}
