import fs from "node:fs";
import path from "node:path";
import { checkTypes, DEFAULT_SKIP, diffSnapshots, fillFromDonor, introspectApp, loadGadgetModels, PORT_SCHEMA_CONFIG, portSchema, portSchemaFromDir, PortSchemaError, readPortSchemaConfig } from "../codegen/index.js";
import { checkPortability, formatViolations } from "../portability/index.js";
import { createDatabase, oneOffEnv } from "../db/database.js";
import { Jobs } from "../jobs/jobs.js";
import { migrateJobs } from "../jobs/migrate.js";
import { isPlatformAppId, isPlatformAppTopic, platformTopicShape, resolveWebhooks, SHOPIFY_CONFIG_ENVS } from "../webhooks/declare.js";
import { foreignConfigTopics, generateShopifyConfig, SHOPIFY_CONFIG_FILES } from "../webhooks/generate.js";
import { configPubsubTopics, unifiedDiff } from "../webhooks/toml.js";
import { replayWebhook, replayWebhooks, BULK_REPLAY_LIMIT, BULK_REPLAY_MAX } from "../webhooks/replay.js";
import { formatStrayFiles, listStrayFiles } from "../gdpr/strays.js";
import { formatSweep, sweepOrphanFiles, SWEEP_MIN_AGE_DEFAULT_MS, SWEEP_MIN_AGE_FLOOR_MS } from "../compat/file-sweep.js";
import { Schema } from "../compat/schema.js";
import { appModulePath, loadAppModule, pickAdapter } from "../runtime/start.js";
import { serve } from "../runtime/serve.js";
import { buildCommand } from "./build.js";
import { releaseOf } from "../config/env.js";
import { redactLogger } from "../app/request-log.js";
import { exportCommand } from "./export.js";
import { checkLinksCommand } from "./export-check-links.js";
import { renumberSqlCommand } from "./export-renumber-sql.js";
import { handoverCommand } from "./handover.js";
import { compareCommand } from "./compare.js";
import { redeliverCommand } from "./redeliver.js";
import { jobsCommand } from "./jobs.js";
import { runSeed, SeedRefusedError, seedTarget } from "../seed/run.js";
const USAGE = `usage:
  glow-kit start [app-module]        start the App (GLOW_ADAPTER=local|gcp, PORT, DATABASE_URL, GLOW_RELEASE, JOBS_MODE)
  glow-kit worker [app-module]       run the App's jobs with no HTTP server (a Cloud Run worker pool)
  glow-kit build [app-module] [--out <dir>]
                                     compile and bundle the App's server (its module, every action and route file, the Kit and its
                                     dependencies) into <dir>/server.mjs (default .glow-kit/), with a build record; start and worker then
                                     run the bundle while it is fresh, and from source otherwise (README, "Bundled start")
  glow-kit migrate-jobs [app-module] install or upgrade the jobs schema; run as the schema owner (DB_ROLE=a_<id>_rw)
  glow-kit seed [app-module]        run the App's defineApp({ seed }) hook in one transaction, only in a Dev Environment
                                     (GLOW_DEV_ENVIRONMENT); prints one JSON line: {"seed":"ran"} or {"seed":"none"} (exit 0),
                                     {"seed":"failed"} (exit 1), {"seed":"refused"} (exit 3, not a Dev Environment)
  glow-kit jobs failed [--queue <name>] [--id <id>[,<id>]] [--limit <n>] [app-module]
                                     list the jobs that ran out of retries (the Kit's webhook jobs excepted: they dead-letter their
                                     inbox row), oldest failure first: id, queue, action, failed at, attempts, error. Tab-separated
  glow-kit jobs retry (--id <id>[,<id>] | --queue <name>) [--limit <n>] [--dry-run] [app-module]
                                     give those failed jobs one more attempt, in the App's own processes; --dry-run lists them and
                                     changes nothing. --queue is pg-boss's name (app.default) or the Gadget queue's (default);
                                     --limit default 100, at most 1000
  glow-kit webhooks replay <id> [app-module]   replay one webhook inbox row (its id, or its X-Shopify-Webhook-Id): dead, processed or ignored
  glow-kit webhooks replay --app <id> --code <SQLSTATE|class|no-shop|swept> --since <time> [--until <time>] [--limit <n>] [--dry-run] [app-module]
                                     replay the dead rows whose last_error names that SQLSTATE (22001) or class (22), or no-shop (no
                                     shopifyShop row after the hold) or swept (dead-lettered by upkeep), and that died
                                     in [since, until) (until default now), lowest id first, at most --limit (default ${BULK_REPLAY_LIMIT},
                                     at most ${BULK_REPLAY_MAX}) a run; --dry-run prints the count and the ids and changes nothing.
                                     --app must be the App module's id (and the a_<id> database's)
  glow-kit webhooks toml --env <production|dev|preview> [--write|--check [--platform-id <id>]] [--file <path>] [app-module]
                                     the webhook subscriptions of the App's Shopify config, generated from defineApp({ webhooks }):
                                     prints the file; --write rewrites it; --check exits 1 with a diff when it is out of date
                                     (file default: shopify.app.toml, shopify.app.dev.toml, shopify.app.preview.toml in the App root).
                                     --check --platform-id <id> also exits 1 when the file or the declaration names a Pub/Sub topic
                                     that is not <id>-shopify-<suffix>, the App's Platform id in that environment (one copied from
                                     another App)
  glow-kit gdpr redeliver --payload <raw.json> --id <Gadget-id> --topic <shop/redact|customers/redact> --shop <domain> --api-version <version>
                  (--https <https://App/_kit/webhooks/https> | --pubsub <projects/PROJECT/topics/TOPIC>) [--dry-run | --send]
                                     dry-run by default; --send signs in-process using SHOPIFY_API_SECRET (README, "Cutover runbook")
  glow-kit gdpr stray-files [app-module]
                                     read-only: list the files an earlier Kit stored outside their row's Shop prefix, which the
                                     shop/redact and customers/redact prefix deletes miss: every key under <model>/unscoped/ (and
                                     public/), with the row it belongs to, and every row whose own file sits under another Shop.
                                     Tab-separated: key, kind (unscoped|moved|missing|orphan), model, record_id, key_shop, row_shop, field, action
  glow-kit files sweep [--apply] [--min-age-hours <n>] [app-module]
                                     the stored row files (under <model>/ and public/<model>/ of each model with a file field) that no
                                     row's file field, no kit.file_refs share and no kit.pending_file_deletes row names, last written at
                                     least --min-age-hours ago (default 24, at least 1). Dry run by default: lists and changes nothing.
                                     --apply records the shares it found in kit.file_refs, then deletes each one under its key's lock,
                                     keeping any a row names by then. Tab-separated: key, model, size, updated, outcome
  glow-kit check-portability [dir]   check App code against the portability rules (default: .)
  glow-kit introspect-types <models-dir> --app <id> --out <file> [--include-inputs]   read-only: snapshot field and optional filter/sort types from the App's DEVELOPMENT Gadget env (key in GADGET_API_KEY)
  glow-kit check-types <models-dir> --app <id> --types <snapshot.json> [--live]   diff emitted columns vs the snapshot; --live also re-introspects the dev env (GADGET_API_KEY)
  glow-kit port-schema <models-dir> --app <id> --types <snapshot.json> --out <dir> [--skip <model>,...] [--nullable-required] [--no-foreign-keys] [--allow-unsupported] [--config <port-schema.json>]
                                     convert an App's Gadget models (api/models) to a Drizzle schema, manifest and report
  glow-kit export --app <gadget-app> --manifest <manifest.ts> [--key-stdin] [--kit-app <id>] [--models a,b] [--files app|local:<dir>|none]
                  [--orphans fail|skip] [--count-only] [--max-rows 150000] [--max-requests 1000] [--page-size 250] [--report <file.json>]
                                     copy rows and files from the App's DEVELOPMENT Gadget env (Internal API, read-only) into its tables
                                     (DATABASE_URL via GLOW_ADAPTER) and FileStore; counts first and refuses above the limits;
                                     resumable and idempotent. Key: GADGET_API_KEY, or piped on stdin with --key-stdin
  glow-kit export check-links --manifest <manifest.ts> --out <file.tsv> [--kit-app <id>] [--models a,b] [--limit 1000]
                                     read-only: list the rows (DATABASE_URL) whose belongsTo parent belongs to another Shop, to --out
                                     (mode 0600); exit 0 none, 4 found
  glow-kit export renumber-sql --manifest <manifest.ts> --model <model>
                                     print the guarded statement that renumbers the Kit's own record off an id_collision, with every
                                     child column from the manifest (self-references included); for psql -v app=... -v old_id=...
  glow-kit compare --app <gadget-app> --manifest <manifest.ts> [--gadget-env development] [--confirm-env <the same name>] [--key-stdin]
                  (--platform-app <id> --glow <glow.js> | COMPARE_DATABASE_URL) [--kit-app <id>] [--models a,b] [--cases <cases.ts>]
                  [--permissions <permissions.gadget.ts>] [--shops 5|all] [--exclude-shop <id>[,<id>]] [--max-requests 60] [--page-size 250]
                  [--report <file.json>] [--details <file.tsv>] [--count-only]
                                     read-only: put the same reads to the Gadget environment (public API, as the key) and to the Platform
                                     (the Kit's compat engine on a read-only login) and diff the answers field by field, values never
                                     shown; exit 0 same or explained, 4 unexplained differences, 3 refused (README, "Compare with Gadget")
  glow-kit handover-tokens --app <gadget-app> [--kit-app <id>] [--gadget-env development] [--shop <domain>[,<domain>]] [--i-have-repointed]
                  [--max-requests 20] [--key-stdin] [--report <file.json>]
                                     for each Shop installed in the Gadget App: read its Shopify token set from the Internal API, import it
                                     (encrypted), refresh twice (which kills Gadget's copy), verify with one { shop { id } }; resumable.
                                     Refuses any --gadget-env but development without --i-have-repointed (README, "Token handover from Gadget")`;
