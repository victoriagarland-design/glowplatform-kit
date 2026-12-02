import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { localAdapter } from "../adapters/local/index.js";
import { CasesError, checkCasesFile, readCallOf, RECORD_OF_SHOP } from "../compare/cases.js";
import { assertReadOnlyLogin, LoginRefused, loginFromGlow, loginFromUrl, openPlatform, platformRead, rpcRequestOf } from "../compare/platform.js";
import { knownNames, runCompare, scrubMessage, shopFilterOf } from "../compare/run.js";
import { DEFAULT_SAMPLES, DEFAULT_TIMEOUT_MS, MAX_SAMPLES, MIN_OK_SHARE, MIN_SAMPLES, platformOrigin, platformSampler, runTiming, SessionTokenMinter, TimingStopped, } from "../compare/timing.js";
import { parseShop } from "../auth/shop.js";
import { readInstallState } from "../gdpr/state.js";
import { RPC_PATH } from "../compat/client/wire.js";
import { CREDITS_BASIS, estimateCredits, GADGET_MAX_PAGE, gadgetEndpoint, GadgetInternalSource } from "../export/gadget.js";
import { batchDocument, documentOf, forShop } from "../compare/graphql.js";
import { gadgetOrigin, makeGuardedFetch } from "../export/guard.js";
const USAGE = `compare: usage:
  glow-kit compare --app <gadget-app> --manifest <manifest.ts> [--gadget-env development] [--confirm-env <the same name, when it is not development>]
                   [--key-stdin] (--platform-app <id> --glow <path to glow.js> | COMPARE_DATABASE_URL in the environment)
                   [--kit-app <id>] [--models a,b] [--cases <cases.ts>] [--permissions <permissions.gadget.ts>]
                   [--shops 5|all] [--exclude-shop <id>[,<id>]] [--max-requests 60] [--page-size 250]
                   [--report <file.json>] [--details <file.tsv>] [--count-only]
  glow-kit compare --timing --app <gadget-app> --manifest <manifest.ts> --cases <cases.ts> --timing-shop <shop>.myshopify.com --platform-url https://<app host>
                   [--gadget-env development] [--confirm-env <name>] [--key-stdin] (--platform-app <id> --glow <path> | COMPARE_DATABASE_URL)
                   [--samples ${DEFAULT_SAMPLES}] [--timeout-ms ${DEFAULT_TIMEOUT_MS}] [--max-requests 60] [--kit-app <id>] [--report <file.json>] [--count-only]
                   environment: SHOPIFY_API_KEY, SHOPIFY_API_SECRET (the Shopify App's client id and secret; never printed)`;
