import { Agent } from "undici";
import { ShopifyAuthError, scrub } from "./errors.js";
export const TOKEN_EXCHANGE_GRANT = "urn:ietf:params:oauth:grant-type:token-exchange";
export const OFFLINE_TOKEN_TYPE = "urn:shopify:params:oauth:token-type:offline-access-token";
export const ID_TOKEN_TYPE = "urn:ietf:params:oauth:token-type:id_token";
export const DEFAULT_SHOPIFY_TIMEOUT_MS = 10_000;
export const DEFAULT_CONNECT_RETRY_MS = 20_000;
export const DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
const CONNECT_BACKOFF_MS = { first: 250, max: 2_000 };
const CONNECT_CODES = new Set(["ECONNREFUSED", "ETIMEDOUT", "ENETUNREACH", "EHOSTUNREACH"]);
const AGENTS = new Map();
function agentFor(connectTimeoutMs) {
    let agent = AGENTS.get(connectTimeoutMs);
    if (!agent)
        AGENTS.set(connectTimeoutMs, (agent = new Agent({ connect: { timeout: connectTimeoutMs } })));
    return agent;
}
export class ShopifyClient {
    cfg;
    constructor(cfg) {
        this.cfg = cfg;
    }
    originOf(shop) {
        return (this.cfg.origin?.(shop) ?? `https://${shop}`).replace(/\/+$/, "");
    }
    route(url) {
        const u = new URL(url);
        if (!this.cfg.origin || !u.hostname.endsWith(".myshopify.com"))
            return url;
        return `${this.originOf(u.hostname)}${u.pathname}${u.search}`;
    }
    get connectTimeoutMs() {
        const timeout = this.cfg.timeoutMs ?? DEFAULT_SHOPIFY_TIMEOUT_MS;
        return Math.max(1, Math.min(this.cfg.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS, Math.floor(timeout / 2)));
    }
    async fetch(url, init) {
        const f = this.cfg.fetch ?? globalThis.fetch;
        const target = this.route(url);
        const dispatcher = agentFor(this.connectTimeoutMs);
        const budget = Math.max(0, this.cfg.connectRetryMs ?? DEFAULT_CONNECT_RETRY_MS);
        const replayable = init.body == null || typeof init.body === "string" || init.body instanceof URLSearchParams || ArrayBuffer.isView(init.body);
        const started = Date.now();
        let backoff = CONNECT_BACKOFF_MS.first;
        for (let attempt = 1;; attempt++) {
            try {
                return await f(target, { ...init, dispatcher, signal: init.signal ?? AbortSignal.timeout(this.cfg.timeoutMs ?? DEFAULT_SHOPIFY_TIMEOUT_MS) });
            }
            catch (error) {
                const left = started + budget - Date.now();
                if (!replayable || init.signal?.aborted || !isConnectFailure(error))
                    throw error;
                if (left <= 0)
                    throw new ShopifyConnectError(error, attempt, Date.now() - started);
                await sleep(Math.min(backoff, left), init.signal ?? undefined);
                if (init.signal?.aborted)
                    throw error;
                backoff = Math.min(backoff * 2, CONNECT_BACKOFF_MS.max);
            }
        }
    }
    refresh(shop, refreshToken) {
        return this.tokenRequest(shop, "refresh", { grant_type: "refresh_token", refresh_token: refreshToken }, [refreshToken]);
    }
    migrate(shop, nonExpiringToken) {
        return this.tokenRequest(shop, "migrate", {
            grant_type: TOKEN_EXCHANGE_GRANT,
            subject_token: nonExpiringToken,
            subject_token_type: OFFLINE_TOKEN_TYPE,
            requested_token_type: OFFLINE_TOKEN_TYPE,
            expiring: "1",
        }, [nonExpiringToken]);
    }
    exchangeSessionToken(shop, sessionToken) {
        return this.tokenRequest(shop, "id_token", {
            grant_type: TOKEN_EXCHANGE_GRANT,
            subject_token: sessionToken,
            subject_token_type: ID_TOKEN_TYPE,
            requested_token_type: OFFLINE_TOKEN_TYPE,
            expiring: "1",
        }, [sessionToken]);
    }
    async tokenRequest(shop, grant, params, sent) {
        const secrets = [...sent, this.cfg.apiSecret];
        const started = this.cfg.now?.() ?? Date.now();
        let res;
        try {
            res = await this.fetch(`https://${shop}/admin/oauth/access_token`, {
                method: "POST",
                headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
                body: new URLSearchParams({ client_id: this.cfg.apiKey, client_secret: this.cfg.apiSecret, ...params }).toString(),
            });
        }
        catch (error) {
            const name = error?.name === "TimeoutError" ? "timed out" : "network error";
            throw new ShopifyAuthError("shopify_unreachable", shop, `${grant} request ${name}: ${scrub(describeNetworkError(error), secrets)}`);
        }
        let text;
        try {
            text = await res.text();
        }
        catch (error) {
            const reason = scrub(describeNetworkError(error), secrets);
            if (statusDecides(grant, res.status))
                throw classify(shop, grant, res.status, {}, "", secrets, `its body could not be read: ${reason}`);
            throw new ShopifyAuthError("shopify_unreachable", shop, `${grant} answer (HTTP ${res.status}) could not be read: ${reason}`);
        }
        let body = {};
        try {
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === "object")
                body = parsed;
        }
        catch {
        }
        if (!res.ok)
            throw classify(shop, grant, res.status, body, text, secrets);
        return parseTokenResponse(shop, grant, body, started);
    }
}
export function statusDecides(grant, status) {
    return (status === 429 ||
        status >= 500 ||
        status === 402 ||
        status === 423 ||
        (status === 401 && (grant === "refresh" || grant === "migrate")) ||
        (status === 400 && grant === "id_token"));
}
export function classify(shop, grant, status, body, text, secrets, unread) {
    const shopifyError = typeof body.error === "string" ? body.error : undefined;
    const description = typeof body.error_description === "string" ? body.error_description : typeof body.errors === "string" ? body.errors : text;
    const detail = scrub(`${shopifyError ?? "error"}${description ? `: ${description}` : ""}`, secrets);
    const extra = { shopifyStatus: status, ...(shopifyError ? { shopifyError } : {}) };
    const what = unread ? `${grant} refused (HTTP ${status}; ${unread})` : `${grant} refused (HTTP ${status} ${detail})`;
    if (status === 429 || status >= 500)
        return new ShopifyAuthError("shopify_unreachable", shop, `${grant} failed, retryable (HTTP ${status}${unread ? `; ${unread}` : ""})`, extra);
    if (status === 402 || status === 423 || (status === 403 && !text.trim()))
        return new ShopifyAuthError("shop_unavailable", shop, what, extra);
    if (grant === "refresh" && (status === 401 || (status >= 400 && status < 500 && shopifyError === "invalid_grant"))) {
        return new ShopifyAuthError("reauth_required", shop, what, extra);
    }
    if (grant === "migrate" && (status === 401 || (status === 400 && shopifyError === "invalid_subject_token"))) {
        return new ShopifyAuthError("reauth_required", shop, what, extra);
    }
    return new ShopifyAuthError("bad_request", shop, what, extra);
}
export function parseTokenResponse(shop, grant, body, sentAt) {
    const bad = (why) => new ShopifyAuthError("invalid_response", shop, `${grant} answer is not a token set: ${why}`);
    if (typeof body.access_token !== "string" || !body.access_token)
        throw bad("no access_token");
    const scope = typeof body.scope === "string" ? body.scope : "";
    const hasRefresh = typeof body.refresh_token === "string" && body.refresh_token.length > 0;
    if (!hasRefresh) {
        if (grant !== "authorization_code")
            throw bad("no refresh_token (expected an expiring offline token)");
        return { accessToken: body.access_token, refreshToken: null, scope, accessTokenExpiresAt: null, refreshTokenExpiresAt: null };
    }
    const expiresIn = Number(body.expires_in);
    if (!Number.isFinite(expiresIn) || expiresIn <= 0)
        throw bad("no expires_in");
    const refreshIn = Number(body.refresh_token_expires_in);
    return {
        accessToken: body.access_token,
        refreshToken: body.refresh_token,
        scope,
        accessTokenExpiresAt: new Date(sentAt + expiresIn * 1000),
        refreshTokenExpiresAt: Number.isFinite(refreshIn) && refreshIn > 0 ? new Date(sentAt + refreshIn * 1000) : null,
    };
}
export class ShopifyConnectError extends Error {
    attempts;
    elapsedMs;
    constructor(cause, attempts, elapsedMs) {
        super(`could not connect after ${attempts} attempts over ${elapsedMs} ms: ${describeNetworkError(cause)}`, { cause });
        this.attempts = attempts;
        this.elapsedMs = elapsedMs;
        this.name = "ShopifyConnectError";
    }
}
function connectRefusal(e) {
    const x = e;
    if (!x || typeof x.code !== "string")
        return false;
    if (x.code === "UND_ERR_CONNECT_TIMEOUT")
        return true;
    if (x.code === "EAI_AGAIN")
        return x.syscall === "getaddrinfo";
    return CONNECT_CODES.has(x.code) && x.syscall === "connect";
}
export function isConnectFailure(error) {
    const cause = error?.cause ?? error;
    const errors = cause?.errors;
    if (Array.isArray(errors) && errors.length)
        return errors.every(connectRefusal);
    return connectRefusal(cause);
}
function describeNetworkError(error) {
    const message = String(error?.message ?? error);
    if (error instanceof ShopifyConnectError)
        return message;
    const cause = error?.cause;
    const code = typeof cause?.code === "string" ? cause.code : undefined;
    return code && !message.includes(code) ? `${message} (${code})` : message;
}
function sleep(ms, signal) {
    return new Promise((resolve) => {
        const timer = setTimeout(done, ms);
        function done() {
            clearTimeout(timer);
            signal?.removeEventListener("abort", done);
            resolve();
        }
        signal?.addEventListener("abort", done, { once: true });
    });
}