export async function main(argv) {
    const [command, arg] = argv;
    switch (command) {
        case "start":
        case "worker":
            await serve(command, arg);
            return -1;
        case "build":
            return buildCommand(argv.slice(1));
        case "migrate-jobs": {
            const app = await loadAppModule(arg);
            const env = oneOffEnv(process.env);
            const adapter = pickAdapter(env.GLOW_ADAPTER);
            const ctx = { appId: app.id, release: releaseOf(env), env };
            const logger = redactLogger(adapter.createLogger(ctx));
            const db = await createDatabase(adapter, ctx, logger);
            try {
                const result = await migrateJobs(db);
                process.stdout.write(`migrate-jobs: schema ${result.schema} at pg-boss version ${result.version} as ${result.role}${result.createdSchema ? " (schema created)" : ""}\n`);
                return 0;
            }
            catch (error) {
                process.stderr.write(`migrate-jobs: ${error.message}\n`);
                return 1;
            }
            finally {
                await db.end();
            }
        }
        case "seed":
            return seedCommand(argv.slice(1));
        case "jobs":
            return jobsCommand(argv.slice(1));
        case "webhooks":
            return webhooksCommand(argv.slice(1));
        case "gdpr":
            return gdprCommand(argv.slice(1));
        case "files":
            return filesCommand(argv.slice(1));
        case "check-portability": {
            const violations = await checkPortability(arg ?? ".");
            if (violations.length) {
                process.stderr.write(formatViolations(violations) + "\n");
                return 1;
            }
            process.stdout.write(`check-portability: ${arg ?? "."} is clean\n`);
            return 0;
        }
        case "port-schema":
            return portSchemaCommand(argv.slice(1));
        case "check-types":
            return checkTypesCommand(argv.slice(1));
        case "introspect-types":
            return introspectCommand(argv.slice(1));
        case "export":
            if (argv[1] === "check-links")
                return checkLinksCommand(argv.slice(2));
            if (argv[1] === "renumber-sql")
                return renumberSqlCommand(argv.slice(2));
            return exportCommand(argv.slice(1));
        case "compare":
            return compareCommand(argv.slice(1));
        case "handover-tokens":
            return handoverCommand(argv.slice(1));
        case undefined:
        case "-h":
        case "--help":
            process.stdout.write(USAGE + "\n");
            return command ? 0 : 2;
        default:
            process.stderr.write(`unknown command ${JSON.stringify(command)}\n${USAGE}\n`);
            return 2;
    }
}
async function seedCommand(args) {
    if (args.length > 1 || args[0]?.startsWith("-")) {
        process.stderr.write(`seed: usage:\n  glow-kit seed [app-module]\n`);
        return 2;
    }
    const say = (line) => process.stdout.write(JSON.stringify(line) + "\n");
    const env = oneOffEnv(process.env);
    let devEnvironment;
    try {
        devEnvironment = seedTarget(env);
    }
    catch (error) {
        if (error instanceof SeedRefusedError) {
            process.stderr.write(`seed: ${error.message}\n`);
            say({ seed: "refused" });
            return 3;
        }
        return seedFailed("seed: could not read the environment", error, say);
    }
    let app;
    try {
        app = await loadAppModule(args[0]);
    }
    catch (error) {
        return seedFailed("seed: could not load the App module", error, say);
    }
    if (!app.seed) {
        say({ seed: "none" });
        return 0;
    }
    let db;
    let failure;
    try {
        const adapter = pickAdapter(env.GLOW_ADAPTER);
        const ctx = { appId: app.id, release: releaseOf(env), env };
        const logger = redactLogger(adapter.createLogger(ctx));
        try {
            db = await createDatabase(adapter, ctx, logger);
        }
        catch (error) {
            failure = { what: "seed: could not open the App's database", error };
        }
        if (db) {
            try {
                await runSeed({ app, db, logger, devEnvironment });
            }
            catch (error) {
                failure = { what: "seed: the seed hook failed, and nothing it wrote was kept", error };
            }
        }
    }
    catch (error) {
        failure = { what: "seed: could not start the adapter", error };
    }
    finally {
        await db?.end().catch(() => { });
    }
    if (failure)
        return seedFailed(failure.what, failure.error, say);
    say({ seed: "ran" });
    return 0;
}
function seedFailed(what, error, say) {
    const message = error instanceof Error ? error.message : String(error ?? "no error object");
    process.stderr.write(`${what}: ${message}\n`);
    say({ seed: "failed" });
    return 1;
}
async function filesCommand(args) {
    const usage = `files: usage:\n  glow-kit files sweep [--apply] [--min-age-hours <n>] [app-module]\n`;
    if (args[0] !== "sweep") {
        process.stderr.write(usage);
        return 2;
    }
    let apply = false;
    let minAgeMs = SWEEP_MIN_AGE_DEFAULT_MS;
    let appModule;
    const rest = args.slice(1);
    for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === "--apply")
            apply = true;
        else if (a === "--min-age-hours") {
            const hours = Number(rest[++i]);
            if (!Number.isFinite(hours) || hours * 3_600_000 < SWEEP_MIN_AGE_FLOOR_MS) {
                process.stderr.write(`files sweep: --min-age-hours takes a number of hours, at least ${SWEEP_MIN_AGE_FLOOR_MS / 3_600_000}\n`);
                return 2;
            }
            minAgeMs = hours * 3_600_000;
        }
        else if (a.startsWith("-") || appModule !== undefined) {
            process.stderr.write(`files sweep: unexpected ${JSON.stringify(a)}\n${usage}`);
            return 2;
        }
        else
            appModule = a;
    }
    const app = await loadAppModule(appModule);
    const manifest = app.compat?.manifest;
    if (!manifest) {
        process.stderr.write(`files sweep: the App ${app.id} has no compat manifest, so it has no file fields\n`);
        return 2;
    }
    const env = oneOffEnv(process.env);
    const adapter = pickAdapter(env.GLOW_ADAPTER);
    const ctx = { appId: app.id, release: releaseOf(env), env };
    const logger = redactLogger(adapter.createLogger(ctx));
    const db = await createDatabase(adapter, ctx, logger);
    try {
        const result = await sweepOrphanFiles({ db, files: adapter.createFileStore(ctx), schema: new Schema(manifest), apply, minAgeMs });
        process.stdout.write(formatSweep(result));
        const failed = result.orphans.filter((o) => o.outcome.startsWith("failed")).length;
        process.stderr.write(`files sweep: ${result.listed} listed, ${result.young} younger than the grace window, ${result.orphans.length} orphan${result.orphans.length === 1 ? "" : "s"}` +
            (apply ? `, ${result.orphans.filter((o) => o.outcome === "deleted").length} deleted, ${failed} failed; ${result.shares} share${result.shares === 1 ? "" : "s"} recorded\n` : `; dry run, nothing changed (--apply deletes)\n`));
        return failed ? 1 : 0;
    }
    catch (error) {
        process.stderr.write(`files sweep: ${error.message}\n`);
        return 1;
    }
    finally {
        await db.end();
    }
}
async function gdprCommand(args) {
    const [sub, appModule] = args;
    if (sub === "redeliver")
        return redeliverCommand(args.slice(1));
    if (sub !== "stray-files") {
        process.stderr.write(`gdpr: usage:\n  glow-kit gdpr stray-files [app-module]\n  glow-kit gdpr redeliver --help\n`);
        return 2;
    }
    const app = await loadAppModule(appModule);
    const manifest = app.compat?.manifest;
    if (!manifest) {
        process.stderr.write(`gdpr stray-files: the App ${app.id} has no compat manifest, so it has no file fields\n`);
        return 2;
    }
    const env = oneOffEnv(process.env);
    const adapter = pickAdapter(env.GLOW_ADAPTER);
    const ctx = { appId: app.id, release: releaseOf(env), env };
    const logger = redactLogger(adapter.createLogger(ctx));
    const db = await createDatabase(adapter, ctx, logger);
    try {
        const strays = await listStrayFiles({ db, files: adapter.createFileStore(ctx), manifest });
        process.stdout.write(formatStrayFiles(strays));
        process.stderr.write(`gdpr stray-files: ${strays.length} file${strays.length === 1 ? "" : "s"} outside their row's Shop prefix\n`);
        return 0;
    }
    catch (error) {
        process.stderr.write(`gdpr stray-files: ${error.message}\n`);
        return 1;
    }
    finally {
        await db.end();
    }
}
const WEBHOOKS_USAGE = `webhooks: usage:
  glow-kit webhooks replay <id> [app-module]
  glow-kit webhooks replay --app <id> --code <SQLSTATE|class|no-shop|swept> --since <time> [--until <time>] [--limit <n>] [--dry-run] [app-module]
  glow-kit webhooks toml --env <production|dev|preview> [--write|--check [--platform-id <id>]] [--file <path>] [app-module]`;
