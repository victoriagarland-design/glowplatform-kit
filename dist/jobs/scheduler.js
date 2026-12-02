import { CronExpressionParser } from "cron-parser";
import { actionKey, toTarget } from "./enqueue.js";
export const DEFAULT_SCHEDULE_GRACE_MS = 3 * 60_000;
export function resolveSchedules(entries = []) {
    const seen = new Set();
    return entries.map((e) => {
        const target = toTarget(e.action);
        const name = e.name ?? actionKey(target);
        if (seen.has(name))
            throw new Error(`jobs: two schedules are named ${JSON.stringify(name)}; give one a name`);
        seen.add(name);
        const cron = e.cron.trim();
        if (cron.split(/\s+/).length !== 5)
            throw new Error(`jobs: schedule ${name}: cron must have five fields, got ${JSON.stringify(e.cron)}`);
        const tz = e.timezone ?? "UTC";
        try {
            new Intl.DateTimeFormat(undefined, { timeZone: tz });
        }
        catch {
            throw new Error(`jobs: schedule ${name}: unknown timezone ${JSON.stringify(tz)} (use an IANA name such as "America/Toronto")`);
        }
        try {
            CronExpressionParser.parse(cron, { tz });
        }
        catch (error) {
            throw new Error(`jobs: schedule ${name}: invalid cron ${JSON.stringify(cron)} (${error.message})`);
        }
        return { name, target, cron, tz, params: e.params ?? {}, options: { ...(e.options ?? {}) }, internal: e.internal === true };
    });
}
export function latestSlot(cron, tz, now) {
    return CronExpressionParser.parse(cron, { currentDate: new Date(now + 1), tz }).prev().toDate();
}
export function nextSlot(cron, tz, now) {
    return CronExpressionParser.parse(cron, { currentDate: new Date(now), tz }).next().toDate();
}
export function localWallClock(slot, tz) {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: tz,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(slot);
    const get = (type) => parts.find((p) => p.type === type)?.value ?? "";
    return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}
export class Scheduler {
    schedules;
    db;
    enqueue;
    onError;
    #table;
    constructor(schedules, db, schema, enqueue, onError = () => { }) {
        this.schedules = schedules;
        this.db = db;
        this.enqueue = enqueue;
        this.onError = onError;
        this.#table = `${schema}.kit_schedule`;
    }
    async evaluate(now) {
        if (this.schedules.length === 0)
            return [];
        const rows = await this.#rows();
        const fired = [];
        for (const s of this.schedules) {
            try {
                const firing = await this.#evaluateOne(s, rows.get(s.name), now);
                if (firing)
                    fired.push(firing);
            }
            catch (error) {
                this.onError(s.name, error);
            }
        }
        return fired;
    }
    async #evaluateOne(s, row, now) {
        const slot = latestSlot(s.cron, s.tz, now);
        if (!row || row.cron !== s.cron || row.tz !== s.tz) {
            await this.db.query(`insert into ${this.#table} (name, cron, tz, last_slot) values ($1, $2, $3, $4)
         on conflict (name) do update set cron = excluded.cron, tz = excluded.tz, last_slot = excluded.last_slot, updated_at = now()
         where ${this.#table}.cron is distinct from excluded.cron or ${this.#table}.tz is distinct from excluded.tz`, [s.name, s.cron, s.tz, slot]);
            return null;
        }
        if (slot.getTime() <= row.last_slot.getTime())
            return null;
        const repeat = s.tz !== "UTC" && localWallClock(slot, s.tz) === localWallClock(row.last_slot, s.tz);
        const result = await this.db.transaction(async (tx) => {
            const claimed = await tx.query(`update ${this.#table} set last_slot = $2, last_fired_at = case when $4 then last_fired_at else $3 end, updated_at = now()
         where name = $1 and last_slot < $2 returning name`, [s.name, slot, new Date(now), repeat]);
            if (claimed.rowCount === 0 || repeat)
                return null;
            return this.enqueue(s, slot, { db: tx });
        });
        return result ? { name: s.name, slot: slot.toISOString(), jobId: result.id } : null;
    }
    async freshness(now, graceMs = DEFAULT_SCHEDULE_GRACE_MS, since = now, db) {
        const rows = await this.#rows(db);
        let ok = true;
        const schedules = {};
        for (const s of this.schedules) {
            const slot = latestSlot(s.cron, s.tz, now);
            const row = rows.get(s.name);
            const nextDue = nextSlot(s.cron, s.tz, now).toISOString();
            if (!row || row.cron !== s.cron || row.tz !== s.tz) {
                if (now - since <= graceMs) {
                    schedules[s.name] = { ok: null, status: "pending", cron: s.cron, tz: s.tz, lastFiredAt: null, nextDue };
                }
                else {
                    ok = false;
                    schedules[s.name] = {
                        ok: false,
                        status: "never evaluated",
                        cron: s.cron,
                        tz: s.tz,
                        lastFiredAt: null,
                        nextDue,
                        hint: "nothing has evaluated this schedule since this process started: is a worker running, or the tick's Scheduler job enabled?",
                    };
                }
                continue;
            }
            const behind = row.last_slot.getTime() < slot.getTime();
            const overdue = behind && now - slot.getTime() > graceMs;
            if (overdue)
                ok = false;
            schedules[s.name] = {
                ok: !overdue,
                cron: s.cron,
                tz: s.tz,
                lastFiredAt: row.last_fired_at?.toISOString() ?? null,
                lastSlot: row.last_slot.toISOString(),
                ...(overdue ? { overdueSlot: slot.toISOString() } : {}),
                nextDue,
            };
        }
        return { ok, schedules };
    }
    async #rows(db = this.db) {
        const { rows } = await db.query(`select name, cron, tz, last_slot, last_fired_at from ${this.#table} where name = any($1)`, [
            this.schedules.map((s) => s.name),
        ]);
        return new Map(rows.map((r) => [r.name, r]));
    }
}
