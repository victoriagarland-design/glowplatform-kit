import { KIT_QUEUE_PREFIX, uuidv5 } from "../jobs/enqueue.js";
import { spreadOf } from "../jobs/spread.js";
import { deadLetterSummary } from "./process.js";
import { ORDERED_QUEUE, WEBHOOK_QUEUE } from "./store.js";
import { COMPLIANCE_TOPICS } from "./types.js";
export const SWEPT_FAILED_JOB = "the processing job failed without finishing";
export const SWEPT_STALE = "dead-lettered by upkeep";
export const UPKEEP_ACTION = "kit:webhooks-upkeep";
export const UPKEEP_SCHEDULE = Object.freeze({ name: "kit.webhooks.upkeep", action: UPKEEP_ACTION, cron: "*/10 * * * *" });
export function upkeepSchedule(appId) {
    const offset = spreadOf(appId, "kit.webhooks.upkeep", 10);
    return Object.freeze({ ...UPKEEP_SCHEDULE, cron: `${offset}-59/10 * * * *` });
}
export const RETAIN_PROCESSED_MS = 7 * 24 * 60 * 60 * 1000;
export const TRIM_BATCH = 5000;
export const RETAIN_EVENTS_MS = 8 * 24 * 60 * 60 * 1000;
export const EVENTS_TRIM_SQL = `delete from kit.webhook_events
 where (topic, event_id, resource) in (select topic, event_id, resource from kit.webhook_events where received_at < $1 order by received_at limit ${TRIM_BATCH})`;
export const TRIM_MAX_BATCHES = 40;
const TRIMMABLE = `status in ('processed', 'ignored') and processed_at < $1`;
export const TRIM_SQL = `delete from kit.webhook_inbox
 where id = any(array(select id from kit.webhook_inbox where ${TRIMMABLE} order by processed_at limit ${TRIM_BATCH}))
   and ${TRIMMABLE}`;
export const RETAIN_DEAD_MS = 90 * 24 * 60 * 60 * 1000;
const DEAD_TRIMMABLE = `status = 'dead' and dead_at < $1 and topic <> all($2::text[])`;
export const DEAD_TRIM_SQL = `delete from kit.webhook_inbox
 where id = any(array(select id from kit.webhook_inbox where ${DEAD_TRIMMABLE} order by dead_at limit ${TRIM_BATCH}))
   and ${DEAD_TRIMMABLE}`;
