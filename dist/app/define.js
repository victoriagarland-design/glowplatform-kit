import path from "node:path";
import { resolveSync } from "../sync/declare.js";
import { lifecycleHandlers } from "../lifecycle/module.js";
import { UNINSTALLED_TOPIC } from "../lifecycle/service.js";
import { resolveWebhooks } from "../webhooks/declare.js";
import { COMPLIANCE_TOPICS } from "../webhooks/types.js";
import { complianceHandlers, createGdprRuntimes, gdprModule } from "../gdpr/module.js";
import { resolveRedaction } from "../gdpr/map.js";
import { billingModule } from "../billing/module.js";
import { validateBilling } from "../billing/plans.js";
import { intelExportModule, validateIntelExport } from "../intel-export/index.js";
const APP_ID = /^[a-z][a-z0-9-]{1,39}$/;
export function defineApp(options) {
    if (!options || typeof options !== "object")
        throw new TypeError("defineApp needs an options object");
    if (!APP_ID.test(options.id ?? "")) {
        throw new Error(`defineApp: id must match ${APP_ID} (got ${JSON.stringify(options.id)})`);
    }
    for (const name of options.requiredEnv ?? []) {
        if (!/^[A-Z][A-Z0-9_]*$/.test(name))
            throw new Error(`defineApp: requiredEnv entry ${JSON.stringify(name)} is not an env var name`);
    }
    if (options.admin && !options.admin.dist)
        throw new Error("defineApp: admin.dist is required when admin is set");
    const signal = options.admin?.mountSignal;
    if (signal !== undefined && signal !== "auto" && signal !== "explicit") {
        throw new Error(`defineApp: admin.mountSignal must be "auto" or "explicit", got ${JSON.stringify(signal)}`);
    }
    const bridge = options.admin?.appBridge;
    if (bridge !== undefined && typeof bridge !== "boolean") {
        if (!bridge || typeof bridge !== "object" || (bridge.apiKeyEnv !== undefined && !/^[A-Z][A-Z0-9_]*$/.test(bridge.apiKeyEnv))) {
            throw new Error(`defineApp: admin.appBridge must be a boolean or { apiKeyEnv: "<ENV_NAME>" }`);
        }
    }
    const preload = options.admin?.preload;
    if (preload !== undefined && typeof preload !== "boolean" && !(Array.isArray(preload) && preload.every((k) => typeof k === "string" && k))) {
        throw new Error("defineApp: admin.preload must be a boolean or a list of Vite manifest keys");
    }
    if (options.seed !== undefined && typeof options.seed !== "function")
        throw new Error("defineApp: seed must be a function: async ({ db, logger }) => { ... }");
    let webhooks = options.webhooks;
    const kitModules = [];
    if (options.gdpr !== undefined || options.webhooks !== undefined) {
        const manifest = options.compat?.manifest;
        try {
            if (options.gdpr !== undefined && (!options.gdpr || typeof options.gdpr !== "object"))
                throw new Error("gdpr must be an object");
            if (options.gdpr !== undefined && options.webhooks === undefined)
                throw new Error("gdpr needs webhooks: the compliance topics arrive as webhooks");
            const unknown = Object.keys(options.gdpr ?? {}).filter((k) => !["redaction", "shopKeep", "onDataRequest", "purge"].includes(k));
            if (unknown.length)
                throw new Error(`gdpr: unknown option ${unknown.map((k) => JSON.stringify(k)).join(", ")} (known: redaction, shopKeep, onDataRequest, purge)`);
            if (options.gdpr?.redaction && !manifest)
                throw new Error("gdpr.redaction needs the App's compat manifest to check the map against");
            if (options.gdpr?.onDataRequest !== undefined && typeof options.gdpr.onDataRequest !== "function")
                throw new Error("gdpr.onDataRequest must be a function");
            if (manifest)
                resolveRedaction(manifest, options.gdpr ?? {});
        }
        catch (error) {
            throw new Error(`defineApp: ${error.message}`, { cause: error });
        }
    }
    if (options.webhooks !== undefined) {
        if (Object.keys(options.webhooks?.handlers ?? {}).some((t) => t.toLowerCase() === UNINSTALLED_TOPIC)) {
            throw new Error(`defineApp: ${UNINSTALLED_TOPIC} is the Kit's own (it runs the shopifyShop uninstall action and forgets the Shop's tokens); ` +
                "remove the handler and move its body into api/models/shopifyShop/actions/uninstall (run or onSuccess); see the README, \"Install lifecycle\"");
        }
        const own = Object.keys(options.webhooks?.handlers ?? {}).filter((t) => COMPLIANCE_TOPICS.includes(t.toLowerCase()));
        if (own.length) {
            throw new Error(`defineApp: ${own.join(", ")} ${own.length > 1 ? "are compliance topics" : "is a compliance topic"} the Kit handles itself; ` +
                "remove the handler and use defineApp({ gdpr: { redaction, onDataRequest } }) (see the README, \"Compliance webhooks\")");
        }
        const runtimes = createGdprRuntimes();
        webhooks = { ...options.webhooks, handlers: { ...options.webhooks.handlers, ...complianceHandlers(runtimes, options.gdpr), ...lifecycleHandlers() } };
        kitModules.push(gdprModule({ gdpr: options.gdpr, manifest: options.compat?.manifest, runtimes }));
    }
    if (options.webhooks !== undefined) {
        try {
            resolveWebhooks(webhooks, { appId: options.id });
        }
        catch (error) {
            throw new Error(`defineApp: ${error.message}`, { cause: error });
        }
    }
    if (options.sync !== undefined) {
        if (!options.webhooks)
            throw new Error("defineApp: sync stores records through the webhooks handlers; declare webhooks too");
        if (!options.compat?.shopifyAuth)
            throw new Error("defineApp: sync calls the Admin API through compat.shopifyAuth; pass it");
        try {
            resolveSync(options.sync, { webhooks: resolveWebhooks(webhooks, { appId: options.id }) });
        }
        catch (error) {
            throw new Error(`defineApp: ${error.message}`, { cause: error });
        }
    }
    if (options.billing !== undefined) {
        try {
            validateBilling(options.billing);
        }
        catch (error) {
            throw new Error(`defineApp: ${error.message}`, { cause: error });
        }
    }
    kitModules.push(billingModule(options.billing));
    if (options.intelExport !== undefined) {
        try {
            validateIntelExport(options.intelExport);
            if (!options.compat)
                throw new Error("intelExport lists the shopifyShop rows through compat; pass compat");
        }
        catch (error) {
            throw new Error(`defineApp: ${error.message}`, { cause: error });
        }
        kitModules.push(intelExportModule(options.intelExport));
    }
    return Object.freeze({
        ...options,
        ...(webhooks ? { webhooks } : {}),
        kind: "glow-kit-app",
        root: path.resolve(options.root ?? process.cwd()),
        requiredEnv: Object.freeze([...(options.requiredEnv ?? [])]),
        modules: Object.freeze([...(options.modules ?? []), ...kitModules]),
    });
}
export function isAppDefinition(value) {
    return !!value && typeof value === "object" && value.kind === "glow-kit-app";
}
