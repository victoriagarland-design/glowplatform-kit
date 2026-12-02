import { ShopifyAuthError } from "./errors.js";
export const RETRY_INVALID_SESSION_HEADER = "x-shopify-retry-invalid-session-request";
export async function refuseAuthError(request, reply, shop, error) {
    if (error.shopifyStatus === 400) {
        request.log.info({ shop, shopifyError: error.shopifyError }, "auth: Shopify refused the session token");
        await reply.code(401).header(RETRY_INVALID_SESSION_HEADER, "1").send({ error: "invalid_session_token", reason: "refused_by_shopify" });
        return;
    }
    const status = error.retryable ? 503 : error.code === "shop_unavailable" ? 403 : 502;
    await reply.code(status).send({ error: error.code });
}
export async function refuseGrant(request, reply, shop, error) {
    if (error instanceof ShopifyAuthError)
        return refuseAuthError(request, reply, shop, error);
    const refused = error;
    if (typeof refused?.grantStatus === "number" && typeof refused.code === "string") {
        request.log.warn({ shop, code: refused.code, err: { message: String(refused.message ?? "") } }, "auth: the grant was refused");
        if (refused.grantStatus === 401)
            reply.header(RETRY_INVALID_SESSION_HEADER, "1");
        await reply.code(refused.grantStatus).send({ error: refused.code });
        return;
    }
    request.log.error({ shop, err: error }, "auth: the install lifecycle failed on this grant; the next request retries it");
    await reply.code(503).send({ error: "install_failed" });
}
