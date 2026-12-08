import { createHash, timingSafeEqual } from "node:crypto";
import { readInstallState } from "../gdpr/state.js";
export const INTEL_KEY_ENV = "INTEL_API_KEY";
export const INTEL_KEY_ENV_OLD = "GLOW_INTEL_API_KEY";
export function intelKey(env) {
    const key = env[INTEL_KEY_ENV]?.trim();
    if (key)
        return { key, name: INTEL_KEY_ENV };
    const old = env[INTEL_KEY_ENV_OLD]?.trim();
    return old ? { key: old, name: INTEL_KEY_ENV_OLD } : { key: undefined, name: INTEL_KEY_ENV };
}
export const INTEL_KEY_HEADER = "x-glow-intel-key";
export const INTEL_EXPORT_PATH = "/intel-export";
export const INTEL_PAGE_SIZE = 250;
export const INTEL_KEY_MIN_LENGTH = 32;
const MAX_PAGES = 400;
const FIELDS = {
    name: "shopName",
    email: "email",
    country: "country",
    currency: "currency",
    planName: "shopifyPlanName",
    ianaTimezone: "ianaTimezone",
    shopifyCreatedAt: "shopifyCreatedAt",
    onboardingCompletedAt: "onboardingCompletedAt",
    marketingEmailOptIn: "marketingEmailOptIn",
};
const DATE_FIELDS = new Set(["shopifyCreatedAt", "onboardingCompletedAt"]);
export function validateIntelExport(options) {
    if (!options || typeof options !== "object")
        throw new Error("intelExport must be an object ({} turns the route on)");
    const unknown = Object.keys(options).filter((k) => !["app", "featureUsage", "prepareFeatureUsage"].includes(k));
    if (unknown.length)
        throw new Error(`intelExport: unknown option ${unknown.map((k) => JSON.stringify(k)).join(", ")} (known: app, featureUsage, prepareFeatureUsage)`);
    if (options.app !== undefined && (typeof options.app !== "string" || !options.app.trim()))
        throw new Error("intelExport.app must be a non-empty string");
    if (options.prepareFeatureUsage !== undefined && typeof options.prepareFeatureUsage !== "function")
        throw new Error("intelExport.prepareFeatureUsage must be a function");
    if (options.prepareFeatureUsage && options.featureUsage)
        throw new Error("intelExport: use featureUsage or prepareFeatureUsage, not both");
    if (options.featureUsage !== undefined && typeof options.featureUsage !== "function")
        throw new Error("intelExport.featureUsage must be a function");
}
const digest = (s) => createHash("sha256").update(s).digest();
export function intelKeyMatches(provided, expected) {
    if (typeof provided !== "string" || !provided || !expected)
        return false;
    return timingSafeEqual(digest(provided), digest(expected));
}
const iso = (v) => {
    if (v === null || v === undefined || v === "")
        return null;
    const d = v instanceof Date ? v : new Date(v);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
};
function validSince(value) {
    if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value))
        return false;
    const day = value.slice(0, 10);
    const date = new Date(day);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day && Number.isFinite(Date.parse(value));
}
const isPlainObject = (v) => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Map);
function usageById(answer) {
    const out = new Map();
    if (answer === undefined || answer === null)
        return out;
    const entries = answer instanceof Map ? [...answer.entries()] : typeof answer === "object" && !Array.isArray(answer) ? Object.entries(answer) : null;
    if (!entries)
        throw new Error("intelExport.featureUsage must answer a Map or an object from Shop id to that Shop's numbers");
    for (const [id, value] of entries) {
        if (!isPlainObject(value))
            throw new Error(`intelExport.featureUsage: the value for Shop ${String(id)} must be a plain object, got ${Array.isArray(value) ? "an array" : value === null ? "null" : typeof value}`);
        out.set(String(id), value);
    }
    return out;
}
const str = (v) => (v === null || v === undefined ? null : String(v));
export function intelExportModule(options) {
    return {
        name: "intel-export",
        register(kit) {
            const logger = kit.logger.child({ module: "intel-export" });
            const appName = options.app ?? kit.app.id;
            const columns = kit.app.compat?.manifest.models.shopifyShop?.columns;
            if (!columns)
                throw new Error("intelExport needs the App's compat manifest with a shopifyShop model (the Shops it lists)");
            const present = Object.keys(FIELDS).filter((f) => f in columns);
            if (!("myshopifyDomain" in columns))
                throw new Error("intelExport: the shopifyShop model has no myshopifyDomain field");
            const select = { id: true, myshopifyDomain: true, state: true };
            for (const f of present)
                select[f] = true;
            const configured = intelKey(kit.env);
            if ((configured.key?.length ?? 0) < INTEL_KEY_MIN_LENGTH)
                logger.warn(`intelExport requires ${configured.name} with at least ${INTEL_KEY_MIN_LENGTH} characters: GET ${INTEL_EXPORT_PATH} answers 404 until configured`);
            if (configured.name === INTEL_KEY_ENV_OLD)
                logger.warn(`intelExport reads its key from ${INTEL_KEY_ENV_OLD}, which is deprecated: set ${INTEL_KEY_ENV} instead (the Platform reserves the GLOW_ prefix; a later minor stops reading the old name)`);
            const shopModel = () => kit.api.internal.shopifyShop;
            kit.fastify.get(INTEL_EXPORT_PATH, async (request, reply) => {
                const { key } = intelKey(kit.env);
                if (!key || key.length < INTEL_KEY_MIN_LENGTH)
                    return reply.callNotFound();
                reply.header("Cache-Control", "private, no-store");
                if (!intelKeyMatches(request.headers[INTEL_KEY_HEADER], key))
                    return reply.code(401).send({ error: "Unauthorized" });
                const query = request.query;
                const since = typeof query?.since === "string" ? query.since : undefined;
                if (query?.since !== undefined && (!since || !validSince(since)))
                    return reply.code(400).send({ error: "since must be an ISO date or timestamp" });
                try {
                    const featureUsage = options.prepareFeatureUsage ? await options.prepareFeatureUsage({ api: kit.api, since, logger: kit.logger }) : options.featureUsage;
                    if (featureUsage !== undefined && typeof featureUsage !== "function")
                        throw new Error("intelExport.prepareFeatureUsage must return a function");
                    const shops = [];
                    let page = await shopModel().findMany({ first: INTEL_PAGE_SIZE, select });
                    for (let n = 0;; n++) {
                        if (n >= MAX_PAGES)
                            throw new Error(`more than ${MAX_PAGES * INTEL_PAGE_SIZE} shops`);
                        const rows = [...page].filter((r) => typeof r.myshopifyDomain === "string" && r.myshopifyDomain.trim() !== "");
                        const batch = rows.map((r) => ({ id: String(r.id), myshopifyDomain: String(r.myshopifyDomain), installed: readInstallState(r.state) === "installed" }));
                        const usage = rows.length && featureUsage ? usageById(await featureUsage({ shops: batch, api: kit.api, since, logger: kit.logger })) : undefined;
                        const usageOf = (id) => usage?.get(id) ?? {};
                        rows.forEach((r, i) => {
                            const rec = {
                                myshopifyDomain: batch[i].myshopifyDomain,
                                shopName: null,
                                email: null,
                                country: null,
                                currency: null,
                                shopifyPlanName: null,
                                ianaTimezone: null,
                                shopifyCreatedAt: null,
                                onboardingCompletedAt: null,
                                marketingEmailOptIn: null,
                            };
                            for (const f of present) {
                                const out = FIELDS[f];
                                const v = r[f];
                                rec[out] = DATE_FIELDS.has(out) ? iso(v) : out === "marketingEmailOptIn" ? (typeof v === "boolean" ? v : null) : str(v);
                            }
                            rec.featureUsage = usageOf(batch[i].id);
                            rec.installed = batch[i].installed;
                            shops.push(rec);
                        });
                        if (!page.hasNextPage)
                            break;
                        page = await page.nextPage();
                    }
                    const payload = { app: appName, generatedAt: new Date().toISOString(), shops };
                    return reply.code(200).send(payload);
                }
                catch (error) {
                    logger.error({ err: error }, "intel-export failed");
                    return reply.code(500).send({ error: "Internal error" });
                }
            });
        },
    };
}
