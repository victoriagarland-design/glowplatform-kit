import path from "node:path";
import { buildBundle } from "../build/index.js";
export async function buildCommand(args) {
    let entry;
    let outDir;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--out")
            outDir = args[++i];
        else if (a.startsWith("--out="))
            outDir = a.slice("--out=".length);
        else if (a.startsWith("-")) {
            process.stderr.write(`build: unknown option ${a}\n`);
            return 2;
        }
        else if (entry === undefined)
            entry = a;
        else {
            process.stderr.write(`build: one App module only (got ${entry} and ${a})\n`);
            return 2;
        }
    }
    try {
        const r = await buildBundle({ entry, outDir });
        const rel = path.relative(process.cwd(), r.bundle);
        process.stdout.write(`build: ${rel} (${(r.bytes / 1024 / 1024).toFixed(1)} MB) from ${r.record.entry}: ${r.actions} action file(s), ${r.routes} route file(s), ` +
            `${r.files.app} App file(s) and ${r.files.other} others bundled, in ${r.ms} ms over ${r.passes} pass(es)\n`);
        for (const e of r.record.external)
            process.stdout.write(`build: left out ${e.name}: ${e.why}\n`);
        return 0;
    }
    catch (error) {
        process.stderr.write(`build: ${error.message}\n`);
        return 1;
    }
}
