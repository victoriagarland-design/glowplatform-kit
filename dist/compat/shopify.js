import { AsyncLocalStorage } from "node:async_hooks";
import { TenancyError } from "../tenancy/index.js";
import { q } from "./sql.js";
const lifecycleShop = new AsyncLocalStorage();
export function withLifecycleShop(shopId, fn) {
    return lifecycleShop.run({ shopId, taken: false }, fn);
}
function takeLifecycleShop() {
    const named = lifecycleShop.getStore();
    if (!named || named.taken)
        return undefined;
    named.taken = true;
    return named.shopId;
}
export function shopLookup(schema, runner) {
    const shop = schema.model("shopifyShop");
    const domain = shop?.columns.get("myshopifyDomain");
    if (!shop || !domain)
        throw new Error("compat: Shopify auth needs the shopifyShop model with its myshopifyDomain field in the manifest");
    const table = q(shop.table);
    const col = q(domain.column);
    return {
        async idOf(d) {
            if (typeof d !== "string" || !d)
                return null;
            const res = await runner.query(`select "id"::text as id from ${table} where lower(${col}) = $1 limit 2`, [d.toLowerCase()]);
            if (res.rows.length > 1)
                throw new Error(`compat: more than one shopifyShop has myshopifyDomain ${d.toLowerCase()}; refusing to pick one`);
            return res.rows[0]?.id ?? null;
        },
        async domainOf(id) {
            if (!/^\d+$/.test(String(id)))
                return null;
            const res = await runner.query(`select ${col} as d from ${table} where "id" = $1`, [String(id)]);
            return res.rows[0]?.d ?? null;
        },
    };
}
export class ShopifyGraphqlError extends Error {
    shop;
    errors;
    constructor(shop, errors) {
        super(`Shopify GraphQL errors for ${shop}: ${JSON.stringify(errors).slice(0, 500)}`);
        this.shop = shop;
        this.errors = errors;
        this.name = "ShopifyGraphqlError";
    }
}
export function shopifyConnections(options) {
    const clientForDomain = (domain) => ({
        async graphql(query, variables) {
            const res = await options.service().graphql(domain, query, variables);
            if (res.errors)
                throw new ShopifyGraphqlError(domain, res.errors);
            return res.data;
        },
    });
    const domainOrThrow = async (shopId) => {
        const domain = await options.lookup.domainOf(shopId);
        if (!domain)
            throw new Error(`connections.shopify: no shopifyShop ${shopId} with a myshopifyDomain`);
        const back = await options.lookup.idOf(domain);
        if (back !== shopId)
            throw new TenancyError(`connections.shopify: shopifyShop ${shopId}'s myshopifyDomain ${domain} belongs to shopifyShop ${back ?? "(none)"}`);
        return domain.toLowerCase();
    };
    const lazyClient = (shopId) => ({
        async graphql(query, variables) {
            return clientForDomain(await domainOrThrow(shopId)).graphql(query, variables);
        },
    });
    return (principal) => {
        let currentShopId = principal.kind === "shop" ? principal.shopId : takeLifecycleShop();
        const ownOnly = (shopId, asked) => {
            if (principal.kind === "shop" && shopId !== principal.shopId) {
                throw new TenancyError(`connections.shopify.${asked} refused: this action runs for Shop ${principal.shopId}`);
            }
        };
        const apiKey = options.env.SHOPIFY_API_KEY;
        return {
            shopify: {
                get currentShopId() {
                    return currentShopId;
                },
                setCurrentShop(shopId) {
                    const id = String(shopId);
                    if (principal.kind === "shop" && id !== principal.shopId) {
                        throw new TenancyError(`connections.shopify.setCurrentShop(${id}) refused: this action runs for Shop ${principal.shopId}`);
                    }
                    currentShopId = id;
                },
                get current() {
                    return currentShopId === undefined ? undefined : lazyClient(currentShopId);
                },
                async forShopId(shopId) {
                    ownOnly(String(shopId), `forShopId(${shopId})`);
                    return clientForDomain(await domainOrThrow(String(shopId)));
                },
                async forShopDomain(domain) {
                    const id = await options.lookup.idOf(domain);
                    ownOnly(id, `forShopDomain(${domain})`);
                    if (!id)
                        throw new Error(`connections.shopify: no shopifyShop with myshopifyDomain ${domain}`);
                    return clientForDomain(await domainOrThrow(id));
                },
                async tokenStatus(shopId) {
                    ownOnly(String(shopId), `tokenStatus(${shopId})`);
                    const info = await options.service().info(await domainOrThrow(String(shopId)));
                    return info ? info.status : "no_token";
                },
                async accessToken() {
                    return currentShopId === undefined ? undefined : options.service().getAccessToken(await domainOrThrow(currentShopId));
                },
                get currentClientId() {
                    return apiKey;
                },
                get currentClientSecret() {
                    return options.env.SHOPIFY_API_SECRET;
                },
                get apiKeys() {
                    return apiKey ? [apiKey] : [];
                },
                get enabledModels() {
                    return (options.syncModels ?? []).map((apiIdentifier) => ({ apiIdentifier, syncOnly: false }));
                },
            },
        };
    };
}
