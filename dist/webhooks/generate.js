import { isPlatformAppTopic, resolveWebhooks } from "./declare.js";
import { subscriptionBlocks } from "./registry.js";
import { configPubsubTopics, rewriteShopifyConfig, ShopifyConfigError } from "./toml.js";
export const SHOPIFY_CONFIG_FILES = Object.freeze({
    production: "shopify.app.toml",
    dev: "shopify.app.dev.toml",
    preview: "shopify.app.preview.toml",
});
export function generateShopifyConfig(app, env, source) {
    if (!app.webhooks) {
        throw new ShopifyConfigError(`the App ${app.id} declares no webhooks: declare defineApp({ webhooks: { delivery } }) so the compliance topics have a door to arrive at`);
    }
    const resolved = resolveWebhooks(app.webhooks, { appId: app.id });
    return rewriteShopifyConfig(source, { blocks: subscriptionBlocks(resolved, env, app.id), apiVersion: resolved.apiVersion });
}
export function foreignConfigTopics(source, platformId) {
    return configPubsubTopics(source).filter((topic) => !isPlatformAppTopic(topic, platformId));
}
