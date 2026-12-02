import { DB_UNREACHABLE, isConnectionError, logLimiter } from "../health/log-limit.js";
export const LAG_BEHIND_SECONDS = 15 * 60;
export const LAG_STALLED_SECONDS = 60 * 60;
export const DLQ_RECENT_WINDOW_HOURS = 24;
export const DLQ_SOFT_CAP = 10_000;
export const DLQ_OVER_SOFT_CAP = "webhook dead letters past the soft cap";
export const INBOX_MISSING = "webhook inbox not created";
export const INBOX_UNREADABLE = "webhook inbox not readable";
export const INBOX_MISSING_HINT = "the App creates the kit tables on start and on its next delivery when its database role may create the kit schema; otherwise run WEBHOOKS_SCHEMA_SQL as a role that may";
const directLimiters = new WeakMap();
function limiterFor(db) {
    let limiter = directLimiters.get(db);
    if (!limiter) {
        limiter = logLimiter();
        directLimiters.set(db, limiter);
    }
    return limiter;
}
function failure(check, error, logger, shouldLog) {
    const err = error;
    if (shouldLog(`${check}:${err?.code ?? ""}:${err?.message}`)) {
        logger.error({ err: { message: err?.message ?? String(error), code: err?.code } }, `/health: ${check} could not read the webhook inbox`);
    }
    if (err?.code === "42P01" || err?.code === "3F000")
        return { ok: false, error: INBOX_MISSING, hint: INBOX_MISSING_HINT };
    return { ok: false, error: isConnectionError(error) ? DB_UNREACHABLE : INBOX_UNREADABLE };
}
export async function inboxLag(db, now, logger, shouldLog = limiterFor(db)) {
    try {
        const { rows } = await db.query(`select count(*)::int as received, extract(epoch from ($1::timestamptz - min(queued_at)))::float8 as lag
         from kit.webhook_inbox where status = 'received'`, [new Date(now).toISOString()]);
        const received = Number(rows[0]?.received ?? 0);
        const lagSeconds = Math.max(0, Math.round(Number(rows[0]?.lag ?? 0)));
        const status = lagSeconds > LAG_STALLED_SECONDS ? "stalled" : lagSeconds > LAG_BEHIND_SECONDS ? "behind" : "ok";
        return { ok: status !== "stalled", status, lagSeconds, received, behindAfterSeconds: LAG_BEHIND_SECONDS, stalledAfterSeconds: LAG_STALLED_SECONDS };
    }
    catch (error) {
        return failure("inboxLag", error, logger, shouldLog);
    }
}
export async function deadLetters(db, now, logger, shouldLog = limiterFor(db)) {
    try {
        const { rows } = await db.query(`select count(*)::int as dead,
              count(*) filter (where dead_at > $1::timestamptz - make_interval(hours => $2))::int as recent
         from kit.webhook_inbox where status = 'dead'`, [new Date(now).toISOString(), DLQ_RECENT_WINDOW_HOURS]);
        const dead = Number(rows[0]?.dead ?? 0);
        const recent = Number(rows[0]?.recent ?? 0);
        const overCap = dead > DLQ_SOFT_CAP;
        if (overCap && shouldLog("dlq:over-soft-cap"))
            logger.error({ dlq: { dead, deadLast24h: recent, softCap: DLQ_SOFT_CAP } }, DLQ_OVER_SOFT_CAP);
        const status = overCap ? "too many dead letters" : recent > 0 ? "new dead letters" : dead > 0 ? "old dead letters" : "empty";
        return {
            ok: true,
            status,
            dead,
            deadLast24h: recent,
            softCap: DLQ_SOFT_CAP,
            ...(overCap ? { overSoftCap: true } : {}),
            ...(dead > 0 ? { hint: "glow-kit webhooks replay <inbox id>" } : {}),
        };
    }
    catch (error) {
        return failure("dlq", error, logger, shouldLog);
    }
}