async function webhooksCommand(args) {
    const [sub, ref, appModule] = args;
    if (sub === "toml")
        return webhooksTomlCommand(args.slice(1));
    if (sub === "replay" && args.slice(1).some((a) => a.startsWith("--")))
        return webhooksBulkReplayCommand(args.slice(1));
    if (sub !== "replay" || !ref) {
        process.stderr.write(`${WEBHOOKS_USAGE}\n`);
        return 2;
    }
    return withReplayDeps(appModule, async (_appId, deps) => {
        const result = await replayWebhook(deps, ref);
        if (!result.ok) {
            process.stderr.write(`webhooks replay: ${ref}: ${result.reason}\n`);
            return 1;
        }
        process.stdout.write(`webhooks replay: inbox ${result.inboxId} (${result.topic}, webhook ${result.webhookId}) was ${result.was}; queued as job ${result.jobId} (replay ${result.replays})\n`);
        return 0;
    });
}
async function withReplayDeps(appModule, fn) {
    const app = await loadAppModule(appModule);
    if (!app.webhooks) {
        process.stderr.write(`webhooks replay: the App ${app.id} declares no webhooks\n`);
        return 2;
    }
    const { handlers } = resolveWebhooks(app.webhooks);
    const env = oneOffEnv(process.env);
    const adapter = pickAdapter(env.GLOW_ADAPTER);
    const ctx = { appId: app.id, release: releaseOf(env), env };
    const logger = redactLogger(adapter.createLogger(ctx));
    const db = await createDatabase(adapter, ctx, logger);
    const jobs = new Jobs({ appId: app.id, db, logger, env, mode: "none", ...(app.jobs ? { options: app.jobs } : {}) });
    try {
        return await fn(app.id, { db, jobs, handlerFor: (t) => handlers.get(t) });
    }
    catch (error) {
        process.stderr.write(`webhooks replay: ${error.message}\n`);
        return 1;
    }
    finally {
        await jobs.stop(0).catch(() => { });
        await db.end();
    }
}
async function webhooksBulkReplayCommand(args) {
    const given = {};
    let dryRun = false;
    const rest = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const eq = a.indexOf("=");
        const [flag, inline] = a.startsWith("--") && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined];
        if (a === "--dry-run")
            dryRun = true;
        else if (flag === "--app" || flag === "--code" || flag === "--since" || flag === "--until" || flag === "--limit")
            given[flag.slice(2)] = inline ?? args[++i];
        else if (a.startsWith("--")) {
            process.stderr.write(`webhooks replay: unknown option ${a}\n${WEBHOOKS_USAGE}\n`);
            return 2;
        }
        else
            rest.push(a);
    }
    if (!given.app || !given.code || !given.since || rest.length > 1) {
        process.stderr.write(`webhooks replay: a bulk replay needs --app, --code and --since\n${WEBHOOKS_USAGE}\n`);
        return 2;
    }
    if (given.limit !== undefined && !/^\d{1,9}$/.test(given.limit)) {
        process.stderr.write(`webhooks replay: --limit must be a whole number from 1 to ${BULK_REPLAY_MAX}, not ${JSON.stringify(given.limit)}\n`);
        return 2;
    }
    const limit = given.limit === undefined ? undefined : Number(given.limit);
    return withReplayDeps(rest[0], async (appId, deps) => {
        const result = await replayWebhooks({ ...deps, appId }, { app: given.app, code: given.code, since: given.since, ...(given.until ? { until: given.until } : {}), ...(limit !== undefined ? { limit } : {}), dryRun });
        if (!result.ok) {
            process.stderr.write(`webhooks replay: ${result.reason}: ${result.message}\n`);
            return 2;
        }
        const code = result.code === "no-shop" || result.code === "swept" ? result.code : result.code.length === 2 ? `class ${result.code}` : `SQLSTATE ${result.code}`;
        const what = `App ${result.app}, ${code}, dead from ${result.since} to ${result.until}`;
        const more = result.remaining ? `; ${result.remaining} more after them (--limit ${result.limit}): run it again with --until ${result.until}, so rows that die again in that run are left alone` : "";
        if (result.dryRun) {
            process.stdout.write(`webhooks replay: dry run, nothing changed: ${result.matched} dead rows match (${what}); ${result.ids.length} would be replayed, ids below${more}\n`);
            for (const id of result.ids)
                process.stdout.write(`${id}\n`);
            return 0;
        }
        const skipped = result.skipped.length ? `; ${result.skipped.length} skipped, no longer dead (replayed meanwhile): ${result.skipped.join(" ")}` : "";
        process.stdout.write(`webhooks replay: replayed ${result.replayed.length} of ${result.matched} matching dead rows (${what})${skipped}${more}\n`);
        for (const r of result.replayed)
            process.stdout.write(`${r.inboxId} ${r.jobId}\n`);
        return 0;
    });
}
async function checkTypesCommand(args) {
    const flags = new Map();
    const positional = [];
    let live = false;
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--live")
            live = true;
        else if (a === "--app" || a === "--types")
            flags.set(a, args[++i] ?? "");
        else
            positional.push(a);
    }
    const [modelsDir] = positional;
    const app = flags.get("--app");
    const typesFile = flags.get("--types");
    if (!modelsDir || !app || !typesFile) {
        process.stderr.write("check-types: needs <models-dir>, --app and --types\n");
        return 2;
    }
    try {
        const snapshot = JSON.parse(fs.readFileSync(typesFile, "utf8"));
        const files = loadGadgetModels(modelsDir);
        const { models } = portSchema(files, { app, types: snapshot });
        const result = checkTypes(models, snapshot);
        let bad = result.mismatches.length;
        for (const m of result.mismatches)
            process.stderr.write(`check-types: ${m.model}.${m.field}: emitted ${m.emitted}, Gadget ${m.gadget}\n`);
        process.stdout.write(`check-types: ${result.checked} columns checked against the ${snapshot.environment} snapshot of ${snapshot.introspectedAt}; ${result.mismatches.length} mismatches; ${result.undeclared.length} Gadget fields the schema files do not declare\n`);
        if (live) {
            const key = process.env.GADGET_API_KEY;
            if (!key) {
                process.stderr.write("check-types --live: needs GADGET_API_KEY in the environment\n");
                return 2;
            }
            const names = files.map((f) => f.model).filter((m) => !DEFAULT_SKIP.includes(m));
            const fresh = await introspectApp({ app, models: names, key });
            const diff = diffSnapshots(snapshot, fresh);
            for (const f of diff.removed)
                process.stderr.write(`check-types: removed in Gadget since the snapshot: ${f}\n`);
            for (const f of diff.changed)
                process.stderr.write(`check-types: changed in Gadget: ${f.field} ${f.was} -> ${f.now}\n`);
            process.stdout.write(`check-types --live: ${diff.removed.length} removed, ${diff.changed.length} changed, ${diff.added.length} added since ${snapshot.introspectedAt}\n`);
            bad += diff.removed.length + diff.changed.length;
        }
        return bad ? 1 : 0;
    }
    catch (error) {
        process.stderr.write(`check-types: ${error.message}\n`);
        return 1;
    }
}
async function introspectCommand(args) {
    const includeInputs = args.includes("--include-inputs");
    args = args.filter((a) => a !== "--include-inputs");
    const flags = new Map();
    const positional = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--app" || a === "--out" || a === "--fill-from")
            flags.set(a, args[++i] ?? "");
        else
            positional.push(a);
    }
    const [modelsDir] = positional;
    const app = flags.get("--app");
    const out = flags.get("--out");
    const key = process.env.GADGET_API_KEY;
    if (!modelsDir || !app || !out || !key) {
        process.stderr.write("introspect-types: needs <models-dir>, --app, --out and GADGET_API_KEY in the environment\n");
        return 2;
    }
    const files = loadGadgetModels(modelsDir).filter((f) => !DEFAULT_SKIP.includes(f.model));
    const models = files.map((f) => f.model);
    try {
        const snapshot = await introspectApp({ app, models, key, includeInputs });
        const donor = flags.get("--fill-from");
        if (donor) {
            const declared = Object.fromEntries(files.map((f) => [f.model, [...Object.keys(f.schema.fields), ...Object.keys(f.schema.shopify?.fields ?? {})]]));
            fillFromDonor(snapshot, JSON.parse(fs.readFileSync(donor, "utf8")), declared);
        }
        fs.writeFileSync(out, JSON.stringify(snapshot, null, 1) + "\n");
        process.stdout.write(`introspect-types: ${models.length} models from ${app} (development) -> ${out}\n`);
        return 0;
    }
    catch (error) {
        process.stderr.write(`introspect-types: ${error.message}\n`);
        return 1;
    }
}
function portSchemaCommand(args) {
    const flags = new Map();
    const bools = new Set();
    const positional = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--nullable-required" || a === "--no-foreign-keys" || a === "--allow-unsupported")
            bools.add(a);
        else if (a === "--app" || a === "--out" || a === "--skip" || a === "--types" || a === "--config")
            flags.set(a, args[++i] ?? "");
        else if (a.startsWith("--")) {
            process.stderr.write(`port-schema: unknown option ${a}\n${USAGE}\n`);
            return 2;
        }
        else
            positional.push(a);
    }
    const [modelsDir] = positional;
    const app = flags.get("--app");
    const out = flags.get("--out");
    if (!modelsDir || !app || !out) {
        process.stderr.write(`port-schema: needs <models-dir>, --app and --out\n${USAGE}\n`);
        return 2;
    }
    try {
        const skip = flags.get("--skip");
        const typesFile = flags.get("--types");
        const types = typesFile ? JSON.parse(fs.readFileSync(typesFile, "utf8")) : undefined;
        const configFile = flags.get("--config") ?? path.join(out, PORT_SCHEMA_CONFIG);
        if (flags.has("--config") && !fs.existsSync(configFile))
            throw new PortSchemaError(`--config ${configFile} does not exist`);
        const config = fs.existsSync(configFile) ? readPortSchemaConfig(configFile) : {};
        if (fs.existsSync(configFile))
            process.stdout.write(`port-schema: overrides from ${configFile}\n`);
        const result = portSchemaFromDir(modelsDir, out, {
            app,
            types,
            ...config,
            ...(skip !== undefined ? { skipModels: skip.split(",").filter(Boolean) } : {}),
            requiredAsNotNull: !bools.has("--nullable-required"),
            foreignKeys: !bools.has("--no-foreign-keys"),
            allowUnsupported: bools.has("--allow-unsupported"),
        });
        for (const w of result.warnings)
            process.stderr.write(`port-schema: warning [${w.code}] ${w.message}\n`);
        process.stdout.write(`port-schema: ${result.models.length} models -> ${out} (schema.ts, manifest.ts, report.json, drizzle.config.ts)\n`);
        process.stdout.write(`next: cd ${out} && npx drizzle-kit generate --name <what>   (never drizzle-kit push)\n`);
        return 0;
    }
    catch (error) {
        if (error instanceof PortSchemaError) {
            process.stderr.write(`port-schema: ${error.message}\n`);
            return 1;
        }
        throw error;
    }
}
async function webhooksTomlCommand(args) {
    let env;
    let file;
    let platformId;
    let mode = "print";
    const rest = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const eq = a.indexOf("=");
        const [flag, inline] = a.startsWith("--") && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined];
        if (flag === "--env")
            env = inline ?? args[++i];
        else if (flag === "--file")
            file = inline ?? args[++i];
        else if (flag === "--platform-id") {
            const value = inline ?? args[i + 1];
            if (!value || value.startsWith("--")) {
                process.stderr.write(`webhooks toml: --platform-id needs the App's Platform id in this environment (the <id> of its a-<id> service)\n${WEBHOOKS_USAGE}\n`);
                return 2;
            }
            if (inline === undefined)
                i++;
            if (!isPlatformAppId(value)) {
                process.stderr.write(`webhooks toml: --platform-id ${JSON.stringify(value)} is not a Platform App id (3 to 20 lower-case letters or digits, starting with a letter)\n${WEBHOOKS_USAGE}\n`);
                return 2;
            }
            platformId = value;
        }
        else if (a === "--write" || a === "--check") {
            if (mode !== "print") {
                process.stderr.write(`webhooks toml: --write and --check are exclusive\n${WEBHOOKS_USAGE}\n`);
                return 2;
            }
            mode = a === "--write" ? "write" : "check";
        }
        else if (a.startsWith("--")) {
            process.stderr.write(`webhooks toml: unknown option ${a}\n${WEBHOOKS_USAGE}\n`);
            return 2;
        }
        else
            rest.push(a);
    }
    if (!env || !SHOPIFY_CONFIG_ENVS.includes(env) || rest.length > 1) {
        process.stderr.write(`webhooks toml: --env must be one of ${SHOPIFY_CONFIG_ENVS.join(", ")}\n${WEBHOOKS_USAGE}\n`);
        return 2;
    }
    if (platformId !== undefined && mode !== "check") {
        process.stderr.write(`webhooks toml: --platform-id goes with --check\n${WEBHOOKS_USAGE}\n`);
        return 2;
    }
    const e = env;
    try {
        const app = await loadAppModule(rest[0]);
        const target = file ? path.resolve(file) : path.join(app.root, SHOPIFY_CONFIG_FILES[e]);
        const rel = path.relative(process.cwd(), target);
        const shown = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel : target;
        if (!fs.existsSync(target)) {
            process.stderr.write(`webhooks toml: ${shown} does not exist: create the ${e} Shopify app's config first (shopify app config link), or pass --file\n`);
            return 1;
        }
        const current = fs.readFileSync(target, "utf8");
        const generated = generateShopifyConfig(app, e, current);
        if (mode === "print") {
            process.stdout.write(generated);
            return 0;
        }
        if (mode === "check" && platformId !== undefined) {
            const foreign = foreignConfigTopics(current, platformId).map((t) => `${shown} delivers to the Pub/Sub topic ${JSON.stringify(t)}`);
            const declared = app.webhooks ? resolveWebhooks(app.webhooks, { appId: app.id }).delivery.get(e) : undefined;
            if (declared?.kind === "pubsub" && !isPlatformAppTopic(declared.topic, platformId)) {
                foreign.push(`defineApp's webhooks.delivery.${e}.pubsubTopic is ${JSON.stringify(declared.topic)}`);
            }
            if (foreign.length) {
                process.stderr.write(foreign.map((f) => `webhooks toml: ${f}, which is not Platform id ${platformId}'s: its topics are named ${platformTopicShape(platformId)}.\n`).join("") +
                    `Was it copied from another App? Set webhooks.delivery.${e}.pubsubTopic to the topic the Platform created for ${platformId}, then regenerate and commit:\n` +
                    `  npx glow-kit webhooks toml --env ${e} --write${file ? ` --file ${file}` : ""}${rest[0] ? ` ${rest[0]}` : ""}\n`);
                return 1;
            }
            process.stdout.write(configPubsubTopics(current).length
                ? `webhooks toml: every Pub/Sub topic in ${shown} is Platform id ${platformId}'s own (${e})\n`
                : `webhooks toml: ${shown} names no Pub/Sub topic, so none to hold to Platform id ${platformId} (${e})\n`);
        }
        if (mode === "check") {
            if (generated === current) {
                process.stdout.write(`webhooks toml: ${shown} matches the App's webhooks (${e})\n`);
                return 0;
            }
            process.stderr.write(`webhooks toml: ${shown} is out of date with the App's webhooks (${e}). Regenerate it and commit the result:\n` +
                `  npx glow-kit webhooks toml --env ${e} --write${file ? ` --file ${file}` : ""}${rest[0] ? ` ${rest[0]}` : ""}\n\n` +
                unifiedDiff(current, generated, { from: `${shown} (committed)`, to: `${shown} (generated)` }));
            return 1;
        }
        if (generated === current) {
            process.stdout.write(`webhooks toml: ${shown} is up to date (${e})\n`);
            return 0;
        }
        fs.writeFileSync(target, generated);
        process.stdout.write(`webhooks toml: wrote ${shown} (${e})\n`);
        return 0;
    }
    catch (error) {
        const message = error.message;
        let where = "";
        if (/^webhooks: no delivery for the /.test(message)) {
            try {
                where = `\nThe App's defineApp is in ${path.relative(process.cwd(), appModulePath(rest[0])) || appModulePath(rest[0])}.`;
            }
            catch {
            }
        }
        process.stderr.write(`webhooks toml: ${message}${where}\n`);
        return 1;
    }
}
