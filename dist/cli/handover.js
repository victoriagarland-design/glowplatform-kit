import fs from "node:fs";
import pino from "pino";
import { ShopifyAuth, TOKEN_KEYS_ENV, parseShop } from "../auth/index.js";
import { redactLogger } from "../app/request-log.js";
import { releaseOf } from "../config/env.js";
import { createDatabase, oneOffEnv } from "../db/database.js";
import { GadgetInternalSource, GadgetSourceError } from "../export/gadget.js";
import { DEFAULT_MAX_REQUESTS, DEFAULT_TOKEN_BATCH, runHandover, scrubText } from "../handover/index.js";
import { pickAdapter } from "../runtime/start.js";
const USAGE = `handover-tokens: usage:
  glow-kit handover-tokens --app <gadget-app> [--kit-app <id>] [--gadget-env development] [--shop <domain>[,<domain>]]
                           [--i-have-repointed] [--max-requests ${DEFAULT_MAX_REQUESTS}] [--key-stdin] [--report <file.json>]
  environment: GADGET_API_KEY (or --key-stdin), SHOPIFY_API_KEY, SHOPIFY_API_SECRET, ${TOKEN_KEYS_ENV}, DATABASE_URL`;
async function readStdin() {
    const chunks = [];
    for await (const c of process.stdin)
        chunks.push(c);
    return Buffer.concat(chunks).toString("utf8").trim();
}
const ENV_NAME = /^[a-z][a-z0-9-]*$/;
const APP_NAME = /^[a-z][a-z0-9-]*$/;
export function cliSecrets(key, env) {
    const ring = env[TOKEN_KEYS_ENV] ?? "";
    const parts = ring.split(",").map((e) => e.trim()).filter(Boolean).flatMap((e) => [e, e.slice(e.indexOf(":") + 1)]);
    return [...new Set([key, env.SHOPIFY_API_SECRET, ring, ...parts].filter((s) => Boolean(s?.trim())))];
}
export function writeReport(file, text) {
    const fd = fs.openSync(file, "w", 0o600);
    try {
        fs.fchmodSync(fd, 0o600);
        fs.writeFileSync(fd, text);
    }
    finally {
        fs.closeSync(fd);
    }
}
export async function handoverCommand(args, deps = {}) {
    const out = deps.stdout ?? ((s) => void process.stdout.write(s));
    const err = deps.stderr ?? ((s) => void process.stderr.write(s));
    const flags = new Map();
    const bools = new Set();
    const valued = ["--app", "--kit-app", "--gadget-env", "--shop", "--max-requests", "--token-batch", "--report"];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        if (valued.includes(a))
            flags.set(a, args[++i] ?? "");
        else if (a === "--key-stdin" || a === "--i-have-repointed")
            bools.add(a);
        else {
            err(`handover-tokens: unknown option ${a}\n${USAGE}\n`);
            return 2;
        }
    }
    const gadgetApp = flags.get("--app");
    if (!gadgetApp) {
        err(`handover-tokens: needs --app\n${USAGE}\n`);
        return 2;
    }
    if (!APP_NAME.test(gadgetApp)) {
        err(`handover-tokens: --app ${JSON.stringify(gadgetApp.slice(0, 40))} is not a Gadget app id\n`);
        return 2;
    }
    const environment = flags.get("--gadget-env") ?? "development";
    if (!ENV_NAME.test(environment)) {
        err(`handover-tokens: --gadget-env ${JSON.stringify(environment.slice(0, 40))} is not an environment name\n`);
        return 2;
    }
    if (environment !== "development" && !bools.has("--i-have-repointed")) {
        err(`handover-tokens: refusing: --gadget-env ${environment} is not development. Once the second refresh has run, Gadget's copy of each Shop's token is dead, ` +
            `and a token exchange Gadget makes when a merchant next opens the App retires the Kit's refresh token in turn. ` +
            `Repoint the Shopify App's URL at the Kit in the same step, then pass --i-have-repointed. Nothing was called.\n`);
        return 3;
    }
    const int = (name, fallback) => {
        const v = flags.get(name);
        if (v === undefined)
            return fallback;
        return /^\d+$/.test(v) && Number(v) > 0 ? Number(v) : null;
    };
    const maxRequests = int("--max-requests", DEFAULT_MAX_REQUESTS);
    const tokenBatch = int("--token-batch", DEFAULT_TOKEN_BATCH);
    if (maxRequests === null || tokenBatch === null) {
        err(`handover-tokens: --max-requests and --token-batch are whole numbers above 0\n`);
        return 2;
    }
    let shops;
    if (flags.has("--shop")) {
        shops = [];
        for (const s of flags.get("--shop").split(",").map((x) => x.trim()).filter(Boolean)) {
            const shop = parseShop(s);
            if (!shop) {
                err(`handover-tokens: --shop ${JSON.stringify(s.slice(0, 80))} is not a myshopify.com domain\n`);
                return 2;
            }
            shops.push(shop);
        }
        if (!shops.length) {
            err(`handover-tokens: --shop names no Shop\n`);
            return 2;
        }
    }
    const env = oneOffEnv(deps.env ?? process.env);
    const missing = ["SHOPIFY_API_KEY", "SHOPIFY_API_SECRET", TOKEN_KEYS_ENV, "DATABASE_URL"].filter((n) => !env[n]?.trim());
    const key = bools.has("--key-stdin") ? await readStdin() : (env.GADGET_API_KEY ?? "").trim();
    if (!key)
        missing.unshift("GADGET_API_KEY");
    if (missing.length) {
        err(`handover-tokens: missing ${missing.join(", ")}\n`);
        return 2;
    }
    const poolMax = env.DB_POOL_MAX?.trim();
    if (poolMax && /^\d+$/.test(poolMax) && Number(poolMax) < 2) {
        err(`handover-tokens: DB_POOL_MAX is ${poolMax}; the handover holds one connection for a Shop's refresh lock and uses another: set it to 2 or more\n`);
        return 2;
    }
    const kitApp = flags.get("--kit-app") ?? gadgetApp;
    const logger = redactLogger(pino({ level: env.LOG_LEVEL ?? "warn", base: { app: kitApp, release: releaseOf(env) } }, deps.log ?? pino.destination(2)));
    const adapter = pickAdapter(env.GLOW_ADAPTER);
    const db = await createDatabase(adapter, { appId: kitApp, release: releaseOf(env), env }, logger);
    const secrets = cliSecrets(key, env);
    try {
        const auth = new ShopifyAuth({
            db,
            logger,
            apiKey: env.SHOPIFY_API_KEY.trim(),
            apiSecret: env.SHOPIFY_API_SECRET.trim(),
            keys: env.KIT_TOKEN_KEYS,
            maxLockedCalls: 1,
            ...(deps.shopifyOrigin ? { shopify: { origin: deps.shopifyOrigin } } : {}),
        });
        const source = new GadgetInternalSource({ app: gadgetApp, environment, key, ...(deps.fetch ? { fetch: deps.fetch } : {}), attempts: 4, ...(deps.gadgetBackoffMs !== undefined ? { backoffMs: deps.gadgetBackoffMs } : {}) });
        source.setRequestGate(() => {
            const n = Object.values(source.requests()).reduce((a, b) => a + b, 0);
            if (n >= maxRequests)
                throw new GadgetSourceError(`the handover's Gadget request limit (${maxRequests}) is reached`, "REQUEST_LIMIT");
        });
        const report = await runHandover({
            app: kitApp,
            environment,
            auth,
            source,
            db,
            ...(shops ? { shops } : {}),
            tokenBatch,
            ...(deps.onBoundary ? { onBoundary: deps.onBoundary } : {}),
            progress: (line) => err(`${scrubText(line, secrets)}\n`),
            secrets,
            repointed: bools.has("--i-have-repointed"),
        });
        const json = JSON.stringify(report, null, 1);
        const reportPath = flags.get("--report");
        if (reportPath)
            writeReport(reportPath, json + "\n");
        out(json + "\n");
        const c = report.counts;
        err(`handover-tokens: ${source.label}: ${report.shops.length} Shop(s): ${Object.entries(c).map(([k, v]) => `${v} ${k}`).join(", ") || "none"}; ${report.totalGadgetRequests} Gadget request(s) of ${maxRequests} allowed\n`);
        if (c.failed)
            return 1;
        if (c.pending || c.imported || c.refreshed)
            return 1;
        if (c.needs_exchange) {
            err(`handover-tokens: ${c.needs_exchange} Shop(s) need the merchant to reopen the App (Shopify retired the Kit's refresh token: invalid_grant); run this again after they have\n`);
            return 4;
        }
        return 0;
    }
    catch (error) {
        err(`handover-tokens: ${scrubText(String(error?.message ?? error), secrets)}\n`);
        return 1;
    }
    finally {
        await db.end().catch(() => { });
    }
}
