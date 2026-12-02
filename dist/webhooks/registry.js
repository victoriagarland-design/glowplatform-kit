import { COMPLIANCE_TOPICS } from "./types.js";
export const DEFAULT_WEBHOOK_API_VERSION = "2026-10";
export function webhookRegistry(resolved) {
    const handlers = [...resolved.handlers.values()].sort((a, b) => compare(a.topic, b.topic));
    return {
        appTopics: handlers.filter((h) => h.subscription === "app" && !COMPLIANCE_TOPICS.includes(h.topic)),
        shopTopics: handlers.filter((h) => h.subscription === "shop"),
        complianceTopics: COMPLIANCE_TOPICS,
    };
}
export function deliveryFor(resolved, env, appId = "<app id>") {
    const d = resolved.delivery.get(env);
    if (d)
        return d;
    if (env === "preview") {
        throw new Error(`webhooks: no delivery for the preview environment: declare webhooks.delivery.preview, or mount the HTTPS door (webhooks.doors) so previews default to it`);
    }
    const https = resolved.doors.includes("https") ? ` To deliver over HTTPS in ${env} instead: delivery: { ${env}: { door: "https" } }.` : "";
    throw new Error(`webhooks: no delivery for the ${env} environment, so there is no address to write into its Shopify config. ` +
        `Add it to the webhooks block of the App's defineApp({ webhooks: { ..., delivery: { ${env}: { pubsubTopic: "<platform id>-shopify-<suffix>" } } } }), ` +
        `with the topic the Platform created for this App in ${env}. <platform id> is the App's Platform id in ${env} ` +
        `(GLOW_APP_ID, or the Cloud Run service name a-<id>), usually not the defineApp id ${JSON.stringify(appId)}.${https}`);
}
export function subscriptionBlocks(resolved, env, appId) {
    const { uri } = deliveryFor(resolved, env, appId);
    const reg = webhookRegistry(resolved);
    const plain = reg.appTopics.filter((h) => h.filter === null && h.includeFields === null).map((h) => h.topic);
    const blocks = [{ topics: plain, complianceTopics: reg.complianceTopics, uri, filter: null, includeFields: null }];
    for (const h of reg.appTopics) {
        if (h.filter === null && h.includeFields === null)
            continue;
        blocks.push({ topics: [h.topic], complianceTopics: [], uri, filter: h.filter, includeFields: h.includeFields });
    }
    return blocks;
}
export function topicEnum(topic) {
    return topic.toUpperCase().replace(/\//g, "_");
}
function compare(a, b) {
    return a < b ? -1 : a > b ? 1 : 0;
}
