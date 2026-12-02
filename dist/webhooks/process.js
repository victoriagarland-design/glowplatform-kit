import { LOG_REPEAT_INTERVAL_MS, logLimiter } from "../health/log-limit.js";
import { capture, reportingOn } from "../report/reporter.js";
import { INTERNAL } from "../tenancy/index.js";
import { WEBHOOK_RETRY_LIMIT } from "./store.js";
import { COMPLIANCE_TOPICS } from "./types.js";
import { createUpsert, noUpsert, UpsertError } from "./upsert.js";
import { logSafeMessage } from "../app/request-log.js";
export class HandlerTimeoutError extends Error {
    constructor(ms) {
        super(`the webhook handler did not finish within ${ms} ms`);
        this.name = "HandlerTimeoutError";
    }
}
const MAX_ERROR = 2000;
export const NO_SHOP_HOLD_MS = 15 * 60 * 1000;
function errorText(error) {
    return logSafeMessage(error, { max: MAX_ERROR });
}
export const DEAD_LETTER_ALERT = "webhook dead letters";
export const DEAD_LETTER_MAX_TOPICS = 20;
const OTHER_TOPICS = "(other topics)";
export class DeadLetterSummary {
    #now;
    #logger;
    #may;
    #intervalMs;
    #timers;
    #timer;
    #closed = false;
    #held;
    constructor(logger, now, intervalMs = LOG_REPEAT_INTERVAL_MS, timers = globalThis) {
        this.#logger = logger;
        this.#now = now;
        this.#intervalMs = intervalMs;
        this.#timers = timers;
        this.#may = logLimiter(intervalMs, now, 1);
    }
    close() {
        this.#closed = true;
        this.#disarm();
        this.flush();
    }
    #arm() {
        if (this.#timer !== undefined)
            return;
        const timer = this.#timers.setInterval(() => {
            this.flush();
            if (!this.#held)
                this.#disarm();
        }, this.#intervalMs);
        timer?.unref?.();
        this.#timer = timer;
    }
    #disarm() {
        if (this.#timer === undefined)
            return;
        this.#timers.clearInterval(this.#timer);
        this.#timer = undefined;
    }
    record(row) {
        const t = this.#now();
        const h = (this.#held ??= { count: 0, topics: new Map(), first: row.inboxId, last: row.inboxId, since: t, until: t });
        h.count += 1;
        h.last = row.inboxId;
        h.until = t;
        const topic = h.topics.has(row.topic) || h.topics.size < DEAD_LETTER_MAX_TOPICS ? row.topic : OTHER_TOPICS;
        h.topics.set(topic, (h.topics.get(topic) ?? 0) + 1);
        if (!this.flush())
            this.#arm();
    }
    flush() {
        const h = this.#held;
        if (!h || !(this.#may("dead") || this.#closed))
            return false;
        this.#logger.error({
            deadLetters: {
                count: h.count,
                topics: Object.fromEntries(h.topics),
                firstInboxId: h.first,
                lastInboxId: h.last,
                since: new Date(h.since).toISOString(),
                until: new Date(h.until).toISOString(),
                intervalSeconds: 60,
            },
            hint: "glow-kit webhooks replay <inbox id>",
        }, DEAD_LETTER_ALERT);
        this.#held = undefined;
        return true;
    }
}
const summaries = new WeakMap();
export function deadLetterSummary(db, logger, now) {
    let s = summaries.get(db);
    if (!s)
        summaries.set(db, (s = new DeadLetterSummary(logger, now)));
    return s;
}
export class Processor {
    #d;
    #summary;
    constructor(deps) {
        this.#d = deps;
        this.#summary = deadLetterSummary(deps.db, deps.logger, () => deps.jobs.now());
    }
    #now() {
        return new Date(this.#d.jobs.now()).toISOString();
    }
    close() {
        this.#summary.close();
    }
    async run(inboxId, retryCount, jobLogger) {
        const { db } = this.#d;
        const claimed = await db.query(`update kit.webhook_inbox set attempts = attempts + 1, updated_at = $2
       where id = $1 and status = 'received'
       returning id::text as id, webhook_id, event_id, topic, shop_domain, api_version, triggered_at, door, payload, attempts,
                 (extract(epoch from queued_at) * 1000)::float8 as queued_ms`, [inboxId, this.#now()]);
        const row = claimed.rows[0];
        if (!row)
            return "stale";
        const logger = jobLogger.child({ webhook: { inboxId: row.id, topic: row.topic, shop: row.shop_domain, webhookId: row.webhook_id, attempt: row.attempts } });
        if (this.#d.admit && !(await this.#d.admit(db, row.topic, row.shop_domain))) {
            await db.query(`update kit.webhook_inbox set status = 'ignored', last_error = $3, processed_at = $2, updated_at = $2 where id = $1 and status = 'received'`, [row.id, this.#now(), "the Shop is uninstalled: dropped"]);
            logger.info("the Shop is uninstalled: dropped");
            return "ignored";
        }
        const handler = this.#d.handlerFor(row.topic);
        if (!handler) {
            if (COMPLIANCE_TOPICS.includes(row.topic)) {
                return this.#dead(row, `no handler for the compliance topic ${row.topic}`, logger, "compliance webhook has no handler: marked dead");
            }
            await db.query(`update kit.webhook_inbox set status = 'ignored', processed_at = $2, updated_at = $2 where id = $1 and status = 'received'`, [row.id, this.#now()]);
            logger.info("no handler for this topic: ignored");
            return "ignored";
        }
        try {
            await this.#runHandler(handler, row, logger);
            return "processed";
        }
        catch (error) {
            const message = errorText(error);
            if (error instanceof UpsertError && !error.retryable) {
                return this.#dead(row, message, logger, "webhook handler failed with an error no retry can change: marked dead", error, error);
            }
            if (error instanceof UpsertError && error.noShop && this.#d.jobs.now() - Number(row.queued_ms) >= NO_SHOP_HOLD_MS) {
                return this.#dead(row, message, logger, "the Shop still has no shopifyShop row after the hold: marked dead", error, error);
            }
            if (retryCount >= WEBHOOK_RETRY_LIMIT || row.attempts > WEBHOOK_RETRY_LIMIT) {
                return this.#dead(row, message, logger, "webhook handler failed on its last attempt: marked dead", error instanceof UpsertError ? error : undefined, error);
            }
            await db
                .query(`update kit.webhook_inbox set last_error = $2, updated_at = $3 where id = $1 and status = 'received'`, [row.id, message, this.#now()])
                .catch((e) => logger.warn({ err: { message: e.message } }, "could not record the webhook error"));
            logger.warn({ err: { message } }, "webhook handler failed; it will be retried");
            throw error;
        }
    }
    async #dead(row, message, logger, line, cause, thrown) {
        if (await this.#markDead(row.id, message)) {
            const err = { message, ...(cause?.code ? { code: cause.code } : {}), ...(cause?.constraint ? { constraint: cause.constraint } : {}) };
            logger.warn({ err }, line);
            this.#summary.record({ inboxId: row.id, topic: row.topic });
            if (thrown !== undefined && reportingOn())
                capture(thrown, { kind: "webhook", name: row.topic, shop: { domain: row.shop_domain } });
            return "dead";
        }
        logger.info({ err: { message } }, "webhook already finished; not marked dead");
        return "stale";
    }
    async #markDead(id, message) {
        const now = this.#now();
        const res = await this.#d.db.query(`update kit.webhook_inbox set status = 'dead', dead_at = $2, last_error = $3, updated_at = $2 where id = $1 and status = 'received'`, [id, now, message]);
        return res.rowCount === 1;
    }
    async #runHandler(h, row, logger) {
        const compat = this.#d.compat;
        if (h.transactional && !compat)
            throw new Error(`webhook handler for ${h.topic} is transactional, which needs the App's compat options`);
        const shopId = compat?.shops ? await compat.shops.idOf(row.shop_domain) : null;
        const connections = compat ? compat.connectionsFor(INTERNAL) : {};
        if (shopId !== null)
            connections.shopify?.setCurrentShop?.(shopId);
        const payload = row.payload;
        const controller = new AbortController();
        const ctx = {
            topic: row.topic,
            payload,
            shop: { domain: row.shop_domain, id: shopId },
            webhookId: row.webhook_id,
            eventId: row.event_id,
            apiVersion: row.api_version,
            triggeredAt: row.triggered_at,
            door: row.door,
            inboxId: row.id,
            attempt: row.attempts,
            signal: controller.signal,
            api: this.#d.api,
            logger,
            connections,
            upsert: compat ? createUpsert({ schema: compat.schema, runner: compat.runner, now: () => this.#d.jobs.now(), signal: controller.signal }, shopId) : noUpsert,
            trigger: { type: "shopify_webhook", topic: row.topic, payload, shopId },
        };
        const markProcessed = (run) => run(`update kit.webhook_inbox set status = 'processed', processed_at = $2, last_error = null, updated_at = $2 where id = $1 and status = 'received'`, [
            row.id,
            this.#now(),
        ]);
        const attempt = h.transactional
            ? compat.runner.transaction(async () => {
                await h.handler(ctx);
                await markProcessed((t, p) => compat.runner.query(t, p));
            }, { signal: controller.signal })
            : (async () => {
                await h.handler(ctx);
            })();
        attempt.catch(() => { });
        let timer;
        try {
            await Promise.race([
                attempt,
                new Promise((_, reject) => {
                    timer = setTimeout(() => {
                        const error = new HandlerTimeoutError(h.timeoutMs);
                        controller.abort(error);
                        reject(error);
                    }, h.timeoutMs);
                    timer.unref();
                }),
            ]);
        }
        finally {
            clearTimeout(timer);
        }
        if (!h.transactional)
            await markProcessed((t, p) => this.#d.db.query(t, p));
    }
}
