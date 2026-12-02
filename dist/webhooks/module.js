import { createHash } from "node:crypto";
import { intFromEnv } from "../config/env.js";
import { withTimeout } from "../db/database.js";
import { logLimiter } from "../health/log-limit.js";
import { checkTopicBelongsToApp, resolveWebhooks, selectDoors } from "./declare.js";
import { canonicalFields, isTopic, parseMeta, payloadShop, SHOP_DOMAIN, verifyHmac, webhookSecrets } from "./headers.js";
import { deadLetters, inboxLag } from "./health.js";
import { Processor } from "./process.js";
import { FORGED_REASONS, Quarantine, QUARANTINE_FLUSH_MS, quarantineHealth } from "./quarantine.js";
import { Admission, DOOR_RETRY_AFTER_SECONDS, doorConcurrency } from "./admission.js";
import { BadPayloadError, Inbox, WEBHOOK_ACTION } from "./store.js";
import { USAGE_FLUSH_MS } from "./usage.js";
import { COMPLIANCE_TOPICS } from "./types.js";
import { runUpkeep, UPKEEP_ACTION } from "./upkeep.js";
import { drainPendingDeletes, safeMessage } from "../files/pending-deletes.js";
import { HTTPS_PATH, PUBSUB_PATH } from "./paths.js";
import { capture, reportingOn } from "../report/reporter.js";
export { HTTPS_PATH, PUBSUB_PATH };
export const DOOR_ANSWER = Object.freeze({
    stored: "stored",
    duplicate: "duplicate",
    dropped: "dropped",
    badRequest: "bad request",
    unauthorized: "unauthorized",
    tooLarge: "too large",
    unavailable: "unavailable",
});
export const WEBHOOKS_ENV = {
    WEBHOOKS_STARTUP_TIMEOUT_MS: "How long startup waits for inbox tables and queues before listening in degraded mode (default 2000 ms).",
    WEBHOOKS_STORE_TIMEOUT_MS: "How long a door waits for the inbox write to commit before answering 503 (default 4000; Shopify allows 5 s).",
    WEBHOOKS_DOOR_CONCURRENCY: "Webhook stores one process runs at once, waiting for a connection included; past it a door answers 503 with Retry-After at once (default 8 × DB_POOL_MAX).",
    WEBHOOKS_USAGE_FLUSH_MS: "How often counted webhooks are written to kit.usage_daily (default 1000 ms; also on shutdown). A crash that skips shutdown loses at most this much metering.",
    WEBHOOKS_QUARANTINE_FLUSH_MS: "How often the doors write their quarantine counts to kit.webhook_quarantine (default 10000).",
    SHOPIFY_API_SECRET: "The app's client secret: the HMAC key Shopify signs webhooks with. Both doors need it (the Pub/Sub door answers 503 without it).",
    SHOPIFY_API_SECRET_PREVIOUS: "Optional, comma-separated: earlier client secrets still accepted while a rotation overlaps.",
    KIT_PUSH_AUDIENCE: "gcp, Pub/Sub door: the OIDC audience the push subscription's token carries (its push endpoint URL unless set otherwise).",
    KIT_PUSH_SERVICE_ACCOUNT: "gcp, Pub/Sub door: the service account email the push subscription signs as.",
    WEBHOOKS_CUTOVER: "on: mount every door webhooks.doors lists, while subscriptions move between Pub/Sub and HTTPS. Default off: only the door this environment's delivery uses (GLOW_ENV picks it).",
};
const HTTPS_BODY_LIMIT = 10 * 1024 * 1024;
const PUBSUB_BODY_LIMIT = 16 * 1024 * 1024;
export function webhooksModule(opts) {
    const resolved = resolveWebhooks(opts.webhooks);
    return {
        name: "webhooks",
        register(kit) {
            checkTopicBelongsToApp(resolved, kit.env);
            const logger = kit.logger.child({ module: "webhooks" });
            const healthShouldLog = logLimiter();
            const handlerFor = (topic) => resolved.handlers.get(topic);
            for (const h of resolved.handlers.values()) {
                if (h.transactional && !opts.compat)
                    throw new Error(`the ${h.topic} handler is transactional, which needs the App's compat options`);
            }
            const storeTimeoutMs = intFromEnv(kit.env, "WEBHOOKS_STORE_TIMEOUT_MS", 4000, { min: 100, max: 4500 });
            const inbox = new Inbox({
                db: kit.db,
                jobs: kit.jobs,
                handlerFor,
                admit: opts.admit,
                logger,
                usageFlushMs: intFromEnv(kit.env, "WEBHOOKS_USAGE_FLUSH_MS", USAGE_FLUSH_MS, { min: 100, max: 60_000 }),
            });
            kit.onClose(() => inbox.close());
            const processor = new Processor({
                db: kit.db, jobs: kit.jobs, api: kit.api, logger, compat: opts.compat,
                handlerFor: (topic) => handlerFor(topic) ?? opts.reconcileHandlers?.get(topic), admit: opts.admit,
            });
            kit.onClose(() => processor.close());
            kit.jobs.register(WEBHOOK_ACTION, async (params, ctx) => {
                await processor.run(String(params.inboxId), ctx.retryCount, ctx.logger);
            });
            kit.jobs.register(UPKEEP_ACTION, async (_params, ctx) => {
                const result = await runUpkeep({ db: kit.db, jobs: kit.jobs, logger: ctx.logger });
                try {
                    await drainPendingDeletes({ db: kit.db, files: () => kit.files(), logger: ctx.logger, ...(opts.compat ? { schema: opts.compat.schema } : {}) });
                }
                catch (error) {
                    ctx.logger.error({ err: safeMessage(error) }, "the dropped-file drain failed; the next upkeep run tries again");
                }
                return result;
            });
            kit.health.register("inboxLag", (ctx) => inboxLag(ctx?.db ?? kit.db, kit.jobs.now(), logger, healthShouldLog));
            kit.health.register("dlq", (ctx) => deadLetters(ctx?.db ?? kit.db, kit.jobs.now(), logger, healthShouldLog));
            if (opts.mountDoors && resolved.doors.length) {
                const selected = selectDoors(resolved, kit.env);
                if (resolved.apiVersion === null) {
                    throw new Error('webhooks: declare webhooks.apiVersion (the deployed Shopify config\'s api_version, e.g. "2026-10"): the doors take only that version');
                }
                const quarantine = new Quarantine({
                    db: kit.db,
                    logger,
                    now: () => kit.jobs.now(),
                    flushMs: intFromEnv(kit.env, "WEBHOOKS_QUARANTINE_FLUSH_MS", QUARANTINE_FLUSH_MS, { min: 100, max: 600_000 }),
                });
                kit.onClose(() => quarantine.close());
                kit.health.register("webhookQuarantine", () => quarantineHealth(kit.db, quarantine, kit.jobs.now(), logger));
                const doors = new Doors(kit, inbox, quarantine, {
                    storeTimeoutMs,
                    admission: new Admission(doorConcurrency(kit.env)),
                    topics: new Set([...resolved.handlers.keys(), ...COMPLIANCE_TOPICS]),
                    apiVersions: new Set([resolved.apiVersion, ...resolved.acceptApiVersions]),
                });
                if (selected.doors.includes("pubsub") && !webhookSecrets(kit.env).length) {
                    logger.error("SHOPIFY_API_SECRET is not set: the Pub/Sub door answers 503 to every delivery until it is, so they wait in Pub/Sub");
                }
                if (selected.doors.length > 1 && kit.env.WEBHOOKS_CUTOVER?.trim().toLowerCase() === "on") {
                    logger.warn({ doors: selected.doors }, "WEBHOOKS_CUTOVER=on: both webhook doors are mounted; turn it off once every subscription delivers to one door");
                }
                else {
                    logger.info({ doors: selected.doors, why: selected.why }, "webhook doors mounted");
                }
                kit.fastify.register(async (scope) => doors.mount(scope, selected.doors));
            }
            kit.fastify.addHook("onReady", async () => {
                const timeoutMs = intFromEnv(kit.env, "WEBHOOKS_STARTUP_TIMEOUT_MS", 2000, { min: 100, max: 30000 });
                await withTimeout(timeoutMs, () => inbox.ready()).catch((error) => logger.warn({ err: { message: error.message, code: error?.code }, timeoutMs }, "webhook inbox not ready at startup; deliveries will wait or retry"));
            });
        },
    };
}
class Doors {
    kit;
    inbox;
    quarantine;
    rules;
    #shouldLog = logLimiter();
    constructor(kit, inbox, quarantine, rules) {
        this.kit = kit;
        this.inbox = inbox;
        this.quarantine = quarantine;
        this.rules = rules;
    }
    mount(scope, doors) {
        scope.removeAllContentTypeParsers();
        scope.addContentTypeParser("*", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
        scope.setErrorHandler((error, request, reply) => {
            const status = error?.statusCode ?? 500;
            if (status >= 500) {
                request.log.error({ err: { message: error?.message } }, "webhook door error");
                if (reportingOn())
                    capture(error, { kind: "webhook", name: "door" });
            }
            if (status === 413)
                return answer(reply, 413, DOOR_ANSWER.tooLarge);
            if (status >= 400 && status < 500)
                return answer(reply, 400, DOOR_ANSWER.badRequest);
            return answer(reply, 503, DOOR_ANSWER.unavailable);
        });
        if (doors.includes("https"))
            scope.post(HTTPS_PATH, { bodyLimit: HTTPS_BODY_LIMIT, logLevel: "warn" }, (req, reply) => this.https(req, reply));
        if (doors.includes("pubsub"))
            scope.post(PUBSUB_PATH, { bodyLimit: PUBSUB_BODY_LIMIT, logLevel: "warn", onRequest: (req, reply) => this.pubsubAuth(req, reply) }, (req, reply) => this.pubsub(req, reply));
    }
    #warn(request, key, details, message) {
        if (this.#shouldLog(key))
            request.log.warn(details, message);
    }
    #quarantine(request, reply, door, reason, fields) {
        this.quarantine.add(door, reason);
        const topic = safeTopic(fields);
        this.#warn(request, FORGED_REASONS.includes(reason) ? `${door}:quarantine:${reason}` : `${door}:quarantine:${reason}:${topic ?? ""}`, { webhook: { door, reason, topic: topic ?? null, claimedShop: safeShop(fields) ?? null, apiVersion: safeVersion(fields) ?? null } }, "webhook quarantined: acked, not stored or metered");
        return answer(reply, 200, DOOR_ANSWER.dropped);
    }
    async https(request, reply) {
        const body = rawBody(request);
        const fields = canonicalFields(request.headers);
        const secrets = webhookSecrets(this.kit.env);
        if (!secrets.length) {
            this.#warn(request, "https:no-secret", {}, "webhook refused: SHOPIFY_API_SECRET is not set, so no HMAC can be checked");
            return answer(reply, 401, DOOR_ANSWER.unauthorized);
        }
        if (!verifyHmac(body, fields.hmac, secrets)) {
            this.#warn(request, "https:hmac", { shop: safeShop(fields) }, "webhook refused: bad or missing HMAC");
            return answer(reply, 401, DOOR_ANSWER.unauthorized);
        }
        return this.#store(request, reply, fields, body, "https");
    }
    async pubsubAuth(request, reply) {
        const auth = await this.kit.verifyServiceRequest("push", request.headers);
        if (!auth.ok) {
            this.#warn(request, `pubsub:auth:${auth.reason}`, { reason: auth.reason }, auth.unavailable ? "Pub/Sub push not checked: Google's keys unavailable" : "Pub/Sub push refused");
            return auth.unavailable ? answer(reply, 503, DOOR_ANSWER.unavailable) : answer(reply, 401, DOOR_ANSWER.unauthorized);
        }
    }
    async pubsub(request, reply) {
        let envelope;
        try {
            envelope = JSON.parse(rawBody(request).toString("utf8"));
        }
        catch {
            return answer(reply, 400, DOOR_ANSWER.badRequest);
        }
        const message = envelope?.message;
        if (message === null || typeof message !== "object" || Array.isArray(message)) {
            this.#warn(request, "pubsub:envelope", {}, "Pub/Sub push refused: not a push envelope");
            return answer(reply, 400, DOOR_ANSWER.badRequest);
        }
        const data = message.data;
        const attributes = message.attributes;
        if (typeof data !== "string" || (attributes !== undefined && (attributes === null || typeof attributes !== "object" || Array.isArray(attributes)))) {
            return this.#quarantine(request, reply, "pubsub", "envelope bad", {});
        }
        const body = Buffer.from(data, "base64");
        const fields = canonicalFields((attributes ?? {}));
        const secrets = webhookSecrets(this.kit.env);
        if (!secrets.length) {
            this.#warn(request, "pubsub:no-secret", {}, "Pub/Sub webhook not taken: SHOPIFY_API_SECRET is not set, so no HMAC can be checked; answering 503");
            return answer(reply, 503, DOOR_ANSWER.unavailable);
        }
        if (fields.hmac === undefined)
            return this.#quarantine(request, reply, "pubsub", "hmac missing", fields);
        if (!verifyHmac(body, fields.hmac, secrets))
            return this.#quarantine(request, reply, "pubsub", "hmac bad", fields);
        return this.#store(request, reply, fields, body, "pubsub");
    }
    async #store(request, reply, fields, body, door) {
        const meta = parseMeta(fields);
        if (!meta.ok) {
            this.#warn(request, `${door}:meta:${meta.reason}`, { reason: meta.reason }, "webhook refused");
            return answer(reply, 400, DOOR_ANSWER.badRequest);
        }
        if (!this.rules.topics.has(meta.topic))
            return this.#quarantine(request, reply, door, "topic not registered", fields);
        if (meta.apiVersion === null || !this.rules.apiVersions.has(meta.apiVersion))
            return this.#quarantine(request, reply, door, "api version", fields);
        const named = payloadShop(meta.topic, body);
        if (named !== undefined && named !== meta.shopDomain)
            return this.#quarantine(request, reply, door, "shop mismatch", fields);
        const w = {
            webhookId: meta.webhookId,
            eventId: meta.eventId,
            topic: meta.topic,
            shopDomain: meta.shopDomain,
            apiVersion: meta.apiVersion,
            triggeredAt: meta.triggeredAt,
            door,
            payload: body.toString("utf8"),
            bodySha256: createHash("sha256").update(body).digest("hex"),
        };
        const release = this.rules.admission.tryAcquire();
        if (!release) {
            this.#warn(request, `${door}:admission`, { admission: { held: this.rules.admission.held(), limit: this.rules.admission.limit } }, "webhook not stored: this process is running as many stores as it admits; answering 503 so it is retried");
            reply.header("retry-after", String(DOOR_RETRY_AFTER_SECONDS));
            return answer(reply, 503, DOOR_ANSWER.unavailable);
        }
        try {
            const result = await this.inbox.store(w, this.rules.storeTimeoutMs, { onSettled: release });
            if (result.stored && result.otherBody) {
                const o = result.otherBody;
                this.#warn(request, `${door}:other-body:${meta.topic}`, { webhook: { door, topic: o.topic, eventId: o.eventId, resource: o.resource, claimedSha256: o.claimedSha256?.slice(0, 12) ?? null, sha256: o.sha256.slice(0, 12) } }, "webhook event already claimed with another body: stored and processed, not counted again");
            }
            if (!result.stored && "dropped" in result)
                return answer(reply, 200, DOOR_ANSWER.dropped);
            return answer(reply, 200, result.stored && !result.duplicateEvent ? DOOR_ANSWER.stored : DOOR_ANSWER.duplicate);
        }
        catch (error) {
            if (error instanceof BadPayloadError) {
                this.#warn(request, `${door}:payload`, { shop: meta.shopDomain, topic: meta.topic, reason: error.message }, "webhook refused");
                return answer(reply, 400, DOOR_ANSWER.badRequest);
            }
            const err = error;
            this.#warn(request, `${door}:store:${err?.name}:${err?.code ?? ""}`, { err: { message: err?.message, code: err?.code } }, "webhook not stored: answering 503 so it is retried");
            return answer(reply, 503, DOOR_ANSWER.unavailable);
        }
    }
}
function rawBody(request) {
    return Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0);
}
function safeShop(fields) {
    const d = fields.shopDomain?.toLowerCase();
    return d && SHOP_DOMAIN.test(d) ? d : undefined;
}
function safeTopic(fields) {
    const t = fields.topic?.toLowerCase();
    return isTopic(t) ? t : undefined;
}
function safeVersion(fields) {
    return fields.apiVersion && /^(\d{4}-\d{2}|unstable)$/.test(fields.apiVersion) ? fields.apiVersion : undefined;
}
function answer(reply, status, text) {
    return reply.code(status).header("cache-control", "no-store").type("text/plain; charset=utf-8").send(text);
}
