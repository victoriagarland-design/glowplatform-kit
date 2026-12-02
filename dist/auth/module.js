import { timed } from "../app/server-timing.js";
import { intFromEnv } from "../config/env.js";
import { POOL_DEFAULT_MAX } from "../db/database.js";
import { TOKEN_KEYS_ENV } from "./crypto.js";
import { AuthSchemaError, SessionTokenError, ShopifyAuthError, TokenKeyError } from "./errors.js";
import { RETRY_INVALID_SESSION_HEADER, refuseAuthError, refuseGrant } from "./grant.js";
import { registerOAuthRoutes } from "./oauth.js";
import { ShopifyAuth } from "./service.js";
import { bearerToken } from "./session-token.js";
export const SHOPIFY_AUTH_ENV = ["SHOPIFY_API_KEY", "SHOPIFY_API_SECRET", TOKEN_KEYS_ENV, "SHOPIFY_APP_URL"];
export { RETRY_INVALID_SESSION_HEADER } from "./grant.js";
export function shopifyAuth(options = {}) {
    let service;
    let grantHook;
    const requireSessionToken = async (request, reply) => {
        if (!service)
            throw new Error("shopifyAuth: the App has not started");
        const token = bearerToken(request.headers.authorization);
        let session;
        try {
            session = service.verifySessionToken(token);
        }
        catch (error) {
            if (!(error instanceof SessionTokenError))
                throw error;
            request.log.info({ reason: error.reason }, "auth: session token refused");
            await reply.code(401).header(RETRY_INVALID_SESSION_HEADER, "1").send({ error: "invalid_session_token", reason: error.reason });
            return;
        }
        request.shopifySession = session;
        const s = service;
        request.shopifyGraphql = (query, variables, opts = {}) => s.graphql(session.shop, query, variables, { ...opts, sessionToken: token });
        let fresh;
        try {
            fresh = (await timed(request, "auth", () => service.exchangeSessionToken(session, token))).refreshed;
        }
        catch (error) {
            if (error instanceof TokenKeyError) {
                request.log.error({ shop: session.shop, err: { message: error.message } }, "auth: token keyring unavailable");
                await reply.code(503).send({ error: "token_keys_unavailable" });
                return;
            }
            if (!(error instanceof ShopifyAuthError))
                throw error;
            await refuseAuthError(request, reply, session.shop, error);
            return;
        }
        if (!grantHook)
            return;
        try {
            const hook = grantHook;
            await timed(request, "lifecycle", () => hook({
                shop: session.shop,
                fresh,
                source: "session_token",
                reexchange: async () => {
                    await s.exchangeSessionToken(session, token, { force: true });
                },
            }));
        }
        catch (error) {
            if (error instanceof TokenKeyError) {
                request.log.error({ shop: session.shop, err: { message: error.message } }, "auth: token keyring unavailable");
                await reply.code(503).send({ error: "token_keys_unavailable" });
                return;
            }
            await refuseGrant(request, reply, session.shop, error);
        }
    };
    return {
        name: "shopifyAuth",
        requiredEnv: SHOPIFY_AUTH_ENV,
        get service() {
            if (!service)
                throw new Error("shopifyAuth: the App has not started");
            return service;
        },
        requireSessionToken,
        onGrant(hook) {
            grantHook = hook;
        },
        async register(kit) {
            const env = kit.env;
            const poolMax = intFromEnv(env, "DB_POOL_MAX", POOL_DEFAULT_MAX, { min: 1, max: 100 });
            const s = new ShopifyAuth({
                db: kit.db,
                logger: kit.logger,
                apiKey: env.SHOPIFY_API_KEY ?? "",
                apiSecret: env.SHOPIFY_API_SECRET ?? "",
                keys: env[TOKEN_KEYS_ENV],
                ...(options.shopify ? { shopify: options.shopify } : {}),
                ...(options.apiVersion ? { apiVersion: options.apiVersion } : {}),
                ...(options.migrateNonExpiring !== undefined ? { migrateNonExpiring: options.migrateNonExpiring } : {}),
                ...(options.refreshMarginSeconds !== undefined ? { refreshMarginSeconds: options.refreshMarginSeconds } : {}),
                ...(options.lockTimeoutMs !== undefined ? { lockTimeoutMs: options.lockTimeoutMs } : {}),
                ...(options.clockSkewSeconds !== undefined ? { clockSkewSeconds: options.clockSkewSeconds } : {}),
                ...(options.terminalBreaker !== undefined ? { terminalBreaker: options.terminalBreaker } : {}),
                ...(options.adminApi ? { adminApi: options.adminApi } : {}),
                ...(options.tokenEndpoint ? { tokenEndpoint: options.tokenEndpoint } : {}),
                maxLockedCalls: options.maxLockedCalls ?? Math.max(1, Math.floor(poolMax / 2)),
                ...(options.now ? { now: options.now } : {}),
            });
            service = s;
            kit.onClose(() => s.settled());
            kit.fastify.decorate("shopifyAuth", s);
            kit.fastify.decorateRequest("shopifySession", null);
            kit.fastify.decorateRequest("shopifyGraphql", null);
            kit.health.register("shopifyAuth", () => s.health());
            await s.ensureSchema().catch((error) => {
                if (error instanceof AuthSchemaError)
                    throw error;
                kit.logger.warn({ module: "auth", err: { message: error.message } }, "auth: token table not ready; will retry on first use");
            });
            if (options.oauth !== false) {
                registerOAuthRoutes(kit.fastify, {
                    ...(options.oauth ?? {}),
                    ...(options.scopes ? { scopes: options.scopes } : {}),
                    apiKey: env.SHOPIFY_API_KEY ?? "",
                    apiSecret: env.SHOPIFY_API_SECRET ?? "",
                    appUrl: env.SHOPIFY_APP_URL ?? "",
                    service: s,
                    logger: kit.logger,
                    grant: () => grantHook,
                });
            }
        },
    };
}