const ENV_NAME = /^[a-z][a-z0-9-]*$/;
const VALUED = ["--app", "--manifest", "--gadget-env", "--confirm-env", "--kit-app", "--models", "--cases", "--permissions", "--shops", "--exclude-shop", "--max-requests", "--page-size", "--report", "--details", "--platform-app", "--glow", "--samples", "--timing-shop", "--platform-url", "--timeout-ms"];
const NOT_WITH_TIMING = ["--models", "--shops", "--exclude-shop", "--page-size", "--details"];
const TIMING_ONLY = ["--samples", "--timing-shop", "--platform-url", "--timeout-ms"];
async function readStdin() {
    const chunks = [];
    for await (const c of process.stdin)
        chunks.push(c);
    return Buffer.concat(chunks).toString("utf8").trim();
}
class Stop extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
    }
}
class LimitReached extends Error {
    code = "MAX_REQUESTS";
}
function int(v, name, fallback, min = 1) {
    if (v === undefined)
        return fallback;
    if (!/^\d+$/.test(v) || Number(v) < min)
        throw new Stop(2, `${name} must be a whole number of at least ${min}`);
    return Number(v);
}
export async function compareCommand(args) {
    try {
        return await compare(args);
    }
    catch (error) {
        if (error instanceof Stop) {
            process.stderr.write(`compare: ${error.message}${error.code === 2 ? `\n${USAGE}` : ""}\n`);
            return error.code;
        }
        process.stderr.write(`compare: failed: ${scrubMessage(error.message ?? String(error))}\n`);
        return 1;
    }
}
async function compare(args) {
    const realFetch = globalThis.fetch;
    const flags = new Map();
    const excludes = [];
    const bools = new Set();
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (a === "--exclude-shop")
            excludes.push(...(args[++i] ?? "").split(",").map((s) => s.trim()).filter(Boolean));
        else if (VALUED.includes(a))
            flags.set(a, args[++i] ?? "");
        else if (a === "--key-stdin" || a === "--count-only" || a === "--timing")
            bools.add(a);
        else
            throw new Stop(2, a.startsWith("--") && /^--[a-z-]{1,40}$/.test(a) ? `unknown option ${a} (a key is never taken from argv: pipe it with --key-stdin)` : "unexpected argument (not shown); a key is never taken from argv: pipe it with --key-stdin");
    }
    const app = flags.get("--app");
    const manifestPath = flags.get("--manifest");
    if (!app || !manifestPath)
        throw new Stop(2, "needs --app and --manifest");
    if (!/^[a-z0-9-]+$/.test(app))
        throw new Stop(2, "--app is not a Gadget App slug");
    const environment = flags.get("--gadget-env") ?? "development";
    if (!ENV_NAME.test(environment))
        throw new Stop(2, `--gadget-env ${JSON.stringify(environment.slice(0, 40))} is not an environment name`);
    const confirmed = flags.get("--confirm-env");
    if (environment === "development" ? confirmed !== undefined && confirmed !== "development" : confirmed !== environment) {
        throw new Stop(3, environment === "development"
            ? `refusing: --confirm-env ${JSON.stringify((confirmed ?? "").slice(0, 40))} names another environment than the one being read (development). Pass --gadget-env too, or drop --confirm-env. Nothing was asked of Gadget.`
            : `refusing: --gadget-env ${environment} is not development. It reads ${app}'s ${environment} data and spends Gadget credits. If that is what you mean, add --confirm-env ${environment} (and --count-only first, to size it). Nothing was asked of Gadget.`);
    }
    const maxRequests = int(flags.get("--max-requests"), "--max-requests", 60);
    const pageSize = int(flags.get("--page-size"), "--page-size", GADGET_MAX_PAGE);
    if (pageSize > GADGET_MAX_PAGE)
        throw new Stop(2, `--page-size is at most ${GADGET_MAX_PAGE}`);
    const shopsFlag = flags.get("--shops") ?? "5";
    const shops = shopsFlag === "all" ? "all" : int(shopsFlag, "--shops", 5, 0);
    for (const id of excludes)
        if (!/^\d{1,20}$/.test(id))
            throw new Stop(2, "--exclude-shop takes Shop ids (numbers)");
    const countOnly = bools.has("--count-only");
    const platformApp = flags.get("--platform-app");
    const glow = flags.get("--glow");
    const dbUrl = process.env.COMPARE_DATABASE_URL?.trim();
    if (!countOnly) {
        if (platformApp && dbUrl)
            throw new Stop(2, "give one Platform login: --platform-app (with --glow) or COMPARE_DATABASE_URL, not both");
        if (!platformApp && !dbUrl)
            throw new Stop(2, "needs a read-only Platform login: --platform-app <id> --glow <path to glow.js>, or COMPARE_DATABASE_URL");
        if (platformApp && !glow)
            throw new Stop(2, "--platform-app needs --glow <path to the Platform CLI, glow.js>");
    }
    const timing = bools.has("--timing");
    if (timing) {
        for (const f of NOT_WITH_TIMING)
            if (flags.has(f) || (f === "--exclude-shop" && excludes.length))
                throw new Stop(2, `${f} is not used by --timing (it times one Shop's admin reads)`);
        if (!flags.has("--cases"))
            throw new Stop(2, "--timing needs --cases <cases.ts>: the admin reads it times");
        if (!flags.get("--timing-shop"))
            throw new Stop(2, "--timing needs --timing-shop <shop>.myshopify.com: the one Shop whose session tokens it mints (it never picks one itself)");
        if (!flags.get("--platform-url"))
            throw new Stop(2, "--timing needs --platform-url https://<the App's public host>: the Platform side is timed over HTTP");
    }
    else
        for (const f of TIMING_ONLY)
            if (flags.has(f))
                throw new Stop(2, `${f} needs --timing`);
    if (!timing && flags.has("--cases") && !flags.has("--permissions"))
        throw new Stop(2, "--cases needs --permissions <accessControl/permissions.gadget.ts>: without the App's grants every admin read would be refused");
    let key;
    if (bools.has("--key-stdin"))
        key = await readStdin();
    else if (environment === "development")
        key = (process.env.GADGET_API_KEY ?? "").trim();
    else
        throw new Stop(2, `the ${environment} key comes piped with --key-stdin only (GADGET_API_KEY is read for development only). Nothing was asked of Gadget.`);
    if (!key)
        throw new Stop(2, environment === "development" ? "no Gadget key: pipe it with --key-stdin (or set GADGET_API_KEY for development)" : "no Gadget key on stdin");
    const manifest = await loadExport(manifestPath, ["manifest"], "a port-schema manifest");
    if (!manifest?.models || !manifest.importOrder)
        throw new Stop(2, `${manifestPath} exports no port-schema manifest`);
    const wanted = flags.get("--models")?.split(",").map((s) => s.trim()).filter(Boolean);
    for (const m of wanted ?? [])
        if (!manifest.models[m])
            throw new Stop(2, `--models: the manifest has no model ${JSON.stringify(m.slice(0, 40))}`);
    const models = manifest.importOrder.filter((m) => m !== "session" && (!wanted || wanted.includes(m)));
    let cases = null;
    const casesPath = flags.get("--cases");
    if (casesPath) {
        try {
            cases = checkCasesFile(await import(pathToFileURL(path.resolve(casesPath)).href));
        }
        catch (error) {
            throw new Stop(2, `--cases: ${error instanceof CasesError ? error.message : scrubMessage(error.message)}`);
        }
    }
    let permissions = null;
    const permissionsPath = flags.get("--permissions");
    if (permissionsPath)
        permissions = await loadExport(permissionsPath, ["permissions"], "Gadget permissions");
    if (permissionsPath && !permissions?.roles)
        throw new Stop(2, `${permissionsPath} exports no Gadget permissions`);
    const kitApp = flags.get("--kit-app") ?? app;
    const reportPath = flags.get("--report") ? path.resolve(flags.get("--report")) : undefined;
    if (timing) {
        if (reportPath)
            fs.rmSync(reportPath, { force: true });
        return timingRun({
            app,
            environment,
            key,
            manifest,
            cases: cases,
            maxRequests,
            countOnly,
            platformApp,
            glow,
            dbUrl,
            kitApp,
            reportPath,
            realFetch,
            shopFlag: flags.get("--timing-shop"),
            urlFlag: flags.get("--platform-url"),
            samplesFlag: flags.get("--samples"),
            timeoutFlag: flags.get("--timeout-ms"),
        });
    }
    const detailsPath = path.resolve(flags.get("--details") ?? (reportPath ? `${reportPath.replace(/\.json$/, "")}.details.tsv` : `glow-kit-compare-${kitApp}.details.tsv`));
    if (reportPath)
        fs.rmSync(reportPath, { force: true });
    fs.rmSync(detailsPath, { force: true });
    if (process.env.PGOPTIONS !== undefined) {
        process.stderr.write("compare: ignoring PGOPTIONS (the login is checked as issued)\n");
        delete process.env.PGOPTIONS;
    }
    let login = null;
    let platform = null;
    const source = new GadgetInternalSource({ app, environment, key, fetch: guardedFetch(gadgetOrigin(app, environment), realFetch) });
    const usage = () => {
        const requests = Object.values(source.requests()).reduce((a, b) => a + b, 0);
        return { requests, dbReads: source.dbReads(), estimatedCredits: estimateCredits(requests, source.dbReads()), basis: CREDITS_BASIS };
    };
    const writeReport = (result, extra) => {
        if (!reportPath)
            return;
        const report = {
            app,
            kitApp,
            gadgetEnvironment: environment,
            platformLogin: login?.source ?? null,
            complete: result?.complete ?? false,
            ...(result?.error ? { error: result.error } : {}),
            ...extra,
            gadget: usage(),
            totals: result?.totals ?? null,
            adminSample: result?.adminSample ?? null,
            ledger: result?.ledger ?? null,
            cases: result?.cases ?? [],
            notes: result?.notes ?? [],
            detailsFile: result?.details.length ? detailsPath : null,
        };
        fs.writeFileSync(reportPath, JSON.stringify(report, null, 1) + "\n");
    };
    const onSignal = (sig) => {
        process.stderr.write(`compare: ${sig}: closing the Platform login\n`);
        void Promise.resolve(login?.close()).finally(() => process.exit(1));
    };
    process.once("SIGTERM", onSignal);
    process.once("SIGHUP", onSignal);
    source.setRequestGate(() => {
        if (usage().requests >= maxRequests)
            throw new LimitReached(`stopped at --max-requests ${maxRequests}`);
    });
    try {
        if (!countOnly) {
            try {
                login = platformApp ? await loginFromGlow({ glow: path.resolve(glow), app: platformApp }) : loginFromUrl(dbUrl);
                await assertReadOnlyLogin(login.url);
            }
            catch (error) {
                if (error instanceof LoginRefused)
                    throw new Stop(3, `refusing: ${error.message}. Nothing was asked of Gadget.`);
                throw new Stop(1, `the Platform login failed: ${scrubMessage(error.message)}. Nothing was asked of Gadget.`);
            }
        }
        let counts;
        try {
            counts = await source.count(models);
        }
        catch (error) {
            throw new Stop(1, `count failed: ${scrubMessage(source.scrub(error.message), knownNames(manifest))}`);
        }
        let pages = 0;
        for (const m of models)
            pages += Math.max(1, Math.ceil((counts[m] ?? pageSize) / pageSize));
        const shopCount = counts.shopifyShop ?? 0;
        const sampled = cases ? (shops === "all" ? shopCount : Math.min(shops, shopCount)) : 0;
        const reserve = sampled ? (cases?.cases.length ?? 0) : 0;
        const estimate = 1 + pages + models.length + sampled + reserve;
        process.stderr.write(`compare: ${source.label}: ${models.length} models, ~${estimate} requests (1 count, ~${pages} list pages of ${pageSize}, ${models.length} single-read batches, ${sampled} admin batches, ${reserve} reserved for admin reads sent alone)\n`);
        for (const m of models)
            process.stderr.write(`  ${m}: ${counts[m] ?? "?"}\n`);
        const reads = models.length + pages + 5 * models.length + sampled * (cases?.cases.length ?? 0) + reserve;
        process.stderr.write(`compare: Gadget usage estimate: ~${estimateCredits(estimate, reads)} credits (${CREDITS_BASIS})\n`);
        if (estimate > maxRequests)
            throw new Stop(3, `refusing: the estimate (~${estimate} requests) is above --max-requests ${maxRequests}`);
        if (countOnly)
            return 0;
        let deadline;
        if (login.expiresAt !== undefined) {
            deadline = login.expiresAt - EXPIRY_MARGIN_MS;
            const left = login.expiresAt - Date.now();
            if (left < 10 * 60_000)
                process.stderr.write(`compare: WARNING: the Platform login has ${Math.max(0, Math.round(left / 60_000))} minutes left; compare stops cleanly 2 minutes before it ends\n`);
        }
        platform = await openPlatform({ url: login.url, manifest, permissions, appId: kitApp, host: localAdapter });
        const result = await runCompare({ app: kitApp, manifest, models, source, platform, cases, shops, excludeShops: new Set(excludes), pageSize, ...(deadline !== undefined ? { deadline } : {}), onProgress: (l) => process.stderr.write(`${l}\n`) });
        if (result.details.length) {
            fs.writeFileSync(detailsPath, "case\tmodel\tid\tfield\treason\tgadget_hmac_12\tplatform_hmac_12\n", { mode: 0o600 });
            fs.chmodSync(detailsPath, 0o600);
            fs.appendFileSync(detailsPath, result.details.map((d) => [d.case, d.model, d.id, d.field, d.reason, d.gadget, d.platform].map(tsv).join("\t") + "\n").join(""));
        }
        writeReport(result, {});
        const gadget = usage();
        process.stdout.write(table(result));
        const t = result.totals;
        process.stderr.write(`compare: ${t.same} same, ${t.explained} explained, ${t.different} different, ${t.failed} failed, ${t.skipped} skipped; ` +
            `${t.rowsDifferent} rows differ unexplained, ${t.rowsExplained} explained${result.details.length ? ` (listed in ${detailsPath})` : ""}\n` +
            `compare: Gadget: ${gadget.requests} requests, ${gadget.dbReads} DB reads, ~${gadget.estimatedCredits} credits (estimate, not reconciled against Gadget's usage dashboard)\n`);
        for (const n of result.notes)
            process.stderr.write(`compare: note: ${n}\n`);
        if (!result.complete) {
            process.stderr.write(`compare: INCOMPLETE: ${result.error}; Gadget usage so far: ${JSON.stringify(gadget)}\n`);
            return 1;
        }
        if (t.failed)
            return 1;
        return t.rowsDifferent ? 4 : 0;
    }
    catch (error) {
        const code = error instanceof Stop ? error.code : 1;
        const message = error instanceof Stop ? error.message : scrubMessage(error.message ?? String(error));
        if (code !== 2)
            writeReport(null, { error: message, refused: code === 3 });
        throw error instanceof Stop ? error : new Stop(1, `failed: ${message}`);
    }
    finally {
        process.off("SIGTERM", onSignal);
        process.off("SIGHUP", onSignal);
        await platform?.close().catch(() => { });
        await login?.close().catch(() => { });
    }
}
const EXPIRY_MARGIN_MS = 2 * 60_000;
function guardedFetch(origin, doFetch) {
    const guarded = makeGuardedFetch(origin, doFetch);
    return ((input, init) => guarded(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, init));
}
async function loadExport(file, names, what) {
    try {
        const mod = (await import(pathToFileURL(path.resolve(file)).href));
        for (const n of names)
            if (mod[n])
                return mod[n];
        return mod.default ?? null;
    }
    catch (error) {
        throw new Stop(2, `could not load ${what} from ${file}: ${scrubMessage(error.message)}`);
    }
}
const tsv = (s) => s.replace(/[\t\n\r]/g, " ");
function table(r) {
    const head = ["case", "status", "compared", "same", "explained", "different", "reason"];
    const rows = r.cases.map((c) => {
        const explained = Object.entries(c.buckets)
            .filter(([b, n]) => b !== "different" && b !== "kept_newer" && n > 0)
            .map(([b, n]) => `${b} ${n}`)
            .join(", ");
        const unexplained = c.buckets.kept_newer ? `${c.buckets.different + c.buckets.kept_newer} (kept_newer ${c.buckets.kept_newer})` : String(c.buckets.different);
        return [c.case, c.status, String(c.compared), String(c.same), explained || "0", unexplained, c.reason ?? ""];
    });
    const widths = head.map((h, i) => Math.min(60, Math.max(h.length, ...rows.map((x) => x[i].length))));
    const line = (cells) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]))).join("  ").trimEnd();
    return [line(head), ...rows.map(line)].join("\n") + "\n";
}
const KIT_REFRESH_MARGIN_MS = 300_000;
export const TOKEN_MIN_LEFT_MS = 10 * 60_000;
export function timingMeasures(endpoint, origin, shop, samples, timeoutMs) {
    return [
        `Gadget: one POST per sample to ${endpoint}, authenticated with the API key (not a Shop), carrying the document the Gadget JS client sends for the read with an explicit Shop filter added (the key is not a Shop, so Gadget's own tenancy filter is not what runs).`,
        `Platform: one POST per sample to ${origin}${RPC_PATH}, authenticated with a Shop session token this tool mints for ${shop} (a fresh one per request); the Kit verifies the token, checks the Shop's stored Shopify token and install state, then runs the read as that Shop.`,
        `Each sample is one request sent once (no retry), timed on this machine's monotonic clock from sending it to having read the whole answer; abandoned after ${timeoutMs} ms. Per case: one warm-up request per side, discarded, then ${samples} samples per side, alternating which side goes first.`,
        "The sides authenticate differently (an API key on Gadget, a Shop session on the Platform), so each number includes its own side's authentication work.",
        "Both sides are measured from the machine running this tool, over its network, not from a merchant's browser.",
        "The Platform host may sit behind a CDN proxy (Cloudflare), which adds its own hop to every Platform sample.",
        `Medians and 95th percentiles are over the successful samples only; failed samples (non-2xx, GraphQL error, timeout, network) are counted beside them by code. A side with fewer than ${Math.round(MIN_OK_SHARE * 100)}% of its samples successful is not measured. Ratio = Platform / Gadget.`,
    ];
}
async function timingRun(t) {
    const samples = int(t.samplesFlag, "--samples", DEFAULT_SAMPLES, MIN_SAMPLES);
    if (samples > MAX_SAMPLES)
        throw new Stop(2, `--samples is at most ${MAX_SAMPLES}`);
    const timeoutMs = int(t.timeoutFlag, "--timeout-ms", DEFAULT_TIMEOUT_MS, 100);
    const shop = parseShop(t.shopFlag);
    if (!shop || shop !== t.shopFlag)
        throw new Stop(2, "--timing-shop takes exactly one Shop, written as <name>.myshopify.com (lower case, no scheme)");
    let origin;
    try {
        origin = platformOrigin(t.urlFlag);
    }
    catch (error) {
        throw new Stop(2, error.message);
    }
    let calls;
    try {
        calls = t.cases.cases.map((c) => ({ site: c.site, call: readCallOf(c) }));
    }
    catch (error) {
        throw new Stop(2, `--cases: ${error.message}`);
    }
    const endpoint = gadgetEndpoint(t.app, t.environment);
    const planned = 1 + calls.length * (1 + samples);
    process.stderr.write(`compare: timing: ${t.app} ${t.environment}: ${calls.length} cases x (1 warm-up + ${samples} samples) + 1 Shop lookup = ${planned} requests to Gadget; the same ${calls.length * (1 + samples)} requests (without the lookup) to the Platform\n` +
        `compare: Gadget usage estimate: ~${estimateCredits(planned, planned)} credits (${CREDITS_BASIS})\n`);
    if (planned > t.maxRequests) {
        throw new Stop(3, `refusing: timing needs ${planned} requests to Gadget (1 Shop lookup + ${calls.length} cases x (1 warm-up + ${samples} samples)), above --max-requests ${t.maxRequests}. Pass --max-requests ${planned}, or fewer --samples. Nothing was asked of Gadget.`);
    }
    if (t.countOnly)
        return 0;
    if (t.platformApp && t.dbUrl)
        throw new Stop(2, "give one Platform login: --platform-app (with --glow) or COMPARE_DATABASE_URL, not both");
    if (!t.platformApp && !t.dbUrl)
        throw new Stop(2, "needs a read-only Platform login: --platform-app <id> --glow <path to glow.js>, or COMPARE_DATABASE_URL");
    if (t.platformApp && !t.glow)
        throw new Stop(2, "--platform-app needs --glow <path to the Platform CLI, glow.js>");
    const apiKey = (process.env.SHOPIFY_API_KEY ?? "").trim();
    const secret = process.env.SHOPIFY_API_SECRET ?? "";
    if (!apiKey || !secret.trim())
        throw new Stop(2, "--timing needs SHOPIFY_API_KEY and SHOPIFY_API_SECRET in the environment (the Shopify App's client id and secret, to mint session tokens; never printed). Nothing was asked of Gadget.");
    const minter = new SessionTokenMinter({ shop, apiKey, secret: secret.trim() });
    const clean = (text) => minter.scrub(scrubMessage(text));
    if (process.env.PGOPTIONS !== undefined) {
        process.stderr.write("compare: ignoring PGOPTIONS (the login is checked as issued)\n");
        delete process.env.PGOPTIONS;
    }
    let login = null;
    let platform = null;
    const source = new GadgetInternalSource({ app: t.app, environment: t.environment, key: t.key, fetch: guardedFetch(gadgetOrigin(t.app, t.environment), t.realFetch) });
    const usage = () => {
        const requests = Object.values(source.requests()).reduce((a, b) => a + b, 0);
        return { requests, dbReads: source.dbReads(), estimatedCredits: estimateCredits(requests, source.dbReads()), basis: CREDITS_BASIS };
    };
    const measures = timingMeasures(endpoint, origin, shop, samples, timeoutMs);
    const writeReport = (result, extra) => {
        if (!t.reportPath)
            return;
        const report = {
            mode: "timing",
            app: t.app,
            kitApp: t.kitApp,
            gadgetEnvironment: t.environment,
            platformUrl: origin,
            shop,
            platformLogin: login?.source ?? null,
            complete: result?.complete ?? false,
            ...(result?.error ? { error: clean(result.error) } : {}),
            ...extra,
            samplesPerSide: samples,
            timeoutMs,
            measures,
            gadget: usage(),
            overall: result?.overall ?? null,
            cases: result?.cases ?? [],
        };
        fs.writeFileSync(t.reportPath, minter.scrub(JSON.stringify(report, null, 1)) + "\n");
    };
    const onSignal = (sig) => {
        process.stderr.write(`compare: ${sig}: closing the Platform login\n`);
        void Promise.resolve(login?.close()).finally(() => process.exit(1));
    };
    process.once("SIGTERM", onSignal);
    process.once("SIGHUP", onSignal);
    source.setRequestGate(() => {
        if (usage().requests >= t.maxRequests)
            throw new LimitReached(`stopped at --max-requests ${t.maxRequests}`);
    });
    try {
        try {
            login = t.platformApp ? await loginFromGlow({ glow: path.resolve(t.glow), app: t.platformApp }) : loginFromUrl(t.dbUrl);
            await assertReadOnlyLogin(login.url);
        }
        catch (error) {
            if (error instanceof LoginRefused)
                throw new Stop(3, `refusing: ${error.message}. Nothing was asked of Gadget.`);
            throw new Stop(1, `the Platform login failed: ${clean(error.message)}. Nothing was asked of Gadget.`);
        }
        platform = await openPlatform({ url: login.url, manifest: t.manifest, permissions: null, appId: t.kitApp, host: localAdapter });
        const found = await platformRead(platform, { model: "shopifyShop", method: "findMany", options: { first: 2, filter: { myshopifyDomain: { equals: shop } }, select: { id: true, state: true, myshopifyDomain: true } } });
        if (!found.ok)
            throw new Stop(1, `the Platform could not read its Shops (${found.code}). Nothing was asked of Gadget.`);
        const rows = found.data.records;
        if (rows.length !== 1)
            throw new Stop(3, `refusing: the Platform holds ${rows.length} Shops named ${shop}, not one. Nothing was asked of Gadget.`);
        const shopId = String(rows[0].id);
        const platformState = readInstallState(rows[0].state);
        if (platformState !== "installed")
            throw new Stop(3, `refusing: ${shop} reads as ${platformState} on the Platform, not installed; a session request would run the install lifecycle for it. Nothing was asked of Gadget.`);
        const tokenExpires = await tokenReady(platform, shop);
        const lookup = batchDocument([{ alias: "s", call: { model: "shopifyShop", method: "findOne", id: shopId, options: { select: { id: true, state: true, myshopifyDomain: true } } } }], "timingShop");
        const query = lookup.query.replace(/ }$/, " gadgetMeta { environmentSlug } }");
        let gShop;
        try {
            const body = await source.query("timing:shop", query, lookup.variables, 1);
            if (body.errors?.length && !(body.errors[0]?.extensions?.code === "GGT_RECORD_NOT_FOUND")) {
                throw new Stop(1, `Gadget answered an error for the Shop lookup (${body.errors[0]?.extensions?.code ?? "GRAPHQL"}): ${clean(source.scrub(body.errors[0]?.message ?? ""))}`);
            }
            gShop = body.data?.s;
        }
        catch (error) {
            if (error instanceof Stop || error instanceof LimitReached)
                throw error;
            throw new Stop(1, `the Shop lookup failed: ${clean(source.scrub(error.message))}`);
        }
        if (!gShop || String(gShop.id) !== shopId || gShop.myshopifyDomain !== shop)
            throw new Stop(3, `refusing: Gadget has no Shop ${shopId} named ${shop} (the Platform's id for it)`);
        const gadgetState = readInstallState(gShop.state);
        if (gadgetState !== "installed")
            throw new Stop(3, `refusing: ${shop} reads as ${gadgetState} on Gadget, not installed`);
        process.stderr.write(`compare: timing acts as Shop ${shop} (id ${shopId}), installed on both sides: session tokens are minted for it alone, signed with SHOPIFY_API_SECRET (not shown)\n`);
        const timingCases = [];
        for (const { site, call } of calls) {
            const name = `admin:${site}`;
            const meta = t.manifest.models[call.model];
            const never = async () => ({ ms: 0, ok: false, code: "not_sent" });
            if (!meta) {
                timingCases.push({ name, gadget: never, platform: never, skip: `the manifest has no model ${call.model}` });
                continue;
            }
            let id = call.id;
            if (id === RECORD_OF_SHOP) {
                const filter = shopFilterOf(meta, shopId);
                const first = await platformRead(platform, { model: call.model, method: "findMany", options: { first: 1, sort: { id: "Ascending" }, ...(filter ? { filter } : {}), select: { id: true } } });
                if (!first.ok)
                    throw new Stop(1, `the Platform could not find ${shop}'s first ${call.model} (${first.code})`);
                id = first.data.records.map((r) => String(r.id))[0];
                if (!id) {
                    timingCases.push({ name, gadget: never, platform: never, skip: `the Shop has no ${call.model} row to read` });
                    continue;
                }
            }
            const own = { ...call, ...(id !== undefined ? { id } : {}) };
            const doc = documentOf(forShop(own, shopFilterOf(meta, shopId)));
            const body = JSON.stringify(await rpcRequestOf(own));
            timingCases.push({
                name,
                gadget: () => source.timedQuery(`timing:${site}`, doc.query, doc.variables, 1, timeoutMs),
                platform: platformSampler({ url: `${origin}${RPC_PATH}`, body, token: () => minter.mint(shop), fetch: t.realFetch, timeoutMs }),
            });
        }
        const deadlines = [tokenExpires - KIT_REFRESH_MARGIN_MS - 60_000, ...(login.expiresAt !== undefined ? [login.expiresAt - EXPIRY_MARGIN_MS] : [])];
        const deadline = Math.min(...deadlines);
        const result = await runTiming(timingCases, {
            samples,
            onProgress: (l) => process.stderr.write(`${clean(l)}\n`),
            checkStop: () => {
                if (Date.now() > deadline)
                    throw new TimingStopped("stopped before the Platform login or the Shop's stored token expires: run again");
            },
        });
        writeReport(result, {});
        for (const m of measures)
            process.stderr.write(`compare: measures: ${m}\n`);
        process.stdout.write(timingTable(result));
        const g = usage();
        process.stderr.write(`compare: Gadget: ${g.requests} requests, ${g.dbReads} DB reads, ~${g.estimatedCredits} credits (estimate, not reconciled against Gadget's usage dashboard)\n`);
        if (!result.complete) {
            process.stderr.write(`compare: INCOMPLETE: ${clean(result.error ?? "")}; Gadget usage so far: ${JSON.stringify(g)}\n`);
            return 1;
        }
        return result.cases.some((c) => c.status === "not measured") ? 1 : 0;
    }
    catch (error) {
        const code = error instanceof Stop ? error.code : 1;
        const message = clean(error instanceof Stop ? error.message : (error.message ?? String(error)));
        if (code !== 2)
            writeReport(null, { error: message, refused: code === 3 });
        throw new Stop(code, error instanceof Stop ? message : `failed: ${message}`);
    }
    finally {
        process.off("SIGTERM", onSignal);
        process.off("SIGHUP", onSignal);
        await platform?.close().catch(() => { });
        await login?.close().catch(() => { });
    }
}
async function tokenReady(platform, shop) {
    let rows;
    try {
        rows = (await platform.db.query(`select status, refresh_token is not null as expiring, access_token_expires_at as expires from kit.shopify_tokens where shop = $1`, [shop])).rows;
    }
    catch (error) {
        throw new Stop(3, `refusing: the Platform login cannot read ${shop}'s token state in kit.shopify_tokens (${error.code ?? "error"}), so timing cannot rule out a token exchange. Nothing was asked of Gadget.`);
    }
    const row = rows[0];
    const why = !row
        ? "the Platform holds no Shopify token for it"
        : row.status !== "active"
            ? `its stored token is ${row.status}`
            : !row.expiring || !row.expires
                ? "its stored token is non-expiring, which the Kit migrates through Shopify on first use"
                : row.expires.getTime() - KIT_REFRESH_MARGIN_MS - Date.now() < TOKEN_MIN_LEFT_MS
                    ? `its stored access token has under ${TOKEN_MIN_LEFT_MS / 60_000} minutes left before the Kit would renew it (open the App as that Shop, then run again)`
                    : null;
    if (why)
        throw new Stop(3, `refusing: ${shop}: ${why}; a session request would make the Kit exchange this tool's minted token with Shopify. Nothing was asked of Gadget.`);
    return row.expires.getTime();
}
function timingTable(r) {
    const head = ["case", "status", "n", "gadget ok/failed", "gadget p50 ms", "gadget p95 ms", "platform ok/failed", "platform p50 ms", "platform p95 ms", "ratio p50", "ratio p95", "note"];
    const num = (n) => (n === null ? "-" : String(n));
    const fails = (f) => Object.entries(f).map(([k, n]) => `${k} ${n}`).join(", ");
    const rows = r.cases.map((c) => {
        const failures = [c.gadget.failed ? `gadget ${fails(c.gadget.failures)}` : "", c.platform.failed ? `platform ${fails(c.platform.failures)}` : ""].filter(Boolean).join("; ");
        return [c.case, c.status, String(r.samplesPerSide), `${c.gadget.ok}/${c.gadget.failed}`, num(c.gadget.medianMs), num(c.gadget.p95Ms), `${c.platform.ok}/${c.platform.failed}`, num(c.platform.medianMs), num(c.platform.p95Ms), num(c.ratio.median), num(c.ratio.p95), [c.reason ?? "", failures].filter(Boolean).join("; ")];
    });
    const o = r.overall;
    rows.push([`overall (${o.cases} measured cases)`, o.cases ? "measured" : "not measured", String(o.gadget.samples), `${o.gadget.ok}/${o.gadget.failed}`, num(o.gadget.medianMs), num(o.gadget.p95Ms), `${o.platform.ok}/${o.platform.failed}`, num(o.platform.medianMs), num(o.platform.p95Ms), num(o.ratio.median), num(o.ratio.p95), ""]);
    const widths = head.map((h, i) => Math.min(60, Math.max(h.length, ...rows.map((x) => x[i].length))));
    const line = (cells) => cells.map((c, i) => (i === cells.length - 1 ? c : c.padEnd(widths[i]))).join("  ").trimEnd();
    return [line(head), ...rows.map(line)].join("\n") + "\n";
}
