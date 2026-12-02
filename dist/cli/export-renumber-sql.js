import path from "node:path";
import { pathToFileURL } from "node:url";
import { renumberChildren, renumberSql } from "../export/renumber-sql.js";
const USAGE = "usage: glow-kit export renumber-sql --manifest <manifest.ts> --model <model>";
export async function renumberSqlCommand(args) {
    const flags = new Map();
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--manifest" || a === "--model")
            flags.set(a, args[++i] ?? "");
        else {
            process.stderr.write(`export renumber-sql: unknown option ${a}\n${USAGE}\n`);
            return 2;
        }
    }
    const manifestPath = flags.get("--manifest");
    const model = flags.get("--model");
    if (!manifestPath || !model) {
        process.stderr.write(`export renumber-sql: needs --manifest and --model\n${USAGE}\n`);
        return 2;
    }
    const mod = (await import(pathToFileURL(path.resolve(manifestPath)).href));
    const manifest = mod.manifest ?? mod.default;
    if (!manifest?.models) {
        process.stderr.write(`export renumber-sql: ${manifestPath} exports no port-schema manifest\n`);
        return 2;
    }
    if (!manifest.models[model]) {
        process.stderr.write(`export renumber-sql: ${JSON.stringify(model.slice(0, 60))} is not a model of the manifest\n`);
        return 2;
    }
    const children = renumberChildren(manifest, model);
    process.stdout.write(`-- ${model}: moves the Kit's own record off :old_id, with ${children.length ? children.map((c) => `${c.model}.${c.column}`).join(", ") : "no child columns"}.\n` +
        `-- Run in psql with -v app=<app> -v old_id=<id>. It does nothing unless :old_id is an open id_collision the export never wrote.\n` +
        renumberSql(manifest, model));
    return 0;
}
