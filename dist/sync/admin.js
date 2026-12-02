import { redactText } from "../app/request-log.js";
export const STOP_CODES = new Set(["reauth_required", "shop_unavailable", "no_token", "invalid_grant"]);
export const LATER_CODES = new Set(["refusal_held"]);
export class AdminCaller {
    auth;
    shop;
    opts;
    calls = 0;
    #bucket = null;
    #sleep;
    #now;
    constructor(auth, shop, opts = {}) {
        this.auth = auth;
        this.shop = shop;
        this.opts = opts;
        this.#sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.#now = opts.now ?? Date.now;
    }
    async call(query, variables, cost) {
        const maxRetries = this.opts.maxRetries ?? 4;
        const maxWait = this.opts.maxWaitMs ?? 30_000;
        for (let attempt = 0;; attempt++) {
            const b = this.#bucket;
            if (b && b.rate > 0) {
                const available = b.available + ((this.#now() - b.at) / 1000) * b.rate;
                if (available < cost)
                    await this.#sleep(Math.min(maxWait, Math.ceil(((cost - available) / b.rate) * 1000)));
            }
            this.calls++;
            let res;
            try {
                res = await this.auth.graphql(this.shop, query, variables, { ...(this.opts.apiVersion ? { apiVersion: this.opts.apiVersion } : {}), cost });
            }
            catch (error) {
                const e = error;
                const code = e.code === "refusal_held" ? "refusal_held" : e.shopifyError === "invalid_grant" ? "invalid_grant" : typeof e.code === "string" ? e.code : "error";
                if (e.retryable === true || LATER_CODES.has(code))
                    return { ok: false, code, message: String(e.message ?? error), stop: false, later: true };
                return { ok: false, code, message: String(e.message ?? error), stop: STOP_CODES.has(code), later: false };
            }
            const costInfo = res.extensions?.cost;
            const ts = costInfo?.throttleStatus;
            if (ts && typeof ts.currentlyAvailable === "number" && typeof ts.restoreRate === "number") {
                this.#bucket = { available: ts.currentlyAvailable, rate: ts.restoreRate, at: this.#now() };
            }
            if (res.errors !== undefined && res.errors !== null) {
                const errors = Array.isArray(res.errors) ? res.errors : [{ message: res.errors }];
                if (errors.length) {
                    const throttled = errors.some((e) => e?.extensions?.code === "THROTTLED");
                    if (throttled) {
                        const requested = costInfo?.requestedQueryCost ?? cost;
                        const deficit = ts && typeof ts.currentlyAvailable === "number" ? requested - ts.currentlyAvailable : requested;
                        const rate = ts?.restoreRate && ts.restoreRate > 0 ? ts.restoreRate : 50;
                        const wait = Math.max(1000, Math.ceil((deficit / rate) * 1000));
                        if (attempt < maxRetries && wait <= maxWait) {
                            await this.#sleep(wait);
                            this.#bucket = null;
                            continue;
                        }
                        return { ok: false, code: "THROTTLED", message: "throttled past the retries", stop: false, later: true };
                    }
                    const first = errors[0];
                    const code = typeof first?.extensions?.code === "string" ? first.extensions.code : "graphql_error";
                    return { ok: false, code, message: errorsText(errors.map((e) => e?.message ?? "")), stop: false, later: false };
                }
            }
            return { ok: true, data: res.data };
        }
    }
}
const MAX_MESSAGE = 500;
export function errorsText(messages) {
    const text = messages
        .map((m) => {
        if (typeof m === "string")
            return m;
        try {
            return JSON.stringify(m) ?? typeof m;
        }
        catch {
            return `[unencodable ${typeof m}]`;
        }
    })
        .join("; ");
    const safe = redactText(text);
    return safe.length > MAX_MESSAGE ? `${safe.slice(0, MAX_MESSAGE)}…` : safe;
}
