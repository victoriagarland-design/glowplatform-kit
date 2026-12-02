import { TokenKeyError } from "../auth/errors.js";
import { withLifecycleShop } from "../compat/shopify.js";
import { q } from "../compat/sql.js";
import { recordUninstallStamp } from "../gdpr/uninstall-stamp.js";
import { INTERNAL } from "../tenancy/index.js";
import { INSTALLED, readInstallState, UNINSTALLED } from "./state.js";
export const LIFECYCLE_LOCK_CLASS = 0x4b4c4946;
export const UNINSTALLED_TOPIC = "app/uninstalled";
const UNINSTALL_ROUNDS = 3;
export const SHOP_QUERY = "{ shop { id name email contactEmail myshopifyDomain primaryDomain { host } currencyCode ianaTimezone shopOwnerName createdAt updatedAt } }";
export const SHOP_QUERY_MINIMAL = "{ shop { id name myshopifyDomain } }";
export class InstallInterruptedError extends Error {
    grantStatus = 401;
    code = "install_interrupted";
    constructor(shop, why) {
        super(`the install of ${shop} was interrupted: ${why}`);
        this.name = "InstallInterruptedError";
    }
}
function scopeList(v) {
    const parts = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.split(",") : [];
    return [...new Set(parts.map((s) => s.trim()).filter(Boolean))].sort();
}
const sameScopes = (a, b) => a.length === b.length && a.every((s, i) => s === b[i]);
export const stampOf = (info) => ({ generation: info.generation, createdAt: info.createdAt });
const sameToken = (a, b) => a === null || b === null ? a === b : a.generation === b.generation && a.createdAt === b.createdAt && a.status === b.status;
const stillGranted = (a, b) => b !== null && b.status === "active" && b.createdAt === a.createdAt && b.generation === a.generation;
export async function probe(auth, domain) {
    try {
        return await auth.probeToken(domain);
    }
    catch (error) {
        if (error instanceof TokenKeyError)
            return "unreadable";
        throw error;
    }
}
export function isStale(verdict, info, triggered) {
    if (!info || verdict === "dead")
        return false;
    const after = triggered !== null && Date.parse(info.updatedAt) > triggered;
    return verdict === "live" ? triggered === null || after : after;
}
export class ShopLifecycle {
    #d;
    #log;
    #model;
    #t;
    #flights = new Map();
    static supports(schema) {
        const model = schema.model("shopifyShop");
        return !!model && model.externalId && model.columns.has("myshopifyDomain") && model.columns.has("state");
    }
    constructor(deps) {
        this.#d = deps;
        this.#log = deps.logger.child({ module: "lifecycle" });
        const model = deps.schema.model("shopifyShop");
        const col = (key) => model?.columns.get(key)?.column;
        if (!model || !col("myshopifyDomain") || !col("state"))
            throw new Error("lifecycle: the manifest needs the shopifyShop model with myshopifyDomain and state");
        if (!model.externalId)
            throw new Error("lifecycle: shopifyShop ids must be Shopify's (an externalId model)");
        this.#model = model;
        this.#t = {
            table: q(model.table),
            id: q(col("id") ?? "id"),
            domain: q(col("myshopifyDomain")),
            state: q(col("state")),
            version: col("shopifyUpdatedAt") ? q(col("shopifyUpdatedAt")) : undefined,
            updatedAt: col("updatedAt") ? q(col("updatedAt")) : undefined,
            apiKey: col("installedViaApiKey") ? q(col("installedViaApiKey")) : undefined,
            scopes: col("grantedScopes") ? q(col("grantedScopes")) : undefined,
        };
    }
    async #row(db, domain, opts = {}) {
        const t = this.#t;
        const byId = opts.id !== undefined;
        const { rows } = await db.query(`select ${t.id}::text as id, ${t.state} as state, ${t.version ?? "null::timestamptz"} as version,
              ${t.apiKey ? `${t.apiKey}::text` : "null::text"} as api_key, ${t.scopes ?? "null"} as scopes from ${t.table}
        where lower(${t.domain}) = $1${byId ? ` or ${t.id} = $2` : ""} limit 2${opts.forUpdate ? " for update" : ""}`, byId ? [domain, opts.id] : [domain]);
        if (rows.length > 1)
            throw new Error(`lifecycle: two shopifyShop rows match ${domain}${byId ? ` or id ${opts.id}` : ""}; refusing to pick one`);
        const r = rows[0];
        return r ? { id: r.id, state: r.state, shopifyUpdatedAt: r.version, installedViaApiKey: r.api_key, grantedScopes: r.scopes } : null;
    }
    async state(domain) {
        const row = await this.#row(this.#d.runner, domain.toLowerCase());
        return row ? readInstallState(row.state) : "none";
    }
    onGrant = async (grant) => {
        const domain = grant.shop.toLowerCase();
        await this.#waitForTransition(domain);
        const row = await this.#row(this.#d.runner, domain);
        const state = row ? readInstallState(row.state) : null;
        if (state === "installed") {
            if (this.#needsRefresh(grant, row))
                await this.#refreshInstalled(domain, row);
            return;
        }
        if (state === "unknown") {
            this.#log.warn({ shop: domain, state: row.state }, "lifecycle: the Shop's state reads as neither installed nor uninstalled; left as it is");
            return;
        }
        let flight = this.#flights.get(domain);
        if (!flight) {
            flight = this.#settle(grant, domain).finally(() => this.#flights.delete(domain));
            this.#flights.set(domain, flight);
        }
        await flight;
    };
    async #settle(grant, domain) {
        const { runner } = this.#d;
        const auth = this.#d.auth();
        let info0 = await auth.info(domain);
        if ((!info0 || info0.status !== "active") && grant.reexchange) {
            await grant.reexchange();
            info0 = await auth.info(domain);
        }
        if (!info0 || info0.status !== "active")
            throw new InstallInterruptedError(domain, info0 ? `the stored token is ${info0.status}` : "no token is stored");
        const fields = await this.#installFields(domain, info0);
        const id = String(fields.id);
        let committed = false;
        try {
            return await runner.transaction(async () => {
                await this.#lock(domain);
                const info1 = await auth.info(domain);
                if (!stillGranted(info0, info1))
                    throw new InstallInterruptedError(domain, "the Shop's token changed (an app/uninstalled, or a newer grant)");
                await runner.afterCommit(() => {
                    committed = true;
                });
                const row = await this.#row(runner, domain, { id, forUpdate: true });
                const state = row ? readInstallState(row.state) : null;
                if (state === "installed")
                    return "already";
                if (state === "unknown") {
                    this.#log.warn({ shop: domain, state: row.state }, "lifecycle: the Shop's state reads as neither installed nor uninstalled; left as it is");
                    return "already";
                }
                if (row && row.id !== id)
                    throw new Error(`lifecycle: the shopifyShop row for ${domain} has id ${row.id}, but Shopify says ${id}; refusing to install over it`);
                if (!row) {
                    await this.#runAction("install", undefined, fields, id);
                    this.#log.info({ shop: domain, shopId: id }, "lifecycle: installed");
                }
                else {
                    await this.#runAction("reinstall", id, fields, id);
                    this.#log.info({ shop: domain, shopId: id }, "lifecycle: reinstalled");
                }
                await this.#ensureState(id, INSTALLED);
                return row ? "reinstalled" : "installed";
            });
        }
        catch (error) {
            if (committed) {
                this.#log.error({ shop: domain, err: error }, "lifecycle: the install committed, but its onSuccess failed");
                return "installed";
            }
            throw error;
        }
    }
    #needsRefresh(grant, row) {
        const key = this.#d.env.SHOPIFY_API_KEY;
        if (this.#t.apiKey && key && row.installedViaApiKey !== key)
            return true;
        return !!this.#t.scopes && grant.fresh;
    }
    async #refreshInstalled(domain, seen) {
        const { runner } = this.#d;
        const key = this.#d.env.SHOPIFY_API_KEY;
        const info = await this.#d.auth().info(domain);
        if (!info || info.status !== "active")
            return;
        const scopes = scopeList(info.scope);
        const stale = (row) => ({
            key: !!this.#t.apiKey && !!key && row.installedViaApiKey !== key,
            scopes: !!this.#t.scopes && scopes.length > 0 && !sameScopes(scopeList(row.grantedScopes), scopes),
        });
        const first = stale(seen);
        if (!first.key && !first.scopes)
            return;
        const changed = await runner.transaction(async () => {
            await this.#lock(domain);
            const locked = await this.#d.auth().info(domain);
            if (!locked || locked.status !== "active")
                return [];
            const lockedScopes = scopeList(locked.scope);
            const row = await this.#row(runner, domain, { forUpdate: true });
            if (!row || readInstallState(row.state) !== "installed")
                return [];
            const now = { key: stale(row).key, scopes: !!this.#t.scopes && lockedScopes.length > 0 && !sameScopes(scopeList(row.grantedScopes), lockedScopes) };
            const patch = {};
            if (now.key)
                patch.installedViaApiKey = key;
            if (now.scopes)
                patch.grantedScopes = lockedScopes;
            if (Object.keys(patch).length)
                await this.#d.api.internal.shopifyShop.update(row.id, { shopifyShop: patch });
            return Object.keys(patch);
        });
        if (changed.length)
            this.#log.info({ shop: domain, fields: changed }, "lifecycle: refreshed an installed Shop's install fields (the install action does not run again)");
    }
    async #waitForTransition(domain) {
        await this.#d.runner.query(`select pg_advisory_xact_lock_shared($1, hashtext($2))`, [LIFECYCLE_LOCK_CLASS, domain]);
    }
    async #lock(domain) {
        await this.#d.runner.query(`select pg_advisory_xact_lock($1, hashtext($2))`, [LIFECYCLE_LOCK_CLASS, domain]);
    }
    async #runAction(action, id, fields, shopId) {
        const params = { shopifyShop: fields };
        if (this.#d.actions.model("shopifyShop", action)) {
            await withLifecycleShop(shopId, () => this.#d.engine.runModelAction(this.#model, action, id, params, INTERNAL, { id: true }));
            return;
        }
        const internal = this.#d.api.internal.shopifyShop;
        if (id === undefined)
            await internal.create({ shopifyShop: fields });
        else
            await internal.update(id, { shopifyShop: fields });
    }
    async #ensureState(id, state) {
        const t = this.#t;
        await this.#d.runner.query(`update ${t.table} set ${t.state} = $2${t.updatedAt ? `, ${t.updatedAt} = now()` : ""} where ${t.id} = $1 and ${t.state} is distinct from $2`, [id, state]);
    }
    async #installFields(domain, info) {
        const auth = this.#d.auth();
        let res = await auth.graphql(domain, SHOP_QUERY);
        let shop = res.data?.shop;
        if (!shop?.id) {
            this.#log.warn({ shop: domain, errors: summarizeErrors(res.errors) }, "lifecycle: the Shop query was refused; installing with the minimal one");
            res = await auth.graphql(domain, SHOP_QUERY_MINIMAL);
            shop = res.data?.shop;
        }
        const id = gidNumber(shop?.id);
        if (!shop || !id)
            throw new Error(`lifecycle: the Admin API did not return ${domain}'s Shop id (${summarizeErrors(res.errors) ?? "no errors given"})`);
        const reported = typeof shop.myshopifyDomain === "string" ? shop.myshopifyDomain.toLowerCase() : domain;
        if (reported !== domain)
            throw new Error(`lifecycle: the Admin API answered for ${reported}, not ${domain}`);
        const candidate = {
            id,
            myshopifyDomain: domain,
            name: shop.name,
            email: shop.email,
            customerEmail: shop.contactEmail,
            domain: shop.primaryDomain?.host,
            currency: shop.currencyCode,
            ianaTimezone: shop.ianaTimezone,
            shopOwner: shop.shopOwnerName,
            shopifyCreatedAt: shop.createdAt,
            shopifyUpdatedAt: shop.updatedAt,
            grantedScopes: info.scope
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean),
            installedViaApiKey: this.#d.env.SHOPIFY_API_KEY,
            state: INSTALLED,
        };
        const fields = {};
        for (const [k, v] of Object.entries(candidate))
            if (v !== undefined && this.#model.columns.has(k))
                fields[k] = v;
        return fields;
    }
    async uninstalled(ctx) {
        const domain = ctx.shop.domain.toLowerCase();
        const auth = this.#d.auth();
        for (let round = 1; round <= UNINSTALL_ROUNDS; round++) {
            const info0 = await auth.info(domain);
            const verdict = info0 && info0.status === "active" ? await probe(auth, domain) : "dead";
            const outcome = await this.#uninstallOnce(ctx, domain, info0, verdict);
            if (outcome !== "changed") {
                const line = {
                    uninstalled: "lifecycle: uninstalled",
                    recorded: "lifecycle: app/uninstalled for a Shop with no row: recorded it as uninstalled",
                    already: "lifecycle: the Shop was already uninstalled: nothing changed",
                    stale: "lifecycle: the Shop reinstalled after this app/uninstalled was triggered: nothing changed",
                    changed: "",
                };
                ctx.logger.info({ shop: domain, outcome, probe: verdict }, line[outcome]);
                return outcome;
            }
        }
        throw new Error(`lifecycle: ${domain}'s token changed ${UNINSTALL_ROUNDS} times while app/uninstalled ran; the delivery is retried`);
    }
    async #uninstallOnce(ctx, domain, info0, verdict) {
        const { runner } = this.#d;
        const auth = this.#d.auth();
        let committed = false;
        let result = "changed";
        try {
            return await runner.transaction(async () => {
                await this.#lock(domain);
                const info1 = await auth.info(domain);
                if (!sameToken(info0, info1))
                    return "changed";
                const triggered = ctx.triggeredAt instanceof Date && !Number.isNaN(ctx.triggeredAt.getTime()) ? ctx.triggeredAt.getTime() : null;
                if (isStale(verdict, info1, triggered))
                    return (result = "stale");
                await runner.afterCommit(() => {
                    committed = true;
                });
                const row = await this.#row(runner, domain, { forUpdate: true });
                const state = row ? readInstallState(row.state) : null;
                if (!row) {
                    const id = idString(ctx.payload?.id);
                    if (id) {
                        const fields = this.#restFields(ctx.payload, { only: ["domain", "shopifyUpdatedAt"] });
                        await this.#d.api.internal.shopifyShop.create({ shopifyShop: { ...fields, id, myshopifyDomain: domain, state: UNINSTALLED } });
                        result = "recorded";
                    }
                    else
                        result = "already";
                }
                else if (state === "installed") {
                    const newer = !row.shopifyUpdatedAt || !ctx.payload?.updated_at || Date.parse(String(ctx.payload.updated_at)) >= row.shopifyUpdatedAt.getTime();
                    const fields = newer ? this.#restFields(ctx.payload) : {};
                    await this.#runAction("uninstall", row.id, { ...fields, state: UNINSTALLED }, row.id);
                    await this.#ensureState(row.id, UNINSTALLED);
                    result = "uninstalled";
                }
                else {
                    result = "already";
                }
                if (row && this.#d.cancelShopJobs) {
                    const cancelled = await this.#d.cancelShopJobs(runner, row.id);
                    if (cancelled)
                        this.#log.info({ shop: domain, cancelled }, "lifecycle: cancelled the Shop's waiting jobs");
                }
                await recordUninstallStamp(runner, domain, info1 ? stampOf(info1) : null);
                if (info1)
                    await auth.deleteShop(domain, { ifToken: stampOf(info1) });
                return result;
            });
        }
        catch (error) {
            if (committed) {
                this.#log.error({ shop: domain, err: error }, "lifecycle: the uninstall committed, but its onSuccess failed");
                return result;
            }
            throw error;
        }
    }
    #restFields(payload, opts = {}) {
        const out = {};
        if (!payload || typeof payload !== "object")
            return out;
        for (const [key, value] of Object.entries(payload)) {
            if (value === undefined)
                continue;
            const name = key === "created_at" ? "shopifyCreatedAt" : key === "updated_at" ? "shopifyUpdatedAt" : camel(key);
            if (opts.only && !opts.only.includes(name))
                continue;
            const c = this.#model.columns.get(name);
            if (!c || !plainField(c, value))
                continue;
            out[name] = value;
        }
        return out;
    }
}
const SKIP = new Set(["id", "state", "createdAt", "updatedAt", "myshopifyDomain", "grantedScopes", "installedViaApiKey"]);
function plainField(c, value) {
    if (SKIP.has(c.key))
        return false;
    if (value === null)
        return c.gadgetType !== "enum" || c.key === "currency";
    switch (c.gadgetType) {
        case "string":
        case "email":
        case "url":
            return typeof value === "string";
        case "number":
            return typeof value === "number" && Number.isFinite(value);
        case "boolean":
            return typeof value === "boolean";
        case "dateTime":
            return typeof value === "string" && !Number.isNaN(Date.parse(value));
        case "enum":
            return c.key === "currency" && typeof value === "string" && (!c.enumOptions || c.enumOptions.includes(value));
        default:
            return false;
    }
}
const camel = (s) => s.replace(/_([a-z0-9])/g, (_, ch) => ch.toUpperCase());
function idString(v) {
    const s = typeof v === "number" && Number.isFinite(v) ? String(v) : typeof v === "string" ? v.trim() : "";
    return /^\d+$/.test(s) ? s : null;
}
function gidNumber(v) {
    if (typeof v !== "string")
        return idString(v);
    const m = /^gid:\/\/shopify\/Shop\/(\d+)$/.exec(v.trim());
    return m ? m[1] : idString(v);
}
function summarizeErrors(errors) {
    if (!Array.isArray(errors))
        return errors ? String(errors).slice(0, 200) : undefined;
    return errors
        .map((e) => String(e?.message ?? e))
        .join("; ")
        .slice(0, 300);
}
