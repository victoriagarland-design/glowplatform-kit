import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { redactLogger } from "../app/request-log.js";
import { releaseOf } from "../config/env.js";
import { createDatabase, oneOffEnv } from "../db/database.js";
import { checkLinks } from "../export/check-links.js";
import { pickAdapter } from "../runtime/start.js";
const USAGE = "usage: glow-kit export check-links --manifest <manifest.ts> --out <file.tsv> [--kit-app <id>] [--models a,b] [--limit 1000]";
export async function checkLinksCommand(args) {
    const flags = new Map();
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (["--manifest", "--out", "--kit-app", "--models", "--limit"].includes(a))
            flags.set(a, args[++i] ?? "");
        else {
            process.stderr.write(`export check-links: unknown option ${a}\n${USAGE}\n`);
            return 2;
        }
    }
    const manifestPath = flags.get("--manifest");
    const out = flags.get("--out");
    if (!manifestPath || !out) {
        process.stderr.write(`export check-links: needs --manifest and --out\n${USAGE}\n`);
        return 2;
    }
    const limitText = flags.get("--limit") ?? "1000";
    if (!/^[1-9]\d{0,6}$/.test(limitText)) {
        process.stderr.write(`export check-links: --limit is a whole number from 1\n`);
        return 2;
    }
    const mod = (await import(pathToFileURL(path.resolve(manifestPath)).href));
    const manifest = mod.manifest ?? mod.default;
    if (!manifest?.models) {
        process.stderr.write(`export check-links: ${manifestPath} exports no port-schema manifest\n`);
        return 2;
    }
    const models = flags.get("--models")?.split(",").map((s) => s.trim()).filter(Boolean);
    const unknown = models?.filter((m) => !manifest.models[m]) ?? [];
    if (unknown.length) {
        process.stderr.write(`export check-links: --models names ${unknown.join(", ")}, not in the manifest\n`);
        return 2;
    }
    const env = oneOffEnv(process.env);
    const adapter = pickAdapter(env.GLOW_ADAPTER);
    const ctx = { appId: flags.get("--kit-app") ?? "export-check-links", release: releaseOf(env), env };
    const db = await createDatabase(adapter, ctx, redactLogger(adapter.createLogger(ctx)));
    try {
        const limit = Number(limitText);
        const links = await checkLinks(db, manifest, { ...(models ? { models } : {}), limit });
        fs.writeFileSync(out, "model\tid\tfield\tparent_model\tparent_id\tshop_id\tparent_shop_id\n", { mode: 0o600 });
        fs.chmodSync(out, 0o600);
        fs.appendFileSync(out, links.map((l) => [l.model, l.recordId, l.field, l.parentModel, l.parentId, l.shopId, l.parentShopId].join("\t") + "\n").join(""));
        const counts = new Map();
        for (const l of links)
            counts.set(`${l.model}.${l.field} -> ${l.parentModel}`, (counts.get(`${l.model}.${l.field} -> ${l.parentModel}`) ?? 0) + 1);
        for (const [k, n] of counts)
            process.stdout.write(`${k}: ${n} cross-Shop link(s)${n >= limit ? ` (capped at --limit ${limit})` : ""}\n`);
        process.stdout.write(links.length ? `export check-links: ${links.length} cross-Shop link(s), listed in ${out}\n` : `export check-links: none found\n`);
        return links.length ? 4 : 0;
    }
    finally {
        await db.end();
    }
}
