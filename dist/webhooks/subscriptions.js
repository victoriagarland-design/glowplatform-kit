import { resolveWebhooks } from "./declare.js";
import { HTTPS_PATH } from "./paths.js";
import { deliveryFor, topicEnum, webhookRegistry } from "./registry.js";
const PAGE_SIZE = 100;
const MAX_PAGES = 50;
const MUTATION_COST = 10;
const MAX_WAIT_MS = 60_000;
const STOP_CODES = new Set(["reauth_required", "shop_unavailable", "no_token", "refusal_held", "invalid_grant"]);
const LIST = `query KitWebhookSubscriptions($first: Int!, $after: String) {
  webhookSubscriptions(first: $first, after: $after) {
    nodes { id topic uri filter includeFields }
    pageInfo { hasNextPage endCursor }
  }
}`;
const CREATE = `mutation KitWebhookSubscriptionCreate($topic: WebhookSubscriptionTopic!, $webhookSubscription: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $webhookSubscription) {
    webhookSubscription { id topic uri }
    userErrors { field message }
  }
}`;
const DELETE = `mutation KitWebhookSubscriptionDelete($id: ID!) {
  webhookSubscriptionDelete(id: $id) {
    deletedWebhookSubscriptionId
    userErrors { field message }
  }
}`;
const GADGET_INGRESS_HOST = "webhooks.gadget-services.net";
export function isGadgetAppUri(uri) {
    if (typeof uri !== "string")
        return false;
    let url;
    try {
        url = new URL(uri);
    }
    catch {
        return false;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
        return false;
    const host = normalHost(url.hostname);
    if (isGadgetAppHost(host))
        return true;
    if (url.protocol !== "https:" || host !== GADGET_INGRESS_HOST || !url.pathname.startsWith("/shopify/"))
        return false;
    const domains = url.searchParams.getAll("domain");
    if (domains.length !== 1)
        return false;
    const domain = domains[0];
    let parsed;
    try {
        parsed = new URL(`https://${domain}/`);
    }
    catch {
        return false;
    }
    const domainHost = normalHost(parsed.hostname);
    return normalHost(domain) === domainHost && isGadgetAppHost(domainHost);
}
function normalHost(host) {
    return host.toLowerCase().replace(/\.$/, "");
}
function isGadgetAppHost(host) {
    return host.endsWith(".gadget.app") && host.length > ".gadget.app".length;
}
export function shopSubscriptionUri(resolved, env, appId, appUrl, devEnvironment = false) {
    if (devEnvironment) {
        if (!resolved.doors.includes("https"))
            throw new Error(`ensureShopSubscriptions: a Dev Environment takes webhooks over HTTPS, but webhooks.doors does not list "https"`);
        if (!appUrl)
            throw new Error(`ensureShopSubscriptions: a Dev Environment takes webhooks at its own host, so appUrl (SHOPIFY_APP_URL) is required`);
    }
    else {
        const d = deliveryFor(resolved, env, appId);
        if (d.kind === "pubsub")
            return d.uri;
        if (!appUrl)
            throw new Error(`ensureShopSubscriptions: the ${env} environment delivers to the HTTPS door, so appUrl (SHOPIFY_APP_URL) is required`);
    }
    const base = new URL(appUrl);
    if (base.protocol !== "https:")
        throw new Error(`ensureShopSubscriptions: appUrl must be https, got ${base.protocol}`);
    return new URL(HTTPS_PATH, base).toString();
}
export async function ensureShopSubscriptions(shop, options) {
    const { auth, app, environment } = options;
    if (!app.webhooks)
        throw new Error(`ensureShopSubscriptions: the App ${app.id} declares no webhooks`);
    const resolved = resolveWebhooks(app.webhooks, { appId: app.id });
    const registry = webhookRegistry(resolved);
    const target = registry.shopTopics.length ? shopSubscriptionUri(resolved, environment, app.id, options.appUrl, options.devEnvironment === true) : null;
    const configTarget = options.devEnvironment ? { kind: "https" } : resolved.delivery.get(environment);
    const ownUris = new Set();
    if (configTarget?.kind === "pubsub")
        ownUris.add(configTarget.uri);
    if (configTarget?.kind === "https" && options.appUrl)
        ownUris.add(new URL(HTTPS_PATH, options.appUrl).toString());
    if (target)
        ownUris.add(target);
    const appWideEnums = new Set([...registry.appTopics.map((h) => h.topic), ...registry.complianceTopics].map(topicEnum));
    const apiVersion = options.apiVersion ?? resolved.apiVersion ?? undefined;
    const sleep = options.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const now = options.now ?? Date.now;
    const maxRetries = options.maxRetries ?? 5;
    const dryRun = options.dryRun === true;
    const configDeployed = options.configDeployed === true;
    let calls = 0;
    let bucket = null;
    async function call(query, variables, cost) {
        for (let attempt = 0;; attempt++) {
            if (bucket && bucket.rate > 0) {
                const available = bucket.available + ((now() - bucket.at) / 1000) * bucket.rate;
                if (available < cost)
                    await sleep(Math.min(MAX_WAIT_MS, Math.ceil(((cost - available) / bucket.rate) * 1000)));
            }
            calls++;
            let res;
            try {
                res = await auth.graphql(shop, query, variables, apiVersion ? { apiVersion } : {});
            }
            catch (error) {
                const e = error;
                if (e.retryable === true && attempt < maxRetries) {
                    await sleep(Math.min(MAX_WAIT_MS, 1000 * 2 ** attempt));
                    continue;
                }
                const code = e.shopifyError === "invalid_grant" ? "invalid_grant" : typeof e.code === "string" ? e.code : "error";
                return { ok: false, code, message: String(e.message ?? error), stop: STOP_CODES.has(code) };
            }
            const costInfo = res.extensions?.cost;
            const ts = costInfo?.throttleStatus;
            if (ts && typeof ts.currentlyAvailable === "number" && typeof ts.restoreRate === "number") {
                bucket = { available: ts.currentlyAvailable, rate: ts.restoreRate, at: now() };
            }
            if (res.errors !== undefined && res.errors !== null) {
                const errors = Array.isArray(res.errors) ? res.errors : [{ message: res.errors }];
                if (errors.length) {
                    const throttled = errors.some((e) => e?.extensions?.code === "THROTTLED");
                    if (throttled && attempt < maxRetries) {
                        const requested = costInfo?.requestedQueryCost ?? cost;
                        const deficit = ts && typeof ts.currentlyAvailable === "number" ? requested - ts.currentlyAvailable : requested;
                        const rate = ts?.restoreRate && ts.restoreRate > 0 ? ts.restoreRate : 50;
                        await sleep(Math.min(MAX_WAIT_MS, Math.max(1000, Math.ceil((deficit / rate) * 1000))));
                        bucket = null;
                        continue;
                    }
                    const first = errors[0];
                    const code = throttled ? "THROTTLED" : typeof first?.extensions?.code === "string" ? first.extensions.code : "graphql_error";
                    return { ok: false, code, message: errors.map((e) => String(e?.message ?? "")).join("; "), stop: false };
                }
            }
            return { ok: true, data: res.data };
        }
    }
    const base = { shop, dryRun, plan: [], results: [], kept: [], doubled: [] };
    const listed = [];
    const seenIds = new Set();
    const seenCursors = new Set();
    let after = null;
    for (let page = 0;; page++) {
        if (page >= MAX_PAGES) {
            return { ...base, ok: false, listed: listed.length, calls, error: { code: "too_many_subscriptions", message: `more than ${MAX_PAGES * PAGE_SIZE} subscriptions listed` } };
        }
        const r = await call(LIST, { first: PAGE_SIZE, after }, 2 + PAGE_SIZE);
        if (!r.ok)
            return { ...base, ok: false, listed: listed.length, calls, error: { code: r.code, message: r.message } };
        const conn = r.data?.webhookSubscriptions;
        if (!conn || !Array.isArray(conn.nodes)) {
            return { ...base, ok: false, listed: listed.length, calls, error: { code: "invalid_response", message: "webhookSubscriptions answered without nodes" } };
        }
        for (const n of conn.nodes) {
            if (seenIds.has(n.id))
                continue;
            seenIds.add(n.id);
            listed.push({ id: n.id, topic: n.topic, uri: n.uri, filter: n.filter ?? null, includeFields: n.includeFields ?? [] });
        }
        if (!conn.pageInfo?.hasNextPage)
            break;
        after = conn.pageInfo.endCursor ?? null;
        if (!after)
            return { ...base, ok: false, listed: listed.length, calls, error: { code: "invalid_response", message: "hasNextPage without an endCursor" } };
        if (seenCursors.has(after)) {
            return { ...base, ok: false, listed: listed.length, calls, error: { code: "invalid_response", message: `webhookSubscriptions answered the cursor ${after} twice: the list is not advancing` } };
        }
        seenCursors.add(after);
    }
    const plan = [];
    for (const h of registry.shopTopics) {
        const e = topicEnum(h.topic);
        if (!listed.some((s) => s.topic === e && s.uri === target))
            plan.push({ action: "create", topic: h.topic, uri: target, filter: h.filter, includeFields: h.includeFields });
    }
    const kept = [];
    const doubled = [];
    for (const s of listed) {
        if (isGadgetAppUri(s.uri))
            plan.push({ action: "delete", id: s.id, topic: s.topic, uri: s.uri });
        else {
            kept.push(s);
            if (appWideEnums.has(s.topic) && ownUris.has(s.uri))
                doubled.push(s);
        }
    }
    if (dryRun)
        return { ...base, ok: true, listed: listed.length, plan, kept, doubled, calls };
    const results = [];
    const failedCreates = new Set();
    let stopped = null;
    for (const a of plan) {
        if (a.action === "create") {
            if (stopped) {
                failedCreates.add(topicEnum(a.topic));
                results.push({ action: "create", topic: a.topic, uri: a.uri, status: "skipped", error: stopped });
                continue;
            }
            const input = { uri: a.uri, format: "JSON" };
            if (a.filter !== null)
                input.filter = a.filter;
            if (a.includeFields !== null)
                input.includeFields = [...a.includeFields];
            const r = await call(CREATE, { topic: topicEnum(a.topic), webhookSubscription: input }, MUTATION_COST);
            const outcome = mutationOutcome(r, (d) => d?.webhookSubscriptionCreate, (p) => p?.webhookSubscription?.id);
            if (outcome.status !== "done")
                failedCreates.add(topicEnum(a.topic));
            if (!r.ok && r.stop)
                stopped = { code: r.code, message: `not attempted: an earlier call failed with ${r.code}` };
            results.push({ action: "create", topic: a.topic, uri: a.uri, ...outcome });
        }
        else {
            if (!configDeployed) {
                results.push({
                    action: "delete",
                    topic: a.topic,
                    uri: a.uri,
                    id: a.id,
                    status: "skipped",
                    error: {
                        code: "config_not_confirmed",
                        message: "kept: configDeployed is not set, so Gadget may still be serving this App and this may be how it receives the topic",
                    },
                });
                continue;
            }
            if (stopped) {
                results.push({ action: "delete", topic: a.topic, uri: a.uri, id: a.id, status: "skipped", error: stopped });
                continue;
            }
            if (failedCreates.has(a.topic)) {
                results.push({
                    action: "delete",
                    topic: a.topic,
                    uri: a.uri,
                    id: a.id,
                    status: "skipped",
                    error: { code: "create_failed", message: "kept: this topic's new subscription was not created, so deleting this one would leave the topic with none" },
                });
                continue;
            }
            const r = await call(DELETE, { id: a.id }, MUTATION_COST);
            const outcome = mutationOutcome(r, (d) => d?.webhookSubscriptionDelete, (p) => p?.deletedWebhookSubscriptionId ?? undefined);
            if (!r.ok && r.stop)
                stopped = { code: r.code, message: `not attempted: an earlier call failed with ${r.code}` };
            results.push({ action: "delete", topic: a.topic, uri: a.uri, ...outcome, id: a.id });
        }
    }
    return { ...base, ok: results.every((r) => r.status === "done"), listed: listed.length, plan, results, kept, doubled, calls };
}
function mutationOutcome(r, payload, idOf) {
    if (!r.ok)
        return { status: "failed", error: { code: r.code, message: r.message } };
    const p = payload(r.data);
    if (!p)
        return { status: "failed", error: { code: "invalid_response", message: "the mutation answered without a payload" } };
    const userErrors = p.userErrors ?? [];
    if (userErrors.length) {
        const first = userErrors[0];
        return {
            status: "failed",
            error: { code: "user_error", message: userErrors.map((u) => u.message ?? "").join("; "), ...(first.field ? { field: first.field } : {}) },
        };
    }
    const id = idOf(p);
    if (!id)
        return { status: "failed", error: { code: "invalid_response", message: "the mutation answered without an id" } };
    return { status: "done", id };
}
