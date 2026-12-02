import { logLimiter } from "../health/log-limit.js";
export const USAGE_FLUSH_MS = 1_000;
const FLUSH_SQL = `insert into kit.usage_daily (day, shop_domain, events, updated_at)
select d, s, n, $4 from unnest($1::date[], $2::text[], $3::bigint[]) as t(d, s, n)
on conflict (day, shop_domain) do update set events = kit.usage_daily.events + excluded.events, updated_at = excluded.updated_at`;
const live = new Set();
const NOT_SENT_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]);
const ROLLED_BACK_CLASSES = new Set(["22", "23", "25", "28", "3D", "42", "53", "54", "55"]);
const ROLLED_BACK_CODES = new Set([
    "40001",
    "40P01",
    "57014",
    "57P03",
]);
export function wroteNothing(error) {
    const err = error;
    const code = typeof err?.code === "string" ? err.code : "";
    if (NOT_SENT_CODES.has(code) || ROLLED_BACK_CODES.has(code))
        return true;
    if (/^[0-9A-Z]{5}$/.test(code) && ROLLED_BACK_CLASSES.has(code.slice(0, 2)))
        return true;
    return typeof err?.message === "string" && /timeout exceeded when trying to connect/i.test(err.message);
}
export async function flushUsageCounts() {
    await Promise.all([...live].map((m) => m.flush()));
}
export class UsageMeter {
    deps;
    #pending = new Map();
    #shouldLog = logLimiter();
    #flushing;
    #timer;
    constructor(deps) {
        this.deps = deps;
    }
    add(shopDomain, storedAt) {
        const key = `${new Date(storedAt).toISOString().slice(0, 10)}|${shopDomain}`;
        this.#pending.set(key, (this.#pending.get(key) ?? 0) + 1);
        live.add(this);
        this.#arm();
    }
    pendingEvents() {
        let n = 0;
        for (const v of this.#pending.values())
            n += v;
        return n;
    }
    flush() {
        return (this.#flushing ??= this.#flush().finally(() => {
            this.#flushing = undefined;
            if (this.#pending.size)
                this.#arm();
        }));
    }
    async close() {
        clearTimeout(this.#timer);
        this.#timer = undefined;
        await this.flush();
        if (this.#pending.size)
            await this.flush();
        if (!this.#pending.size)
            live.delete(this);
        clearTimeout(this.#timer);
        this.#timer = undefined;
    }
    #arm() {
        this.#timer ??= setTimeout(() => {
            this.#timer = undefined;
            void this.flush();
        }, this.deps.flushMs).unref();
    }
    async #flush() {
        if (!this.#pending.size)
            return;
        const batch = [...this.#pending].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
        this.#pending.clear();
        const days = [];
        const shops = [];
        const counts = [];
        for (const [key, n] of batch) {
            const bar = key.indexOf("|");
            days.push(key.slice(0, bar));
            shops.push(key.slice(bar + 1));
            counts.push(n);
        }
        try {
            await this.deps.db.query(FLUSH_SQL, [days, shops, counts, new Date(this.deps.now()).toISOString()]);
        }
        catch (error) {
            const err = error;
            if (!wroteNothing(error)) {
                this.deps.logger?.error({ err: { message: err?.message, code: err?.code }, usage: batch.map(([key, events]) => ({ day: key.slice(0, key.indexOf("|")), shopDomain: key.slice(key.indexOf("|") + 1), events })) }, "webhook usage counts may or may not have been written (the connection failed mid-write); not written again, so they are never counted twice. Check kit.usage_daily for these rows and add any shortfall by hand");
                return;
            }
            for (const [key, n] of batch)
                this.#pending.set(key, (this.#pending.get(key) ?? 0) + n);
            if (this.#shouldLog(`flush:${err?.code ?? ""}`)) {
                this.deps.logger?.warn({ err: { message: err?.message, code: err?.code }, pendingEvents: this.pendingEvents() }, "webhook usage counts not written yet; kept for the next flush");
            }
        }
    }
}
