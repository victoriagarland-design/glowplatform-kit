import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { redactText } from "../app/request-log.js";
import { scrub } from "./errors.js";
import { refuseGrant } from "./grant.js";
import { parseShop } from "./shop.js";
export const INSTALL_PATH = "/_kit/auth/install";
export const CALLBACK_PATH = "/_kit/auth/callback";
const STATE_COOKIES = ["shopify_app_state", "shopify_app_state.sig"];
const USED_CODE_TTL_MS = 10 * 60_000;
const USED_CODE_MAX = 10_000;
const calls = new AsyncLocalStorage();
let library;
function loadLibrary() {
    return (library ??= (async () => {
        await import("@shopify/shopify-api/adapters/node");
        const runtime = await import("@shopify/shopify-api/runtime");
        runtime.setAbstractFetchFunc((input, init) => {
            const client = calls.getStore();
            if (!client)
                return globalThis.fetch(input, init);
            const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
            return client.fetch(url, init ?? {});
        });
        return import("@shopify/shopify-api");
    })());
}
export function registerOAuthRoutes(fastify, cfg) {
    const log = cfg.logger.child({ module: "auth", flow: "oauth" });
    let shopify;
    const api = async () => {
        if (shopify)
            return shopify;
        const lib = await loadLibrary();
        if (!cfg.apiKey || !cfg.apiSecret || !cfg.appUrl)
            throw new Error("SHOPIFY_API_KEY, SHOPIFY_API_SECRET and SHOPIFY_APP_URL must be set for OAuth");
        const url = new URL(cfg.appUrl);
        const secrets = [cfg.apiSecret];
        const debug = log.isLevelEnabled("debug");
        shopify = lib.shopifyApi({
            apiKey: cfg.apiKey,
            apiSecretKey: cfg.apiSecret,
            scopes: [...(cfg.scopes ?? [])],
            hostName: url.host,
            hostScheme: url.protocol === "http:" ? "http" : "https",
            apiVersion: lib.ApiVersion.October26,
            isEmbeddedApp: cfg.embedded ?? true,
            logger: {
                level: debug ? lib.LogSeverity.Debug : lib.LogSeverity.Info,
                httpRequests: false,
                timestamps: false,
                log: (severity, message) => {
                    const text = redactText(scrub(message, secrets, 1000));
                    if (severity === lib.LogSeverity.Error)
                        log.error(text);
                    else if (severity === lib.LogSeverity.Warning)
                        log.warn(text);
                    else if (severity === lib.LogSeverity.Info)
                        log.info(text);
                    else
                        log.debug(text);
                },
            },
        });
        return shopify;
    };
    const refuse = (reply, status, error) => reply.code(status).type("application/json").send({ error });
    const usedCodes = new Map();
    const firstUse = (code) => {
        const now = Date.now();
        for (const [k, until] of usedCodes) {
            if (until > now && usedCodes.size < USED_CODE_MAX)
                break;
            usedCodes.delete(k);
        }
        const key = createHash("sha256").update(code).digest("hex");
        if (usedCodes.has(key))
            return false;
        usedCodes.set(key, now + USED_CODE_TTL_MS);
        return true;
    };
    const clearStateCookies = (reply) => {
        for (const name of STATE_COOKIES) {
            reply.header("set-cookie", `${name}=; Path=${CALLBACK_PATH}; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Lax`);
        }
    };
    fastify.get(INSTALL_PATH, async (request, reply) => {
        const query = request.query;
        const shop = parseShop(query.shop);
        if (!shop)
            return refuse(reply, 400, "shop must be a myshopify.com domain");
        const s = await api();
        const hmacOk = async () => {
            try {
                return await s.utils.validateHmac(query);
            }
            catch {
                return false;
            }
        };
        if (query.hmac !== undefined && !(await hmacOk())) {
            log.warn({ shop }, "auth: install request with a bad hmac refused");
            return refuse(reply, 401, "hmac does not verify");
        }
        if (query.embedded === "1") {
            const target = new URL(INSTALL_PATH, cfg.appUrl);
            target.searchParams.set("shop", shop);
            return reply.code(200).type("text/html; charset=utf-8").header("cache-control", "no-store").send(exitIframePage(cfg.apiKey, target.toString()));
        }
        reply.hijack();
        await s.auth.begin({ shop, callbackPath: CALLBACK_PATH, isOnline: false, rawRequest: request.raw, rawResponse: reply.raw });
    });
    fastify.get(CALLBACK_PATH, async (request, reply) => {
        const s = await api();
        clearStateCookies(reply);
        const query = request.query;
        if (typeof query.code === "string" && query.code) {
            let signed = false;
            try {
                signed = await s.utils.validateHmac(query);
            }
            catch {
                signed = false;
            }
            if (signed && !firstUse(query.code)) {
                log.warn({ shop: parseShop(query.shop) }, "auth: OAuth callback with an authorization code already used refused");
                return refuse(reply, 400, "OAuth callback refused (code already used)");
            }
        }
        try {
            cfg.service.keyring();
        }
        catch (error) {
            log.error({ err: { message: error.message } }, "auth: token keyring unavailable; OAuth callback refused");
            return refuse(reply, 503, "token_keys_unavailable");
        }
        let session;
        let headers = {};
        try {
            const out = await calls.run(cfg.service.client, () => s.auth.callback({ rawRequest: request.raw, rawResponse: reply.raw, expiring: true }));
            session = out.session;
            headers = (out.headers ?? {});
        }
        catch (error) {
            const name = error?.name ?? "Error";
            log.warn({ err: { type: name, message: scrub(String(error?.message ?? error), [cfg.apiSecret]) } }, "auth: OAuth callback refused");
            return refuse(reply, name === "BotActivityDetected" ? 410 : 400, `OAuth callback refused (${name})`);
        }
        const shop = parseShop(session.shop);
        if (!shop)
            return refuse(reply, 400, "OAuth callback named no shop");
        const tokens = {
            accessToken: session.accessToken ?? "",
            refreshToken: session.refreshToken ?? null,
            scope: session.scope ?? "",
            accessTokenExpiresAt: session.refreshToken ? (session.expires ?? null) : null,
            refreshTokenExpiresAt: session.refreshToken ? (session.refreshTokenExpires ?? null) : null,
        };
        if (!tokens.accessToken)
            return refuse(reply, 502, "Shopify returned no access token");
        if (tokens.refreshToken && !tokens.accessTokenExpiresAt)
            return refuse(reply, 502, "Shopify returned a refresh token without expires_in");
        const generation = await cfg.service.storeAcquired(shop, tokens, "oauth");
        log.info({ shop, generation, kind: tokens.refreshToken ? "expiring" : "non_expiring" }, "auth: OAuth stored a new token set");
        const hook = cfg.grant?.();
        if (hook) {
            try {
                await hook({ shop, fresh: true, source: "oauth" });
            }
            catch (error) {
                return refuseGrant(request, reply, shop, error);
            }
        }
        for (const [k, v] of Object.entries(headers))
            reply.header(k, v);
        let target = "/";
        if (cfg.afterAuth)
            target = cfg.afterAuth(shop, request);
        else if ((cfg.embedded ?? true) && typeof request.query.host === "string") {
            target = await s.auth.getEmbeddedAppUrl({ rawRequest: request.raw, rawResponse: reply.raw });
        }
        return reply.redirect(target, 302);
    });
}
function exitIframePage(apiKey, target) {
    const attr = (v) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
    const js = JSON.stringify(target).replace(/</g, "\\u003c");
    return `<!doctype html><html><head><meta charset="utf-8"><meta name="shopify-api-key" content="${attr(apiKey)}"><script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script></head><body><script>window.open(${js}, "_top");</script><noscript><a href="${attr(target)}" target="_top">Continue</a></noscript></body></html>`;
}
