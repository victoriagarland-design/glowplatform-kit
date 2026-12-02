import { logLimiter } from "../health/log-limit.js";
import { utcDay } from "./store.js";
export const QUARANTINE_REASONS = Object.freeze(["hmac missing", "hmac bad", "topic not registered", "api version", "shop mismatch", "envelope bad"]);
export const FORGED_REASONS = Object.freeze(["hmac missing", "hmac bad", "envelope bad"]);
export const QUARANTINE_FLUSH_MS = 10_000;
export const RETAIN_QUARANTINE_DAYS = 90;
export const QUARANTINE_TRIM_SQL = `delete from kit.webhook_quarantine where day < $1::date`;
const FLUSH_SQL = `insert into kit.webhook_quarantine (day, door, reason, events, updated_at)
select d, o, r, n, $5 from unnest($1::date[], $2::text[], $3::text[], $4::bigint[]) as t(d, o, r, n)
on conflict (day, door, reason) do update set events = kit.webhook_quarantine.events + excluded.events, updated_at = excluded.updated_at`;
export class Quarantine {
    deps;
    #pending = new Map();
    #shouldLog = logLimiter();
    #flushing;
    #timer;
    #trimmedDay;
    #closed = false;
    constructor(deps) {
        this.deps = deps;
    }
    add(door, reason) {
        const key = `${utcDay(this.deps.now())}|${door}|${reason}`;
        this.#pending.set(key, (this.#pending.get(key) ?? 0) + 1);
        this.#arm();
    }
    #arm() {
        if (this.#closed)
            return;
        this.#timer ??= setTimeout(() => {
            this.#timer = undefined;
            void this.flush();
        }, this.deps.flushMs).unref();
    }
    flush() {
        return (this.#flushing ??= this.#flush().finally(() => {
            this.#flushing = undefined;
            if (this.#pending.size)
                this.#arm();
        }));
    }
    async #flush() {
        if (!this.#pending.size)
            return;
        const batch = [...this.#pending];
        this.#pending.clear();
        const cols = [[], [], [], []];
        for (const [key, n] of batch) {
            const [day, door, reason] = key.split("|");
            cols[0].push(day);
            cols[1].push(door);
            cols[2].push(reason);
            cols[3].push(n);
        }
        try {
            await this.deps.db.query(FLUSH_SQL, [...cols, new Date(this.deps.now()).toISOString()]);
        }
        catch (error) {
            for (const [key, n] of batch)
                this.#pending.set(key, (this.#pending.get(key) ?? 0) + n);
            const err = error;
            if (this.#shouldLog(`flush:${err?.code ?? ""}`))
                this.deps.logger.warn({ err: { message: err?.message, code: err?.code } }, "webhook quarantine counts not written yet; kept for the next flush");
            this.#arm();
            return;
        }
        const now = this.deps.now();
        if (this.#trimmedDay === utcDay(now))
            return;
        try {
            await this.deps.db.query(QUARANTINE_TRIM_SQL, [utcDay(now - RETAIN_QUARANTINE_DAYS * 86_400_000)]);
            this.#trimmedDay = utcDay(now);
        }
        catch (error) {
            const err = error;
            if (this.#shouldLog(`trim:${err?.code ?? ""}`))
                this.deps.logger.warn({ err: { message: err?.message, code: err?.code } }, "old webhook quarantine counts not trimmed; the next flush tries again");
        }
    }
    async close() {
        this.#closed = true;
        clearTimeout(this.#timer);
        this.#timer = undefined;
        await this.#flushing;
        await this.flush();
    }
    pending(day) {
        const out = { forged: 0, refused: 0 };
        for (const [key, n] of this.#pending) {
            const [d, , reason] = key.split("|");
            if (d === day)
                out[FORGED_REASONS.includes(reason) ? "forged" : "refused"] += n;
        }
        return out;
    }
}
export async function quarantineHealth(db, quarantine, now, logger, shouldLog = defaultLimiter) {
    const day = utcDay(now);
    const pending = quarantine.pending(day);
    try {
        const { rows } = await db.query(`select reason, events::text as events from kit.webhook_quarantine where day = $1::date`, [day]);
        for (const r of rows)
            pending[FORGED_REASONS.includes(r.reason) ? "forged" : "refused"] += Number(r.events);
    }
    catch (error) {
        const err = error;
        if (shouldLog(`quarantine:${err?.code ?? ""}`))
            logger.warn({ err: { message: err?.message, code: err?.code } }, "/health: could not read the webhook quarantine counts");
    }
    return { ok: true, forgedToday: pending.forged, refusedToday: pending.refused };
}
const defaultLimiter = logLimiter();
