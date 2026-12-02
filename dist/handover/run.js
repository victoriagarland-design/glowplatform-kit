import { redactText } from "../app/request-log.js";
import { ShopifyAuthError, TokenKeyError, parseShop } from "../auth/index.js";
import { ensureKitSchema } from "../db/kit-schema.js";
import { readInstallState } from "../gdpr/state.js";
import { HANDOVER_PRESENT_SQL, HANDOVER_SCHEMA_SQL, HANDOVER_TABLE } from "./schema.js";
export const SHOP_MODEL = "shopifyShop";
export const SHOP_LIST_SELECT = ["id", "myshopifyDomain", "state"];
export const TOKEN_SELECT = ["myshopifyDomain", "state", "accessToken", "refreshToken", "accessTokenExpiresAt", "refreshTokenExpiresAt"];
export const DEFAULT_MAX_REQUESTS = 20;
export const DEFAULT_TOKEN_BATCH = 25;
export const REFRESHES = 2;
export const BOUNDARIES = ["read", "imported", "refresh1", "refresh2", "verify"];
export class HandoverError extends Error {
    step;
    code;
    constructor(step, code, message) {
        super(message);
        this.step = step;
        this.code = code;
        this.name = "HandoverError";
    }
}
const TOKEN_SHAPE_ANYWHERE = /shp(?:at|ua|rt|ca|ss|pa)_[A-Za-z0-9_-]*/g;
export function scrubText(text, secrets = [], max = 400) {
    let out = text;
    for (const s of secrets)
        if (s && s.length >= 6)
            out = out.split(s).join("[redacted]");
    out = redactText(out).replace(TOKEN_SHAPE_ANYWHERE, "[redacted]");
    return out.length > max ? `${out.slice(0, max)}…` : out;
}
export class StateStore {
    db;
    app;
    environment;
    constructor(db, app, environment) {
        this.db = db;
        this.app = app;
        this.environment = environment;
    }
    async ensureSchema() {
        try {
            await ensureKitSchema(this.db, HANDOVER_PRESENT_SQL, HANDOVER_SCHEMA_SQL);
        }
        catch (error) {
            throw new HandoverError("schema", "schema_missing", `${HANDOVER_TABLE} is missing and this role cannot create it: apply HANDOVER_SCHEMA_SQL (it is in KIT_SCHEMAS) as the schema owner first: ${scrubText(String(error?.message ?? error))}`);
        }
    }
    async many(shops) {
        const { rows } = await this.db.query(`select shop, state, refreshes from ${HANDOVER_TABLE} where app = $1 and shop = any($2::text[])`, [this.app, shops]);
        return new Map(rows.map((r) => [r.shop, r]));
    }
    async all() {
        const { rows } = await this.db.query(`select shop, state, refreshes from ${HANDOVER_TABLE} where app = $1`, [this.app]);
        return new Map(rows.map((r) => [r.shop, r]));
    }
    async seen(shop, gadgetShopId) {
        await this.db.query(`insert into ${HANDOVER_TABLE} (app, shop, gadget_environment, gadget_shop_id) values ($1, $2, $3, $4)
       on conflict (app, shop) do update set gadget_shop_id = coalesce(excluded.gadget_shop_id, ${HANDOVER_TABLE}.gadget_shop_id)
         where ${HANDOVER_TABLE}.gadget_shop_id is distinct from coalesce(excluded.gadget_shop_id, ${HANDOVER_TABLE}.gadget_shop_id)`, [this.app, shop, this.environment, gadgetShopId]);
    }
    async attempt(shop) {
        await this.db.query(`update ${HANDOVER_TABLE} set attempts = attempts + 1, updated_at = now() where app = $1 and shop = $2`, [this.app, shop]);
    }
    async put(shop, s) {
        await this.db.query(`update ${HANDOVER_TABLE} set state = $3, refreshes = coalesce($4, refreshes), failure_step = $5, failure_code = $6, failure_message = $7,
         verified_at = case when $3 = 'verified' then coalesce(verified_at, now()) else verified_at end, updated_at = now()
       where app = $1 and shop = $2`, [this.app, shop, s.state, s.refreshes ?? null, s.step ?? null, s.code ?? null, s.message ?? null]);
    }
}
function tokenSetOf(row, shop) {
    const accessToken = row.accessToken;
    if (typeof accessToken !== "string" || !accessToken)
        return null;
    const text = (v) => (typeof v === "string" && v ? v : null);
    return {
        shop,
        accessToken,
        refreshToken: text(row.refreshToken),
        accessTokenExpiresAt: text(row.accessTokenExpiresAt),
        refreshTokenExpiresAt: text(row.refreshTokenExpiresAt),
    };
}
function needsGadgetSet(info) {
    return !info || (info.source === "import" && info.status === "active");
}
export async function runHandover(o) {
    if (o.environment !== "development" && o.repointed !== true) {
        throw new HandoverError("gate", "not_repointed", `refusing: environment ${JSON.stringify(o.environment.slice(0, 40))} is not development and the caller has not repointed the Shopify App at the Kit; nothing was called`);
    }
    const states = new StateStore(o.db, o.app, o.environment);
    await states.ensureSchema();
    const say = o.progress ?? (() => { });
    const batch = Math.max(1, Math.min(250, o.tokenBatch ?? DEFAULT_TOKEN_BATCH));
    const wanted = o.shops ? [...new Set(o.shops.map((s) => parseShop(s) ?? s))] : null;
    const reports = [];
    const finish = () => {
        const counts = {};
        for (const r of reports)
            counts[r.state === "skipped" ? `skipped_${r.skipped}` : r.state] = (counts[r.state === "skipped" ? `skipped_${r.skipped}` : r.state] ?? 0) + 1;
        const gadgetRequests = o.source.requests();
        return {
            app: o.app,
            environment: o.environment,
            shops: reports,
            counts,
            gadgetRequests,
            totalGadgetRequests: Object.values(gadgetRequests).reduce((a, b) => a + b, 0),
            complete: reports.some((r) => r.state === "verified" || r.skipped === "verified") && reports.every((r) => r.state === "verified" || r.state === "skipped"),
        };
    };
    if (wanted?.length) {
        const have = await states.many(wanted);
        if (wanted.every((s) => have.get(s)?.state === "verified")) {
            for (const s of wanted)
                reports.push({ shop: s, state: "skipped", skipped: "verified" });
            say(`handover: ${wanted.length} Shop(s) already verified; nothing to do`);
            return finish();
        }
    }
    const found = [];
    let after = null;
    for (;;) {
        const page = await o.source.listPage(SHOP_MODEL, { first: 250, after, select: [...SHOP_LIST_SELECT] });
        for (const row of page.rows) {
            const shop = parseShop(row.myshopifyDomain);
            if (!shop) {
                reports.push({ shop: String(row.myshopifyDomain ?? "").slice(0, 80), state: "skipped", skipped: "bad_domain" });
                continue;
            }
            if (wanted && !wanted.includes(shop))
                continue;
            if (readInstallState(row.state) !== "installed") {
                reports.push({ shop, state: "skipped", skipped: "not_installed" });
                continue;
            }
            found.push({ id: String(row.id), shop });
        }
        if (!page.hasNextPage || !page.endCursor)
            break;
        after = page.endCursor;
    }
    if (wanted)
        for (const w of wanted)
            if (!found.some((f) => f.shop === w) && !reports.some((r) => r.shop === w))
                reports.push({ shop: w, state: "skipped", skipped: "not_requested" });
    const known = await states.all();
    const todo = [];
    for (const f of found) {
        if (known.get(f.shop)?.state === "verified") {
            reports.push({ shop: f.shop, state: "skipped", skipped: "verified" });
            continue;
        }
        await states.seen(f.shop, f.id);
        todo.push(f);
    }
    say(`handover: ${found.length} installed Shop(s) in ${o.source.label}; ${todo.length} to do, ${found.length - todo.length} already verified`);
    for (let i = 0; i < todo.length; i += batch) {
        const chunk = todo.slice(i, i + batch);
        const infos = new Map();
        for (const f of chunk)
            infos.set(f.shop, await o.auth.info(f.shop).catch(() => null));
        const needing = chunk.filter((f) => needsGadgetSet(infos.get(f.shop) ?? null));
        const sets = new Map();
        const readFailed = new Map();
        const uninstalled = new Set();
        if (needing.length) {
            try {
                const page = await o.source.listPage(SHOP_MODEL, { first: needing.length, after: null, select: [...TOKEN_SELECT], ids: needing.map((f) => f.id) });
                for (const f of needing) {
                    const row = page.rows.find((r) => parseShop(r.myshopifyDomain) === f.shop);
                    if (row && readInstallState(row.state) !== "installed")
                        uninstalled.add(f.shop);
                    else
                        sets.set(f.shop, row ? tokenSetOf(row, f.shop) : null);
                }
            }
            catch (error) {
                for (const f of needing)
                    readFailed.set(f.shop, error);
            }
        }
        for (const f of chunk) {
            if (uninstalled.has(f.shop)) {
                reports.push({ shop: f.shop, state: "skipped", skipped: "not_installed" });
                say(`handover: ${f.shop}: uninstalled since it was listed; skipped`);
                continue;
            }
            const set = sets.get(f.shop) ?? null;
            const secrets = [...(o.secrets ?? []), set?.accessToken, set?.refreshToken];
            const ctx = { step: "read" };
            try {
                if (readFailed.has(f.shop))
                    throw new HandoverError("read", "gadget_read", `could not read the token set from Gadget: ${scrubText(String(readFailed.get(f.shop)?.message ?? "unknown"), secrets)}`);
                reports.push(await handoverOne(o, states, f.shop, set, needsGadgetSet(infos.get(f.shop) ?? null), secrets, say, ctx));
            }
            catch (error) {
                reports.push(await record(states, f.shop, ctx.step, error, secrets, say));
            }
            sets.delete(f.shop);
        }
    }
    return finish();
}
async function record(states, shop, step, error, secrets, say) {
    let state = "failed";
    let code;
    let at = step;
    let message;
    if (error instanceof HandoverError) {
        ({ code, message } = error);
        at = error.step;
    }
    else if (error instanceof ShopifyAuthError) {
        code = error.code;
        message = error.message;
        if (error.code === "reauth_required")
            state = "needs_exchange";
    }
    else if (error instanceof TokenKeyError) {
        code = "token_keys";
        message = error.message;
    }
    else {
        code = error?.name === "GadgetSourceError" ? "gadget_read" : "unexpected";
        message = String(error?.message ?? "unknown error");
    }
    message = scrubText(message, secrets);
    try {
        await states.put(shop, { state, step: at, code, message });
    }
    catch {
    }
    say(`handover: ${shop}: ${state} at ${at} (${code}): ${message}`);
    return { shop, state, step: at, code, message };
}
async function handoverOne(o, states, shop, set, needsSet, secrets, say, ctx) {
    const boundary = async (b) => void (await o.onBoundary?.(b, shop));
    await states.attempt(shop);
    if (needsSet) {
        if (!set)
            throw new HandoverError("read", "no_token_set", "Gadget holds no access token for this Shop");
        await boundary("read");
        ctx.step = "import";
        let ordinal = 0;
        const onStep = async (s) => {
            if (s.kind === "imported") {
                await states.put(shop, { state: "imported", refreshes: 0 });
                say(`handover: ${shop}: imported`);
                await boundary("imported");
            }
            else {
                const n = ++ordinal;
                await states.put(shop, { state: "imported", refreshes: n });
                say(`handover: ${shop}: refresh ${n} of ${REFRESHES}`);
                await boundary(n >= REFRESHES ? "refresh2" : "refresh1");
            }
        };
        const [result] = await o.auth.importTokenSets([set], { refreshes: REFRESHES, onStep });
        if (!result)
            throw new HandoverError("import", "no_result", "the import returned nothing");
        if (result.outcome === "reauth_required")
            throw new ShopifyAuthError("reauth_required", shop, result.message ?? "Shopify refused the token set");
        if (result.outcome === "shop_unavailable")
            throw new ShopifyAuthError("shop_unavailable", shop, result.message ?? "Shopify refused the Shop");
        if (result.outcome === "failed" || result.outcome === "invalid")
            throw new HandoverError("import", result.outcome === "invalid" ? "invalid_set" : (result.code ?? "import_failed"), result.message ?? "the import failed");
    }
    ctx.step = "refresh";
    for (let i = 0; i < 6; i++) {
        const info = await o.auth.info(shop);
        if (!info)
            throw new ShopifyAuthError("no_token", shop, "the Kit holds no token set for this Shop");
        if (info.importStepsPending <= 0)
            break;
        const before = info.generation;
        if (info.kind === "non_expiring")
            await o.auth.migrate(shop, before);
        else
            await o.auth.refresh(shop, { ifGeneration: before });
        const after = await o.auth.info(shop);
        const done = REFRESHES - (after?.importStepsPending ?? 0);
        await states.put(shop, { state: "imported", refreshes: Math.max(0, done) });
        say(`handover: ${shop}: refresh ${done} of ${REFRESHES} (resumed)`);
        await boundary(done >= REFRESHES ? "refresh2" : "refresh1");
    }
    const info = await o.auth.info(shop);
    if (!info)
        throw new ShopifyAuthError("no_token", shop, "the Kit holds no token set for this Shop");
    if (info.status !== "active") {
        throw new ShopifyAuthError(info.status === "reauth_required" ? "reauth_required" : "shop_unavailable", shop, `the Kit marked this Shop ${info.status}${info.failure ? ` (${info.failure.code})` : ""}`);
    }
    await states.put(shop, { state: "refreshed", refreshes: REFRESHES });
    ctx.step = "verify";
    await boundary("verify");
    let verdict;
    try {
        verdict = await o.auth.probeToken(shop, { expectShop: true });
    }
    catch (error) {
        if (error instanceof ShopifyAuthError && error.terminal)
            throw error;
        throw new HandoverError("verify", error instanceof ShopifyAuthError ? error.code : "verify_unavailable", `could not verify: ${error.message}`);
    }
    if (verdict !== "live")
        throw new HandoverError("verify", "verify_refused", "the Admin API refused the Kit's access token for { shop { id } }");
    await states.put(shop, { state: "verified", refreshes: REFRESHES });
    say(`handover: ${shop}: verified`);
    return { shop, state: "verified", refreshes: REFRESHES };
}
