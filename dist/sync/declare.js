import { spreadOf } from "../jobs/spread.js";
import { isTopic } from "../webhooks/headers.js";
export const KNOWN_SYNC_RESOURCES = Object.freeze({
    shopifyProduct: { connection: "products", topic: "products/update", deleteTopic: "products/delete" },
    shopifyCollection: { connection: "collections", topic: "collections/update", deleteTopic: "collections/delete" },
    shopifyOrder: { connection: "orders", topic: "orders/updated", deleteTopic: "orders/delete" },
    shopifyCustomer: { connection: "customers", topic: "customers/update", deleteTopic: "customers/delete" },
    shopifyInventoryItem: { connection: "inventoryItems", topic: "inventory_items/update", deleteTopic: "inventory_items/delete" },
    shopifyLocation: { connection: "locations", topic: "locations/update", deleteTopic: "locations/delete" },
});
export const SYNC_CONNECTIONS = Object.freeze({
    products: { type: "Product", count: { field: "productsCount", createdAt: true } },
    productVariants: { type: "ProductVariant", count: { field: "productVariantsCount", createdAt: true } },
    collections: { type: "Collection", count: { field: "collectionsCount" } },
    orders: { type: "Order", count: { field: "ordersCount", createdAt: true } },
    customers: { type: "Customer", count: { field: "customersCount", createdAt: true } },
    inventoryItems: { type: "InventoryItem" },
    locations: { type: "Location", args: "includeInactive: true, includeLegacy: true", updatedAtFilter: false, count: { field: "locationsCount", lowerBound: true } },
});
export const DEFAULT_RECONCILE_CRON = "23 3 * * *";
export const DEFAULT_SWEEP_CRON = "53 3 * * 0";
export const DEFAULT_SPREAD_MS = 30 * 60 * 1000;
export const MAX_SPREAD_MS = 45 * 60 * 1000;
export function defaultSyncCrons(appId) {
    const m = spreadOf(appId, "kit.sync.nightly", 60);
    const sweep = m + 30;
    return { reconcile: `${m} 3 * * *`, sweep: `${sweep % 60} ${sweep < 60 ? 3 : 4} * * 0` };
}
export const MAX_PAGE_SIZE = 250;
const CONNECTION = /^[a-z][A-Za-z0-9]{1,63}$/;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const API_VERSION = /^(\d{4}-(01|04|07|10)|unstable)$/;
const SELECTION = /^[A-Za-z0-9_\s{}():,."'\-[\]]*$/;
export function resolveSync(options, opts = {}) {
    if (!options || typeof options !== "object")
        throw new TypeError("sync must be an object");
    if (!options.models || typeof options.models !== "object" || Array.isArray(options.models) || !Object.keys(options.models).length) {
        throw new TypeError("sync.models must name at least one model: { shopifyProduct: { ... } }");
    }
    const models = new Map();
    for (const [name, raw] of Object.entries(options.models)) {
        const spec = raw === true ? {} : raw;
        if (!spec || typeof spec !== "object")
            throw new TypeError(`sync.models.${name} must be an object or true`);
        const known = KNOWN_SYNC_RESOURCES[name];
        const connection = spec.connection ?? known?.connection;
        if (!connection)
            throw new Error(`sync.models.${name}: the Kit does not know this resource; declare its connection and topic or handler`);
        if (!CONNECTION.test(connection))
            throw new Error(`sync.models.${name}.connection must be an Admin GraphQL connection name like "products", got ${JSON.stringify(connection)}`);
        if (spec.handler !== undefined && typeof spec.handler !== "function")
            throw new TypeError(`sync.models.${name}.handler must be a function`);
        if (spec.handler !== undefined && spec.topic !== undefined)
            throw new Error(`sync.models.${name}: handler and topic are mutually exclusive`);
        const topic = spec.handler ? `kit.sync:${name}` : spec.topic ?? known?.topic;
        if (!topic || (!spec.handler && !isTopic(topic)))
            throw new Error(`sync.models.${name}.topic must be a webhook topic like "products/update", got ${JSON.stringify(topic)}`);
        const deleteTopic = spec.deleteTopic ?? known?.deleteTopic ?? null;
        if (deleteTopic !== null && !isTopic(deleteTopic))
            throw new Error(`sync.models.${name}.deleteTopic must be a webhook topic, got ${JSON.stringify(deleteTopic)}`);
        if (!spec.handler && opts.webhooks !== undefined) {
            if (!opts.webhooks?.handlers.has(topic)) {
                throw new Error(`sync.models.${name}: records are stored through the ${topic} webhook handler, which webhooks.handlers does not declare`);
            }
        }
        const fields = spec.fields ?? "";
        if (typeof fields !== "string" || !SELECTION.test(fields) || !balanced(fields)) {
            throw new Error(`sync.models.${name}.fields must be a GraphQL selection like "title handle status", got ${JSON.stringify(spec.fields)}`);
        }
        if (spec.toPayload !== undefined && typeof spec.toPayload !== "function")
            throw new TypeError(`sync.models.${name}.toPayload must be a function`);
        if (spec.query !== undefined && (typeof spec.query !== "string" || !spec.query.trim() || spec.query.length > 1000)) {
            throw new Error(`sync.models.${name}.query must be a Shopify search query of 1 to 1000 characters`);
        }
        if (spec.sweep !== undefined && typeof spec.sweep !== "boolean")
            throw new TypeError(`sync.models.${name}.sweep must be true or false`);
        if (spec.sweep === true && spec.query !== undefined) {
            throw new Error(`sync.models.${name}: sweep: true with a query is refused: the sweep deletes every row the listing did not return, and a listing filtered by ${JSON.stringify(spec.query)} leaves out records Shopify still has. Remove the query or the sweep.`);
        }
        const version = spec.version ?? "shopifyUpdatedAt";
        const rules = Object.hasOwn(SYNC_CONNECTIONS, connection) ? SYNC_CONNECTIONS[connection] : null;
        if (!FIELD_NAME.test(version))
            throw new Error(`sync.models.${name}.version must be a field name, got ${JSON.stringify(version)}`);
        models.set(name, {
            handler: spec.handler ?? null,
            name,
            connection,
            topic,
            deleteTopic,
            fields: selection(fields),
            toPayload: spec.toPayload ?? defaultPayload,
            query: spec.query ?? null,
            connectionArgs: rules?.args ?? null,
            count: rules?.count ? { field: rules.count.field, createdAt: rules.count.createdAt === true, lowerBound: rules.count.lowerBound === true } : null,
            nodeType: rules?.type ?? null,
            updatedAtFilter: spec.updatedAtFilter ?? rules?.updatedAtFilter ?? true,
            version,
            sweep: spec.sweep === false || spec.query !== undefined ? false : connection === "orders" ? "read_all_orders" : rules?.count && !rules.count.lowerBound ? true : spec.sweep === true,
        });
    }
    let apiVersion = null;
    if (options.apiVersion !== undefined) {
        if (typeof options.apiVersion !== "string" || !API_VERSION.test(options.apiVersion))
            throw new Error(`sync.apiVersion must be a Shopify API version like "2026-10", got ${JSON.stringify(options.apiVersion)}`);
        apiVersion = options.apiVersion;
    }
    const cron = (v, fallback, key) => {
        if (v === false)
            return null;
        if (v === undefined)
            return fallback;
        if (typeof v !== "string" || v.trim().split(/\s+/).length !== 5)
            throw new Error(`sync.${key} must be a five-field cron or false, got ${JSON.stringify(v)}`);
        return v;
    };
    const int = (v, fallback, min, max, key) => {
        if (v === undefined)
            return fallback;
        if (!Number.isInteger(v) || v < min || v > max)
            throw new Error(`sync.${key} must be a whole number from ${min} to ${max}, got ${JSON.stringify(v)}`);
        return v;
    };
    const defaults = opts.appId ? defaultSyncCrons(opts.appId) : null;
    const subs = options.subscriptions;
    if (subs !== undefined && (!subs || typeof subs !== "object" || !["production", "dev", "preview"].includes(subs.environment))) {
        throw new Error(`sync.subscriptions.environment must be "production", "dev" or "preview"`);
    }
    return {
        models,
        apiVersion,
        reconcileCron: cron(options.reconcileCron, defaults?.reconcile ?? DEFAULT_RECONCILE_CRON, "reconcileCron"),
        sweepCron: cron(options.sweepCron, defaults?.sweep ?? DEFAULT_SWEEP_CRON, "sweepCron"),
        spreadMs: int(options.spreadMs, DEFAULT_SPREAD_MS, 0, MAX_SPREAD_MS, "spreadMs"),
        pageSize: int(options.pageSize, MAX_PAGE_SIZE, 1, MAX_PAGE_SIZE, "pageSize"),
        bulkAbovePages: int(options.bulkAbovePages, 10, 1, 1000, "bulkAbovePages"),
        pollIntervalMs: int(options.pollIntervalMs, 10_000, 10, 600_000, "pollIntervalMs"),
        stepBudgetMs: int(options.stepBudgetMs, 60_000, 10, 600_000, "stepBudgetMs"),
        subscriptions: subs ?? null,
    };
}
function balanced(s) {
    let depth = 0;
    for (const c of s) {
        if (c === "{")
            depth++;
        if (c === "}" && --depth < 0)
            return false;
    }
    return depth === 0;
}
function selection(fields) {
    const top = new Set(topLevelNames(fields));
    return [...["id", "updatedAt"].filter((f) => !top.has(f)), fields.trim()].filter(Boolean).join(" ");
}
export function selectsField(fields, field) {
    return topLevelNames(fields).includes(field);
}
function topLevelNames(fields) {
    const out = [];
    let depth = 0;
    for (const token of fields.split(/([{}()\s,:])/)) {
        if (token === "{" || token === "(")
            depth++;
        else if (token === "}" || token === ")")
            depth--;
        else if (depth === 0 && FIELD_NAME.test(token))
            out.push(token);
    }
    return out;
}
export function legacyIdOf(gid) {
    if (typeof gid !== "string")
        return null;
    const m = /^gid:\/\/shopify\/[A-Za-z]+\/(\d+)(?:\?.*)?$/.exec(gid);
    return m ? m[1] : null;
}
export function defaultPayload(node) {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
        if (k === "id" || k === "__parentId")
            continue;
        out[k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)] = v;
    }
    const legacy = legacyIdOf(node.id);
    const n = legacy === null ? NaN : Number(legacy);
    out.id = Number.isSafeInteger(n) ? n : legacy;
    out.admin_graphql_api_id = node.id;
    return out;
}
