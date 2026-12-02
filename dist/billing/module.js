import { glowEnvOf } from "../config/env.js";
import { BillingRefusedError, checkAdminRequest } from "./guard.js";
const GUARDED = Symbol.for("glow-kit.billing-guard");
export function guardShopifyAuth(auth, ctx) {
    if (auth[GUARDED]) {
        Object.assign(auth[GUARDED], ctx);
        return;
    }
    const state = { ...ctx };
    Object.defineProperty(auth, GUARDED, { value: state, enumerable: false });
    const graphql = auth.graphql.bind(auth);
    auth.graphql = async (shop, query, variables, opts) => {
        checkAdminRequest(query, variables, state);
        return graphql(shop, query, variables, opts);
    };
    const client = auth.client;
    if (client && typeof client.fetch === "function") {
        const send = client.fetch.bind(client);
        client.fetch = async (url, init) => {
            if (isGraphqlJson(url) && init?.body !== undefined && init.body !== null) {
                const text = bodyText(init.body);
                let body;
                try {
                    body = JSON.parse(text);
                }
                catch {
                    body = { query: text };
                }
                if (!body || typeof body !== "object" || Array.isArray(body))
                    body = { query: text };
                checkAdminRequest(body.query, body.variables, state);
            }
            return send(url, init);
        };
    }
}
function isGraphqlJson(url) {
    try {
        const raw = url instanceof URL ? url.href : String(url);
        return new URL(raw, "https://shop.myshopify.com").pathname.endsWith("/graphql.json");
    }
    catch {
        return false;
    }
}
function bodyText(body) {
    if (typeof body === "string")
        return body;
    if (body instanceof ArrayBuffer)
        return new TextDecoder().decode(body);
    if (ArrayBuffer.isView(body))
        return new TextDecoder().decode(body);
    const kind = body?.constructor?.name ?? typeof body;
    throw new BillingRefusedError("(unread)", `the Admin GraphQL request body is a ${kind}, which the guard cannot read before it is sent; send a string`);
}
export function billingModule(billing) {
    return {
        name: "billing",
        register(kit) {
            const production = glowEnvOf(kit.env) === "production";
            const fastify = kit.fastify;
            if (!fastify.hasDecorator("shopifyAuth") || !fastify.shopifyAuth) {
                if (billing)
                    kit.logger.warn({ module: "billing" }, "billing: plans are declared but the App has no shopifyAuth module, so there is no Admin client to guard");
                return;
            }
            guardShopifyAuth(fastify.shopifyAuth, { billing, production });
        },
    };
}
