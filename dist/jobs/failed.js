import { DB_UNREACHABLE, describeError, isConnectionError } from "../health/log-limit.js";
import { actionKey, APP_QUEUE_PREFIX, KIT_QUEUE_PREFIX } from "./enqueue.js";
export const FAILED_RECENT_WINDOW_HOURS = 24;
export const FAILED_LIST_LIMIT = 100;
export const FAILED_LIST_MAX = 1000;
const MESSAGE_MAX = 200;
export const FAILED_SCHEMA_MISSING = "jobs schema not migrated";
export const FAILED_UNREADABLE = "jobs schema not readable";
export function queueName(queue) {
    return queue.startsWith(APP_QUEUE_PREFIX) || queue.startsWith(KIT_QUEUE_PREFIX) ? queue : `${APP_QUEUE_PREFIX}${queue}`;
}
function where(excluded, q, params) {
    params.push([...excluded]);
    const parts = [`state = 'failed'`, `name <> all($${params.length}::text[])`];
    if (q.queue !== undefined) {
        params.push(queueName(q.queue));
        parts.push(`name = $${params.length}`);
    }
    if (q.ids !== undefined) {
        params.push([...q.ids]);
        parts.push(`id = any($${params.length}::uuid[])`);
    }
    return parts.join(" and ");
}
export function checkLimit(limit) {
    const n = limit ?? FAILED_LIST_LIMIT;
    if (!Number.isInteger(n) || n < 1 || n > FAILED_LIST_MAX)
        throw new RangeError(`--limit must be a whole number from 1 to ${FAILED_LIST_MAX}, not ${limit}`);
    return n;
}
export async function listFailed(db, schema, excluded, q = {}) {
    const limit = checkLimit(q.limit);
    const params = [];
    const filter = where(excluded, q, params);
    const count = await db.query(`select count(*)::int as n from ${schema}.job where ${filter}`, params);
    const { rows } = await db.query(`select id, name, data, completed_on, retry_count,
            coalesce(output->>'message', output->'value'->>'message', output->>'status') as message
       from ${schema}.job where ${filter}
      order by completed_on nulls first, id limit ${limit}`, params);
    return {
        matched: Number(count.rows[0]?.n ?? 0),
        jobs: rows.map((r) => ({
            id: r.id,
            queue: r.name,
            action: actionOf(r.data, r.name),
            failedAt: r.completed_on ? new Date(r.completed_on).toISOString() : "",
            attempts: Number(r.retry_count) + 1,
            message: oneLine(r.message ?? ""),
        })),
    };
}
function actionOf(data, queue) {
    try {
        return data?.target ? actionKey(data.target) : queue;
    }
    catch {
        return queue;
    }
}
function oneLine(s) {
    const flat = s.replace(/\s+/g, " ").trim();
    return flat.length > MESSAGE_MAX ? `${flat.slice(0, MESSAGE_MAX - 1)}…` : flat;
}
export async function failedJobsHealth(db, schema, excluded, now, onError) {
    const missing = { ok: null, status: FAILED_SCHEMA_MISSING, hint: "run glow-kit migrate-jobs" };
    try {
        const table = await db.query(`select to_regclass($1)::text as t`, [`${schema}.job`]);
        if (!table.rows[0]?.t)
            return missing;
        const params = [];
        const filter = where(excluded, {}, params);
        params.push(new Date(now).toISOString(), FAILED_RECENT_WINDOW_HOURS);
        const { rows } = await db.query(`select count(*)::int as failed,
              count(*) filter (where completed_on > $${params.length - 1}::timestamptz - make_interval(hours => $${params.length}))::int as recent
         from ${schema}.job where ${filter}`, params);
        const failed = Number(rows[0]?.failed ?? 0);
        const recent = Number(rows[0]?.recent ?? 0);
        const status = recent > 0 ? "new failed jobs" : failed > 0 ? "old failed jobs" : "empty";
        return { ok: true, status, failed, failedLast24h: recent, ...(failed > 0 ? { hint: "glow-kit jobs failed" } : {}) };
    }
    catch (error) {
        onError(error);
        const code = describeError(error).code;
        if (code === "42P01" || code === "3F000")
            return missing;
        return { ok: false, error: isConnectionError(error) ? DB_UNREACHABLE : FAILED_UNREADABLE };
    }
}
