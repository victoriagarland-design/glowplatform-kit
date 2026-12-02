import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createDatabase, oneOffEnv } from "../db/database.js";
import { loadAppModule, pickAdapter } from "../runtime/start.js";
import { customerHashKeys } from "../gdpr/customer-hash.js";
import { resolveRedaction } from "../gdpr/map.js";
import { webhookSecrets } from "../webhooks/headers.js";
import { releaseOf } from "../config/env.js";
import { redactLogger } from "../app/request-log.js";
import { LocalFileStore } from "../adapters/local/file-store.js";
import { CREDITS_BASIS, estimateCredits, ExportBusyError, GadgetInternalSource, runExport } from "../export/index.js";
const USAGE = `export: usage:
  glow-kit export --app <gadget-app> --manifest <manifest.ts> [--key-stdin] [--kit-app <id>] [--models a,b]
                  [--gadget-env development] [--confirm-env <the same name, when it is not development>]
                  [--files app|local:<dir>|none] [--orphans fail|skip] [--count-only]
                  [--max-rows 150000] [--max-requests 1000] [--page-size 250] [--concurrency 8] [--report <file.json>]
                  [--not-seen-file <file.tsv>] [--app-module <app.ts>]`;
const ENV_NAME = /^[a-z][a-z0-9-]*$/;
async function readStdin() {
    const chunks = [];
    for await (const c of process.stdin)
        chunks.push(c);
    return Buffer.concat(chunks).toString("utf8").trim();
}
function int(v, name, fallback) {
    if (v === undefined)
        return fallback;
    if (!/^\d+$/.test(v))
        throw new Error(`${name} must be a whole number`);
    return Number(v);
}
export async function exportCommand(args) {
    const flags = new Map();
    const bools = new Set();
    const valued = ["--app", "--kit-app", "--manifest", "--gadget-env", "--confirm-env", "--models", "--files", "--orphans", "--max-rows", "--max-requests", "--page-size", "--concurrency", "--report", "--not-seen-file", "--app-module"];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (valued.includes(a))
            flags.set(a, args[++i] ?? "");
        else if (a === "--key-stdin" || a === "--count-only")
            bools.add(a);
        else {
            process.stderr.write(`export: unknown option ${a}\n${USAGE}\n`);
            return 2;
        }
    }
    const gadgetApp = flags.get("--app");
    const manifestPath = flags.get("--manifest");
    if (!gadgetApp || !manifestPath) {
        process.stderr.write(`export: needs --app and --manifest\n${USAGE}\n`);
        return 2;
    }
    const environment = flags.get("--gadget-env") ?? "development";
    if (!ENV_NAME.test(environment)) {
        process.stderr.write(`export: --gadget-env ${JSON.stringify(environment.slice(0, 40))} is not an environment name\n`);
        return 2;
    }
    const confirmed = flags.get("--confirm-env");
    if (environment === "development" ? confirmed !== undefined && confirmed !== "development" : confirmed !== environment) {
        process.stderr.write(environment === "development"
            ? `export: refusing: --confirm-env ${JSON.stringify((confirmed ?? "").slice(0, 40))} names another environment than the one being read (development). Pass --gadget-env too, or drop --confirm-env. Nothing was asked of Gadget.\n`
            : `export: refusing: --gadget-env ${environment} is not development. It reads ${gadgetApp}'s ${environment} data into the database DATABASE_URL names and spends Gadget credits. ` +
                `If that is what you mean, add --confirm-env ${environment} (and --count-only first, to size it). Nothing was asked of Gadget.\n`);
        return 3;
    }
    let maxRows, maxRequests, pageSize, concurrency;
    try {
        maxRows = int(flags.get("--max-rows"), "--max-rows", 150_000);
        maxRequests = int(flags.get("--max-requests"), "--max-requests", 1_000);
        pageSize = int(flags.get("--page-size"), "--page-size", 250);
        concurrency = int(flags.get("--concurrency"), "--concurrency", 8);
    }
    catch (error) {
        process.stderr.write(`export: ${error.message}\n`);
        return 2;
    }
    const orphans = flags.get("--orphans") ?? "fail";
    if (orphans !== "fail" && orphans !== "skip") {
        process.stderr.write(`export: --orphans is fail or skip\n`);
        return 2;
    }
    const poolMax = process.env.DB_POOL_MAX?.trim();
    if (!bools.has("--count-only") && poolMax && /^\d+$/.test(poolMax) && Number(poolMax) < 2) {
        process.stderr.write(`export: DB_POOL_MAX is ${poolMax}; the export needs 2 database connections at once (one holds the run lock): set DB_POOL_MAX to 2 or more\n`);
        return 2;
    }
    const key = bools.has("--key-stdin") ? await readStdin() : (process.env.GADGET_API_KEY ?? "").trim();
    if (!key) {
        process.stderr.write(`export: no Gadget key: set GADGET_API_KEY or pipe it with --key-stdin\n`);
        return 2;
    }
    const mod = (await import(pathToFileURL(path.resolve(manifestPath)).href));
    const manifest = mod.manifest ?? mod.default;
    if (!manifest?.models || !manifest.importOrder) {
        process.stderr.write(`export: ${manifestPath} exports no port-schema manifest\n`);
        return 2;
    }
    const wanted = flags.get("--models")?.split(",").map((s) => s.trim()).filter(Boolean);
    const models = manifest.importOrder.filter((m) => !wanted || wanted.includes(m));
    const source = new GadgetInternalSource({ app: gadgetApp, environment, key });
    const kitApp = flags.get("--kit-app") ?? gadgetApp;
    const reportPath = flags.get("--report");
    const notSeenPath = path.resolve(flags.get("--not-seen-file") ?? (reportPath ? `${reportPath.replace(/\.json$/, "")}.not-seen.tsv` : `glow-kit-export-${kitApp}.not-seen.tsv`));
    let counts = {};
    const countAndCheck = async () => {
        try {
            counts = await source.count(models);
        }
        catch (error) {
            throw new Refused(1, `count failed: ${error.message}`);
        }
        let rows = 0;
        let pages = 0;
        const uncounted = [];
        for (const m of models) {
            const n = counts[m];
            if (n === null || n === undefined)
                uncounted.push(m);
            rows += n ?? pageSize;
            pages += Math.max(1, Math.ceil((n ?? pageSize) / pageSize));
        }
        const estimate = 1 + pages;
        process.stderr.write(`export: ${source.label}: ${models.length} models, ~${rows} rows, ~${estimate} requests (pages of ${pageSize})${uncounted.length ? `; not countable, assumed one page: ${uncounted.join(", ")}` : ""}\n`);
        for (const m of models)
            process.stderr.write(`  ${m}: ${counts[m] ?? "?"}\n`);
        if (rows > maxRows || estimate > maxRequests)
            throw new Refused(3, `refusing: the estimate is above --max-rows ${maxRows} or --max-requests ${maxRequests}`);
    };
    if (bools.has("--count-only")) {
        try {
            await countAndCheck();
        }
        catch (error) {
            if (!(error instanceof Refused))
                throw error;
            process.stderr.write(`export: ${error.message}\n`);
            return error.code;
        }
        return 0;
    }
    const env = oneOffEnv(process.env);
    let redaction;
    const appModule = flags.get("--app-module");
    if (appModule) {
        try {
            const app = await loadAppModule(path.resolve(appModule));
            redaction = resolveRedaction(app.compat?.manifest ?? manifest, app.gdpr ?? {});
        }
        catch (error) {
            process.stderr.write(`export: --app-module: ${error.message}\n`);
            return 2;
        }
    }
    const adapter = pickAdapter(env.GLOW_ADAPTER);
    const ctx = { appId: kitApp, release: releaseOf(env), env };
    const filesFlag = flags.get("--files") ?? "app";
    let store = null;
    if (filesFlag === "app")
        store = adapter.createFileStore(ctx);
    else if (filesFlag.startsWith("local:"))
        store = new LocalFileStore(path.resolve(filesFlag.slice(6)), { baseUrl: env.GLOW_APP_URL, secret: env.KIT_FILES_SECRET ?? "export-local" });
    else if (filesFlag !== "none") {
        process.stderr.write(`export: --files is app, local:<dir> or none\n`);
        return 2;
    }
    const logger = redactLogger(adapter.createLogger(ctx));
    const db = await createDatabase(adapter, ctx, logger);
    const onEvent = (e) => {
        if (e.type === "model-start")
            process.stderr.write(`export: ${e.model}: ${e.done ? "done in this pass" : e.resumed ? "resuming from the saved cursor" : "from the first page"}\n`);
        else if (e.type === "page")
            process.stderr.write(`export: ${e.model} page ${e.page}: ${e.rows} rows (+${e.inserted} new, ${e.updated} changed, ${e.unchanged} unchanged)\n`);
        else if (e.type === "file" && e.status !== "done")
            process.stderr.write(`export: ${e.model} ${e.recordId}.${e.field}: ${e.status}\n`);
        else if (e.type === "model-done")
            process.stderr.write(`export: ${e.model} done: ${e.report.rows} rows read, ${e.report.inserted} new, ${e.report.updated} changed, ${e.report.keptNewer} kept (Kit newer), ${e.report.conflicts} conflicts (${e.report.kitDeleted} deleted in the Kit), ${e.report.redacted} redacted, ${e.report.notSeen ?? "?"} not seen, ${e.report.files.copied} files copied, ${e.report.requests} requests\n`);
    };
    let notSeenWritten = false;
    let notSeenFile = null;
    let notSeenUnlisted = 0;
    const fsCode = (error) => error.code ?? error.message;
    const startNotSeen = (file) => {
        fs.writeFileSync(file, "model\tid\treason\n", { mode: 0o600 });
        fs.chmodSync(file, 0o600);
        return file;
    };
    const openNotSeen = () => {
        try {
            return startNotSeen(notSeenPath);
        }
        catch (error) {
            process.stderr.write(`export: cannot write the not-seen file ${notSeenPath} (${fsCode(error)}); writing it to a private temp directory instead\n`);
        }
        try {
            const file = startNotSeen(path.join(fs.mkdtempSync(path.join(os.tmpdir(), "glow-kit-export-")), path.basename(notSeenPath)));
            process.stderr.write(`export: the not-seen file is ${file}\n`);
            return file;
        }
        catch (error) {
            process.stderr.write(`export: cannot write the not-seen file in the temp directory either (${fsCode(error)})\n`);
            return null;
        }
    };
    const onNotSeen = (model, rows) => {
        if (!notSeenWritten) {
            notSeenFile = openNotSeen();
            notSeenWritten = true;
        }
        if (notSeenFile) {
            try {
                fs.appendFileSync(notSeenFile, rows.map((r) => `${model}\t${r.id}\t${r.reason}\n`).join(""));
                return;
            }
            catch (error) {
                process.stderr.write(`export: cannot add to the not-seen file ${notSeenFile} (${fsCode(error)}); it is incomplete and the report names none\n`);
                notSeenFile = null;
            }
        }
        notSeenUnlisted += rows.length;
    };
    const removeEarlierNotSeen = () => {
        try {
            fs.rmSync(notSeenPath, { force: true });
        }
        catch (error) {
            process.stderr.write(`export: cannot remove the earlier not-seen file ${notSeenPath} (${fsCode(error)}); it is from an earlier run\n`);
        }
    };
    const usage = (fileDownloads = 0) => {
        const requests = Object.values(source.requests()).reduce((a, b) => a + b, 0) + fileDownloads;
        const dbReads = source.dbReads();
        return { requests, dbReads, estimatedCredits: estimateCredits(requests, dbReads), basis: CREDITS_BASIS };
    };
    let report;
    try {
        report = await runExport({
            app: kitApp,
            manifest,
            db,
            source,
            store,
            skipFiles: filesFlag === "none",
            models,
            pageSize,
            orphans,
            maxRows,
            maxRequests: maxRequests - 1,
            fileConcurrency: concurrency,
            onEvent,
            onNotSeen,
            ...(redaction ? { redaction } : {}),
            customerHashKeys: customerHashKeys(webhookSecrets(env)),
            preflight: async () => {
                await countAndCheck();
                removeEarlierNotSeen();
            },
        });
    }
    catch (error) {
        if (error instanceof Refused) {
            process.stderr.write(`export: ${error.message}\n`);
            return error.code;
        }
        process.stderr.write(`export: ${error.message}\nexport: requests made: ${JSON.stringify(source.requests())}; Gadget usage: ${JSON.stringify(usage())}\n`);
        return error instanceof ExportBusyError ? 5 : 1;
    }
    finally {
        await db.end();
    }
    const gadget = usage(report.requests._fileDownloads ?? 0);
    const out = JSON.stringify({ ...report, gadget, counts, totalRequests: gadget.requests, notSeenFile, notSeenUnlisted }, null, 1);
    if (reportPath)
        fs.writeFileSync(reportPath, out + "\n");
    process.stdout.write(out + "\n");
    process.stderr.write(`export: Gadget: ${gadget.requests} requests, ${gadget.dbReads} DB reads, ~${gadget.estimatedCredits} credits (estimate, not reconciled against Gadget's usage dashboard); ${report.conflicts} conflicts (${report.kitDeleted} deleted in the Kit); ${report.redacted} redacted rows skipped; ${report.filesUnscoped} files with no Shop not copied; ${report.notSeen} rows in the Kit not seen in this pass${notSeenFile ? ` (listed in ${notSeenFile})` : ""}\n`);
    if (notSeenUnlisted > 0)
        process.stderr.write(`export: ${notSeenUnlisted} not-seen ids are not listed anywhere: no not-seen file could be written; re-run with --not-seen-file <a writable path> to list them\n`);
    for (const u of report.unappliedRedactions) {
        process.stderr.write(`export: Gadget handled ${u.topic} (shopifyGdprRequest ${u.id}, Shop ${u.shopId ?? "?"} ${u.shopDomain ?? ""}) and the Kit has not applied it: apply it through the Kit before cutover\n`);
    }
    if (!report.complete)
        return 1;
    if (report.unappliedRedactions.length)
        return 6;
    return report.conflicts || report.filesUnscoped ? 4 : 0;
}
class Refused extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = "Refused";
    }
}
