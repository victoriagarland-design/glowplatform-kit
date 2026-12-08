import { devEnvironmentOf } from "../config/env.js";
import { isTopic } from "./headers.js";
import { HTTPS_PATH } from "./paths.js";
import { DEFAULT_HANDLER_TIMEOUT_MS } from "./store.js";
import { COMPLIANCE_TOPICS } from "./types.js";
export const WEBHOOK_DOORS = Object.freeze(["pubsub", "https"]);
const MAX_TIMEOUT_MS = 60 * 60 * 1000;
export const SHOPIFY_CONFIG_ENVS = Object.freeze(["production", "dev", "preview"]);
export const DEFAULT_PUBSUB_PROJECTS = Object.freeze({
    production: "glow-platform-prod-vg",
    dev: "glow-platform-dev-vg",
    preview: "glow-platform-dev-vg",
});
const PUBSUB_TOPIC = /^(?!goog)[A-Za-z][A-Za-z0-9\-_.~+%]{2,254}$/;
const TOPIC_SUFFIX = "[a-z0-9]{8,32}";
const PLATFORM_APP_ID = /^[a-z][a-z0-9]{2,19}$/;
const GCP_PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const API_VERSION = /^(\d{4}-(01|04|07|10)|unstable)$/;
const INCLUDE_FIELD = /^[A-Za-z0-9_.]{1,100}$/;
const MAX_FILTER = 1000;
export function resolveWebhooks(options, opts = {}) {
    if (!options || typeof options !== "object")
        throw new TypeError("webhooks must be an object");
    const handlers = new Map();
    for (const [topic, spec] of Object.entries(options.handlers ?? {})) {
        if (!isTopic(topic))
            throw new Error(`webhooks: ${JSON.stringify(topic)} is not a Shopify topic (lower case, like "products/update")`);
        const s = typeof spec === "function" ? { handler: spec } : spec;
        if (!s || typeof s !== "object" || typeof s.handler !== "function")
            throw new TypeError(`webhooks: the handler for ${topic} must be a function or { handler }`);
        if (s.ordered !== undefined && s.ordered !== "shop")
            throw new Error(`webhooks: ${topic}: ordered must be "shop" when set, got ${JSON.stringify(s.ordered)}`);
        if (s.transactional !== undefined && typeof s.transactional !== "boolean")
            throw new TypeError(`webhooks: ${topic}: transactional must be a boolean`);
        const timeoutMs = s.timeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS;
        if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT_MS) {
            throw new Error(`webhooks: ${topic}: timeoutMs must be a whole number of ms from 1 to ${MAX_TIMEOUT_MS}, got ${JSON.stringify(s.timeoutMs)}`);
        }
        const subscription = s.subscription ?? "app";
        if (subscription !== "app" && subscription !== "shop")
            throw new Error(`webhooks: ${topic}: subscription must be "app" or "shop", got ${JSON.stringify(s.subscription)}`);
        const filter = resolveFilter(topic, s.filter);
        const includeFields = resolveIncludeFields(topic, s.includeFields);
        if (COMPLIANCE_TOPICS.includes(topic) && (subscription !== "app" || filter !== null || includeFields !== null)) {
            throw new Error(`webhooks: ${topic} is a compliance topic: Shopify takes it only as compliance_topics in the app config, with no filter or includeFields`);
        }
        handlers.set(topic, { topic, handler: s.handler, ordered: s.ordered === "shop", transactional: s.transactional === true, timeoutMs, subscription, filter, includeFields });
    }
    const doors = options.doors ?? WEBHOOK_DOORS;
    if (!Array.isArray(doors))
        throw new TypeError(`webhooks: doors must be a list of ${WEBHOOK_DOORS.join(", ")}`);
    for (const d of doors) {
        if (!WEBHOOK_DOORS.includes(d))
            throw new Error(`webhooks: unknown door ${JSON.stringify(d)} (expected ${WEBHOOK_DOORS.join(" or ")})`);
    }
    const mounted = Object.freeze([...new Set(doors)]);
    const delivery = resolveDelivery(options.delivery, mounted, opts.appId);
    let apiVersion = null;
    if (options.apiVersion !== undefined) {
        if (typeof options.apiVersion !== "string" || !API_VERSION.test(options.apiVersion)) {
            throw new Error(`webhooks: apiVersion must be a Shopify API version like "2026-10", got ${JSON.stringify(options.apiVersion)}`);
        }
        apiVersion = options.apiVersion;
    }
    const accept = options.acceptApiVersions ?? [];
    if (!Array.isArray(accept) || accept.some((v) => typeof v !== "string" || !API_VERSION.test(v))) {
        throw new Error(`webhooks: acceptApiVersions must be a list of Shopify API versions like "2026-07", got ${JSON.stringify(options.acceptApiVersions)}`);
    }
    if (accept.length && apiVersion === null)
        throw new Error("webhooks: acceptApiVersions needs apiVersion: it lists the versions taken besides it");
    const acceptApiVersions = Object.freeze([...new Set(accept)].filter((v) => v !== apiVersion));
    const declaredDelivery = new Set(Object.keys(options.delivery ?? {}));
    return { handlers, doors: mounted, delivery, apiVersion, acceptApiVersions, declaredDelivery };
}
function topicNamedForApp(topic, appId) {
    const m = new RegExp(`^(.+)-shopify-${TOPIC_SUFFIX}$`).exec(topic);
    return !!m && (m[1] === appId || PLATFORM_APP_ID.test(m[1]));
}
export function isPlatformAppId(id) {
    return PLATFORM_APP_ID.test(id);
}
export function isPlatformAppTopic(topic, id) {
    return isPlatformAppId(id) && new RegExp(`^${id}-shopify-${TOPIC_SUFFIX}$`).test(topic);
}
export function platformTopicShape(id) {
    return `${id}-shopify-<8 to 32 lower-case letters or digits>`;
}
export function platformAppIdOf(env) {
    const explicit = env.GLOW_APP_ID?.trim();
    if (explicit) {
        if (!isPlatformAppId(explicit))
            throw new Error(`GLOW_APP_ID=${JSON.stringify(explicit)} is not a Platform App id (3 to 20 lower-case letters or digits, starting with a letter)`);
        return explicit;
    }
    const m = /^a-([a-z][a-z0-9]{2,19})$/.exec(env.K_SERVICE?.trim() ?? "");
    return m ? m[1] : null;
}
export function checkTopicBelongsToApp(resolved, env) {
    if (devEnvironmentOf(env))
        return;
    const id = platformAppIdOf(env);
    const glowEnv = env.GLOW_ENV?.trim();
    const own = id && glowEnv ? resolved.delivery.get(glowEnv) : undefined;
    if (!id || own?.kind !== "pubsub")
        return;
    if (!isPlatformAppTopic(own.topic, id)) {
        throw new Error(`webhooks: delivery.${glowEnv}.pubsubTopic is ${JSON.stringify(own.topic)}, but this App runs as Platform id ${id}: its topic is named ${platformTopicShape(id)} ` +
            "(the one the Platform created for it)");
    }
}
function resolveFilter(topic, filter) {
    if (filter === undefined)
        return null;
    if (typeof filter !== "string" || !filter.trim() || filter.length > MAX_FILTER || /[\u0000-\u001f\u007f]/.test(filter)) {
        throw new Error(`webhooks: ${topic}: filter must be a one-line Shopify search query of 1 to ${MAX_FILTER} characters`);
    }
    return filter;
}
function resolveIncludeFields(topic, fields) {
    if (fields === undefined)
        return null;
    if (!Array.isArray(fields) || fields.length === 0) {
        throw new Error(`webhooks: ${topic}: includeFields must be a non-empty list of payload fields (leave it out to receive every field)`);
    }
    const out = [];
    for (const f of fields) {
        if (typeof f !== "string" || !INCLUDE_FIELD.test(f))
            throw new Error(`webhooks: ${topic}: includeFields entry ${JSON.stringify(f)} is not a payload field name`);
        if (!out.includes(f))
            out.push(f);
    }
    if (!out.includes("updated_at"))
        out.push("updated_at");
    if (!out.includes("admin_graphql_api_id"))
        out.push("admin_graphql_api_id");
    return Object.freeze(out);
}
function resolveDelivery(declared, doors, appId) {
    const out = new Map();
    if (declared !== undefined && (!declared || typeof declared !== "object" || Array.isArray(declared))) {
        throw new TypeError(`webhooks: delivery must be an object keyed by ${SHOPIFY_CONFIG_ENVS.join(", ")}`);
    }
    for (const [env, d] of Object.entries(declared ?? {})) {
        if (!SHOPIFY_CONFIG_ENVS.includes(env))
            throw new Error(`webhooks: delivery: unknown environment ${JSON.stringify(env)} (expected ${SHOPIFY_CONFIG_ENVS.join(", ")})`);
        const e = env;
        if (!d || typeof d !== "object")
            throw new TypeError(`webhooks: delivery.${e} must be { pubsubTopic } or { door: "https" }`);
        if ("door" in d) {
            if (d.door !== "https" || Object.keys(d).length !== 1)
                throw new Error(`webhooks: delivery.${e} must be { pubsubTopic } or { door: "https" }`);
            if (!doors.includes("https"))
                throw new Error(`webhooks: delivery.${e} uses the HTTPS door, which webhooks.doors does not mount`);
            out.set(e, httpsDelivery());
            continue;
        }
        const { pubsubTopic, pubsubProject, ...rest } = d;
        if (Object.keys(rest).length)
            throw new Error(`webhooks: delivery.${e}: unknown option ${Object.keys(rest).map((k) => JSON.stringify(k)).join(", ")}`);
        if (typeof pubsubTopic !== "string" || !PUBSUB_TOPIC.test(pubsubTopic))
            throw new Error(`webhooks: delivery.${e}.pubsubTopic must be a Pub/Sub topic id, got ${JSON.stringify(pubsubTopic)}`);
        if (appId !== undefined && !topicNamedForApp(pubsubTopic, appId)) {
            throw new Error(`webhooks: delivery.${e}.pubsubTopic must be named <id>-shopify-<8 to 32 lower-case letters or digits>, where <id> is ${appId} or the App's Platform id ` +
                `(3 to 20 lower-case letters or digits), got ${JSON.stringify(pubsubTopic)}`);
        }
        const project = pubsubProject ?? DEFAULT_PUBSUB_PROJECTS[e];
        if (typeof project !== "string" || !GCP_PROJECT.test(project))
            throw new Error(`webhooks: delivery.${e}.pubsubProject must be a Google Cloud project id, got ${JSON.stringify(pubsubProject)}`);
        if (!doors.includes("pubsub"))
            throw new Error(`webhooks: delivery.${e} uses the Pub/Sub door, which webhooks.doors does not mount`);
        out.set(e, { kind: "pubsub", project, topic: pubsubTopic, uri: `pubsub://${project}:${pubsubTopic}` });
    }
    if (!out.has("preview") && doors.includes("https"))
        out.set("preview", httpsDelivery());
    return out;
}
function httpsDelivery() {
    return { kind: "https", path: HTTPS_PATH, uri: HTTPS_PATH };
}
export const WEBHOOKS_CUTOVER = "WEBHOOKS_CUTOVER";
export function selectDoors(resolved, env) {
    const cutover = env.WEBHOOKS_CUTOVER?.trim().toLowerCase() || "off";
    if (cutover !== "on" && cutover !== "off")
        throw new Error(`${WEBHOOKS_CUTOVER}=${JSON.stringify(env.WEBHOOKS_CUTOVER)} must be on or off`);
    const devEnvironment = devEnvironmentOf(env);
    if (devEnvironment) {
        if (!resolved.doors.includes("https")) {
            throw new Error(`webhooks: this is Dev Environment ${devEnvironment}, which takes webhooks only over HTTPS at its own host, but webhooks.doors does not list "https"; add it`);
        }
        return { doors: ["https"], why: `Dev Environment ${devEnvironment} takes webhooks over HTTPS at its own host` };
    }
    if (resolved.doors.length < 2)
        return { doors: resolved.doors, why: "the only door webhooks.doors lists" };
    if (cutover === "on")
        return { doors: resolved.doors, why: `${WEBHOOKS_CUTOVER}=on` };
    const glowEnv = env.GLOW_ENV?.trim();
    const own = glowEnv ? resolved.delivery.get(glowEnv) : undefined;
    if (own)
        return { doors: [own.kind], why: `GLOW_ENV=${glowEnv} delivers ${own.kind === "pubsub" ? "through Pub/Sub" : "over HTTPS"}` };
    const used = new Set([...resolved.declaredDelivery].map((e) => resolved.delivery.get(e).kind));
    const [only] = used;
    if (used.size === 1 && only)
        return { doors: [only], why: `every declared delivery uses the ${only} door` };
    if (used.size === 0)
        return { doors: resolved.doors, why: "no delivery declared" };
    const each = [...resolved.declaredDelivery].map((e) => `${e}: ${resolved.delivery.get(e).kind}`).join(", ");
    throw new Error(`webhooks: the declared deliveries use both doors (${each}); set GLOW_ENV to this environment so only its door is mounted, or ${WEBHOOKS_CUTOVER}=on to mount both while subscriptions move`);
}
