import { createHash } from "node:crypto";
import { CLAIM_RESOURCE_SQL, ensureWebhooksSchema } from "./schema.js";
import { USAGE_FLUSH_MS, UsageMeter } from "./usage.js";
import { COMPLIANCE_TOPICS } from "./types.js";
export const WEBHOOK_ACTION = "kit:webhook";
export const WEBHOOK_QUEUE = "webhooks";
export const ORDERED_QUEUE = "webhooks-ordered";
export const WEBHOOK_RETRY_LIMIT = 8;
export const WEBHOOK_RETRIES = Object.freeze({ retryCount: WEBHOOK_RETRY_LIMIT, initialInterval: 10_000, maxInterval: 600_000 });
export const DEFAULT_HANDLER_TIMEOUT_MS = 180_000;
export class StoreTimeoutError extends Error {
    constructor(ms) {
        super(`storing the webhook took longer than ${ms} ms`);
        this.name = "StoreTimeoutError";
    }
}
export class BadPayloadError extends Error {
    constructor(reason) {
        super(reason);
        this.name = "BadPayloadError";
    }
}
export function processJob(handler, shopDomain, inboxId, replays) {
    const ordered = handler?.ordered === true;
    return {
        options: { id: `webhook:${inboxId}:${replays}`, retries: { ...WEBHOOK_RETRIES }, queue: { name: ordered ? ORDERED_QUEUE : WEBHOOK_QUEUE } },
        conn: {
            internal: true,
            unlimited: true,
            ...(ordered ? { fifoKey: shopDomain } : { groupKey: shopDomain }),
            timeoutMs: handler?.timeoutMs ?? DEFAULT_HANDLER_TIMEOUT_MS,
        },
    };
}
export function isCounted(w) {
    return w.door !== "reconcile" && !COMPLIANCE_TOPICS.includes(w.topic.toLowerCase());
}
export function utcDay(ms) {
    return new Date(ms).toISOString().slice(0, 10);
}
const NUL_ESCAPE = /(?<!\\)((?:\\\\)*)\\u0000/g;
export class Inbox {
    #deps;
    #usage;
    #ready;
    constructor(deps) {
        this.#deps = deps;
        this.#usage = new UsageMeter({
            db: deps.db,
            logger: deps.logger,
            now: () => deps.jobs.now(),
            flushMs: deps.usageFlushMs ?? USAGE_FLUSH_MS,
        });
    }
    close() {
        return this.#usage.close();
    }
    ready() {
        return (this.#ready ??= (async () => {
            await ensureWebhooksSchema(this.#deps.db);
            for (const ordered of [false, true]) {
                const { options, conn } = processJob({ ordered, timeoutMs: DEFAULT_HANDLER_TIMEOUT_MS }, "x.myshopify.com", "0", 0);
                await this.#deps.jobs.prepare({ kind: "global", action: WEBHOOK_ACTION }, options, conn);
            }
        })().catch((error) => {
            this.#ready = undefined;
            throw error;
        }));
    }
    async store(w, timeoutMs, opts = {}) {
        const trimmed = w.payload.trimStart();
        if (!trimmed.startsWith("{")) {
            opts.onSettled?.();
            throw new BadPayloadError("the body is not a JSON object");
        }
        const deadlineAt = performance.now() + timeoutMs;
        let timer;
        const deadline = new Promise((_, reject) => {
            timer = setTimeout(() => reject(new StoreTimeoutError(timeoutMs)), timeoutMs);
            timer.unref();
        });
        const work = this.#store(w, timeoutMs, deadlineAt, opts.fence);
        if (opts.onSettled) {
            const settled = opts.onSettled;
            work.then(settled, settled);
        }
        try {
            return await Promise.race([work, deadline]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    async #store(w, timeoutMs, deadlineAt, fence) {
        await this.ready();
        const { db, jobs } = this.#deps;
        const now = jobs.now();
        const at = new Date(now).toISOString();
        const payload = w.payload.includes("\\u0000") ? w.payload.replace(NUL_ESCAPE, "$1") : w.payload;
        try {
            const result = await db.transaction(async (tx) => {
                const left = Math.floor(deadlineAt - performance.now());
                if (left < 1)
                    throw new StoreTimeoutError(timeoutMs);
                await tx.query(`select set_config('statement_timeout', $1, true)`, [String(left)]);
                if (fence)
                    await fence(tx);
                if (this.#deps.admit && !(await this.#deps.admit(tx, w.topic, w.shopDomain)))
                    return { stored: false, dropped: "uninstalled", inboxId: null };
                const inserted = await tx.query(`insert into kit.webhook_inbox as i
             (webhook_id, event_id, topic, shop_domain, api_version, triggered_at, resource_gid, door, payload, received_at, queued_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, $7::jsonb ->> 'admin_graphql_api_id', $8, $7::jsonb, $9, $9, $9)
           on conflict (webhook_id) do nothing
           returning i.id::text as id, ${CLAIM_RESOURCE_SQL} as resource`, [w.webhookId, w.eventId, w.topic, w.shopDomain, w.apiVersion, w.triggeredAt?.toISOString() ?? null, payload, w.door, at]);
                const id = inserted.rows[0]?.id;
                if (!id) {
                    const existing = await tx.query(`select id::text as id from kit.webhook_inbox where webhook_id = $1`, [w.webhookId]);
                    return { stored: false, duplicate: true, inboxId: existing.rows[0]?.id ?? null };
                }
                let counted = isCounted(w);
                let otherBody;
                if (w.door !== "reconcile" && w.eventId) {
                    const sha = w.bodySha256 ?? createHash("sha256").update(w.payload, "utf8").digest("hex");
                    const resource = inserted.rows[0].resource;
                    const claimed = await tx.query(`insert into kit.webhook_events (topic, event_id, resource, shop_domain, inbox_id, received_at, body_sha256) values ($1, $2, $3, $4, $5, $6, $7)
             on conflict (topic, event_id, resource) do nothing`, [w.topic, w.eventId, resource, w.shopDomain, id, at, sha]);
                    if (!claimed.rowCount) {
                        const first = await tx.query(`select inbox_id::text as inbox_id, body_sha256 from kit.webhook_events where topic = $1 and event_id = $2 and resource = $3`, [w.topic, w.eventId, resource]);
                        const claim = first.rows[0];
                        if (claim?.body_sha256 === sha) {
                            await tx.query(`update kit.webhook_inbox set status = 'ignored', processed_at = $2, updated_at = $2, last_error = $3 where id = $1`, [
                                id,
                                at,
                                `another delivery of this Shopify event (same X-Shopify-Event-Id, resource and body) is inbox row ${claim.inbox_id}: not counted or processed again`,
                            ]);
                            return { stored: true, inboxId: id, counted: false, duplicateEvent: true };
                        }
                        counted = false;
                        otherBody = { topic: w.topic, eventId: w.eventId, resource, firstInboxId: claim?.inbox_id ?? null, claimedSha256: claim?.body_sha256 ?? null, sha256: sha };
                    }
                }
                const { options, conn } = processJob(this.#deps.handlerFor(w.topic), w.shopDomain, id, 0);
                await jobs.enqueue({ kind: "global", action: WEBHOOK_ACTION }, { inboxId: id }, options, { ...conn, db: tx });
                return { stored: true, inboxId: id, counted, ...(otherBody ? { otherBody } : {}) };
            });
            if (result.stored && result.counted)
                this.#usage.add(w.shopDomain, now);
            return result;
        }
        catch (error) {
            const code = error?.code;
            if (code === "22P02" || code === "22P05")
                throw new BadPayloadError("the body is not valid JSON");
            throw error;
        }
    }
}