const SWEEP_BATCH = 100;
const STALE_BATCH = 1000;
export const RECEIVED_MAX_AGE_MS = 6 * 60 * 60 * 1000;
const WEBHOOK_JOB_QUEUES = [`${KIT_QUEUE_PREFIX}${WEBHOOK_QUEUE}`, `${KIT_QUEUE_PREFIX}${ORDERED_QUEUE}`];
export const STALE_MAX_PAGES = 10;
export async function staleOrphans(db, schema, cutoff) {
    const orphans = [];
    let after;
    for (let page = 0; page < STALE_MAX_PAGES && orphans.length < STALE_BATCH; page++) {
        const candidates = await db.query(`select i.id::text as id, i.replays, i.queued_at::text as queued_at from kit.webhook_inbox i
        where i.status = 'received' and i.queued_at < $1 ${after ? "and (i.queued_at, i.id) > ($2::timestamptz, $3::bigint)" : ""}
        order by i.queued_at, i.id limit ${STALE_BATCH}`, after ? [cutoff, after.queuedAt, after.id] : [cutoff]);
        if (candidates.rows.length === 0)
            break;
        const jobId = new Map(candidates.rows.map((r) => [uuidv5(`webhook:${r.id}:${r.replays}`), r.id]));
        const live = await db.query(`select id::text as id from ${schema}.job where name = any($2::text[]) and id = any($1::uuid[]) and state in ('created', 'retry', 'active')`, [[...jobId.keys()], WEBHOOK_JOB_QUEUES]);
        const liveIds = new Set(live.rows.map((r) => jobId.get(r.id)));
        for (const r of candidates.rows)
            if (!liveIds.has(r.id) && orphans.length < STALE_BATCH)
                orphans.push(r.id);
        if (candidates.rows.length < STALE_BATCH)
            break;
        const last = candidates.rows[candidates.rows.length - 1];
        after = { queuedAt: last.queued_at, id: last.id };
    }
    return orphans;
}
export async function runUpkeep(deps) {
    const { db, jobs, logger } = deps;
    const now = jobs.now();
    const summary = deadLetterSummary(db, logger, () => jobs.now());
    let swept = 0;
    for (const queue of [WEBHOOK_QUEUE, ORDERED_QUEUE]) {
        const failed = await jobs.failedJobs(`${KIT_QUEUE_PREFIX}${queue}`, SWEEP_BATCH);
        for (const job of failed) {
            const inboxId = job.data?.params?.inboxId;
            if (typeof inboxId === "string" && /^\d+$/.test(inboxId)) {
                const res = await db.query(`update kit.webhook_inbox set status = 'dead', dead_at = $2, updated_at = $2,
                  last_error = coalesce(last_error, '${SWEPT_FAILED_JOB} (the process stopped or the attempt expired)')
            where id = $1 and status = 'received'
            returning topic, shop_domain, webhook_id`, [inboxId, new Date(now).toISOString()]);
                for (const row of res.rows) {
                    logger.warn({ webhook: { inboxId, topic: row.topic, shop: row.shop_domain, webhookId: row.webhook_id } }, "webhook processing job failed without finishing: marked dead");
                    summary.record({ inboxId, topic: row.topic });
                }
                swept += res.rowCount ?? 0;
            }
            await jobs.deleteJob(`${KIT_QUEUE_PREFIX}${queue}`, job.id);
        }
    }
    const orphanIds = await staleOrphans(db, jobs.schema, new Date(now - RECEIVED_MAX_AGE_MS).toISOString());
    const stale = orphanIds.length
        ? await db.query(`update kit.webhook_inbox set status = 'dead', dead_at = $2, updated_at = $2,
                last_error = coalesce(last_error, 'no processing job finished it') || ' (received for longer than ' || $3::text || ' hours with no live job: ${SWEPT_STALE})'
          where id = any($4::bigint[]) and status = 'received' and queued_at < $1
          returning id::text as id, topic, shop_domain, webhook_id`, [new Date(now - RECEIVED_MAX_AGE_MS).toISOString(), new Date(now).toISOString(), RECEIVED_MAX_AGE_MS / 3_600_000, orphanIds])
        : { rows: [], rowCount: 0 };
    for (const row of stale.rows) {
        logger.warn({ webhook: { inboxId: row.id, topic: row.topic, shop: row.shop_domain, webhookId: row.webhook_id } }, "webhook received for too long with no job to finish it: marked dead");
        summary.record({ inboxId: row.id, topic: row.topic });
    }
    swept += stale.rowCount ?? 0;
    const cutoff = new Date(now - RETAIN_PROCESSED_MS).toISOString();
    let trimmed = 0;
    for (let i = 0; i < TRIM_MAX_BATCHES; i++) {
        const res = await db.query(TRIM_SQL, [cutoff]);
        trimmed += res.rowCount ?? 0;
        if ((res.rowCount ?? 0) < TRIM_BATCH)
            break;
    }
    const deadCutoff = new Date(now - RETAIN_DEAD_MS).toISOString();
    let deadTrimmed = 0;
    for (let i = 0; i < TRIM_MAX_BATCHES; i++) {
        const res = await db.query(DEAD_TRIM_SQL, [deadCutoff, [...COMPLIANCE_TOPICS]]);
        deadTrimmed += res.rowCount ?? 0;
        if ((res.rowCount ?? 0) < TRIM_BATCH)
            break;
    }
    const eventsCutoff = new Date(now - RETAIN_EVENTS_MS).toISOString();
    let events = 0;
    for (let i = 0; i < TRIM_MAX_BATCHES; i++) {
        const res = await db.query(EVENTS_TRIM_SQL, [eventsCutoff]);
        events += res.rowCount ?? 0;
        if ((res.rowCount ?? 0) < TRIM_BATCH)
            break;
    }
    summary.flush();
    if (trimmed || swept || events || deadTrimmed) {
        logger.info({ trimmed, swept, ...(deadTrimmed ? { deadTrimmed } : {}), ...(events ? { eventClaimsTrimmed: events } : {}) }, "webhook inbox upkeep");
    }
    return { trimmed, swept, deadTrimmed };
}
