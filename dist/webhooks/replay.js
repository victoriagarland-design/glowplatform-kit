import { processJob, WEBHOOK_ACTION } from "./store.js";
import { NO_SHOP_YET } from "./upsert.js";
import { SWEPT_FAILED_JOB, SWEPT_STALE } from "./upkeep.js";
export const BULK_REPLAY_LIMIT = 1000;
export const BULK_REPLAY_MAX = 10_000;
export const NAMED_CODES = ["no-shop", "swept"];
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const NAMED_PATTERNS = {
    "no-shop": escapeRegex(NO_SHOP_YET),
    swept: `${escapeRegex(SWEPT_FAILED_JOB)}|${escapeRegex(SWEPT_STALE)}`,
};
function codePattern(code) {
    const named = NAMED_PATTERNS[code.toLowerCase()];
    if (named !== undefined)
        return named;
    if (/^[0-9A-Z]{5}$/.test(code))
        return `SQLSTATE ${code}\\M`;
    if (/^[0-9A-Z]{2}$/.test(code))
        return `SQLSTATE ${code}[0-9A-Z]{3}\\M`;
    return undefined;
}
function instant(value) {
    if (value === undefined)
        return undefined;
    const d = value instanceof Date ? value : new Date(value);
    return Number.isNaN(d.getTime()) ? undefined : d;
}
export async function replayWebhooks(deps, selection) {
    const bad = (message) => ({ ok: false, reason: "bad selection", message });
    const raw = String(selection.code ?? "").trim();
    const code = NAMED_CODES.includes(raw.toLowerCase()) ? raw.toLowerCase() : raw.toUpperCase();
    const pattern = codePattern(code);
    if (!pattern)
        return bad(`the code must be a SQLSTATE (5 characters, such as 22001), a class (2, such as 22), no-shop or swept, not ${JSON.stringify(selection.code)}`);
    const since = instant(selection.since);
    if (!since)
        return bad(`since must be a time, such as 2026-11-17T09:00:00Z, not ${JSON.stringify(selection.since)}`);
    const until = selection.until === undefined ? new Date(deps.jobs.now()) : instant(selection.until);
    if (!until)
        return bad(`until must be a time, such as 2026-11-17T12:00:00Z, not ${JSON.stringify(selection.until)}`);
    if (since.getTime() >= until.getTime())
        return bad(`since (${since.toISOString()}) must be before until (${until.toISOString()})`);
    const limit = selection.limit ?? BULK_REPLAY_LIMIT;
    if (!Number.isInteger(limit) || limit < 1 || limit > BULK_REPLAY_MAX)
        return bad(`the limit must be a whole number from 1 to ${BULK_REPLAY_MAX}, not ${String(selection.limit)}`);
    const app = selection.app;
    if (app !== deps.appId)
        return { ok: false, reason: "wrong app", message: `the rows asked for are App ${JSON.stringify(app)}'s, but this is App ${JSON.stringify(deps.appId)}` };
    const { db, jobs } = deps;
    const database = (await db.query(`select current_database() as name`)).rows[0]?.name ?? "";
    const owner = /^a_(.+)$/.exec(database)?.[1];
    if (owner !== undefined && owner !== app)
        return { ok: false, reason: "wrong app", message: `the database ${database} is App ${JSON.stringify(owner)}'s, not ${JSON.stringify(app)}'s` };
    const matches = `status = 'dead' and dead_at >= $1 and dead_at < $2 and last_error ~ $3`;
    const range = [since.toISOString(), until.toISOString(), pattern];
    const found = await db.query(`select id::text as id, topic, shop_domain, count(*) over ()::int as matched
       from kit.webhook_inbox t where ${matches} order by t.id limit $4`, [...range, limit]);
    const rows = found.rows;
    const matched = rows[0]?.matched ?? 0;
    const result = {
        ok: true,
        dryRun: selection.dryRun === true,
        app,
        code,
        since: since.toISOString(),
        until: until.toISOString(),
        limit,
        matched,
        ids: rows.map((r) => r.id),
        replayed: [],
        skipped: [],
        remaining: Math.max(0, matched - rows.length),
    };
    if (result.dryRun)
        return result;
    const prepared = new Set();
    for (const row of rows) {
        const handler = deps.handlerFor(row.topic);
        const probe = processJob(handler, row.shop_domain, row.id, 0);
        const q = probe.options.queue;
        const queue = typeof q === "string" ? q : (q?.name ?? "");
        if (!prepared.has(queue)) {
            await jobs.prepare({ kind: "global", action: WEBHOOK_ACTION }, probe.options, probe.conn);
            prepared.add(queue);
        }
        const replayed = await replayRow(deps, row.id, handler, matches, range);
        if (replayed)
            result.replayed.push({ inboxId: replayed.inboxId, jobId: replayed.jobId });
        else
            result.skipped.push(row.id);
    }
    return result;
}
export async function replayWebhook(deps, ref) {
    const key = String(ref ?? "").trim();
    if (!key)
        return { ok: false, reason: "not found" };
    const byId = /^\d{1,18}$/.test(key);
    const where = byId ? "id = $1::bigint" : "webhook_id = $1";
    const { db, jobs } = deps;
    const found = await db.query(`select id::text as id, topic, shop_domain, status from kit.webhook_inbox where ${where}`, [key]);
    const row = found.rows[0];
    if (!row)
        return { ok: false, reason: "not found" };
    if (row.status === "received")
        return { ok: false, reason: "already received" };
    const handler = deps.handlerFor(row.topic);
    const probe = processJob(handler, row.shop_domain, row.id, 0);
    await jobs.prepare({ kind: "global", action: WEBHOOK_ACTION }, probe.options, probe.conn);
    const replayed = await replayRow(deps, row.id, handler, "status <> 'received'", []);
    return replayed ? { ok: true, ...replayed } : { ok: false, reason: "already received" };
}
async function replayRow(deps, id, handler, guard, params) {
    const { db, jobs } = deps;
    const now = new Date(jobs.now()).toISOString();
    const shifted = guard.replace(/\$(\d+)/g, (_, n) => `$${Number(n) + 2}`);
    return db.transaction(async (tx) => {
        const updated = await tx.query(`with prev as (select id, status from kit.webhook_inbox where id = $1::bigint and ${shifted} for update)
       update kit.webhook_inbox t
          set status = 'received', attempts = 0, replays = t.replays + 1, last_error = null,
              processed_at = null, dead_at = null, queued_at = $2, updated_at = $2
         from prev
        where t.id = prev.id
       returning t.id::text as id, t.webhook_id, t.topic, t.shop_domain, prev.status as was, t.replays`, [id, now, ...params]);
        const r = updated.rows[0];
        if (!r)
            return undefined;
        const { options, conn } = processJob(handler, r.shop_domain, r.id, r.replays);
        const job = await jobs.enqueue({ kind: "global", action: WEBHOOK_ACTION }, { inboxId: r.id }, options, { ...conn, db: tx });
        return { inboxId: r.id, webhookId: r.webhook_id, topic: r.topic, was: r.was, replays: r.replays, jobId: job.id };
    });
}
