import { serverTiming, startTiming, timed } from "../app/server-timing.js";
import { BROWSER_ENQUEUE_MAX_RETRIES, JOB_RESULT_MAX_WAIT_MS, RPC_PATH } from "./client/wire.js";
import { asBrowserError, errors, KitApiError } from "./errors.js";
import { capture, reportingOn } from "../report/reporter.js";
const OPS = new Set(["findMany", "findOne", "findFirst", "action", "bulkAction", "globalAction", "directUploadToken", "enqueue", "jobResult"]);
export const JOB_POLL_MS = 250;
export const SHOP_QUEUED_JOBS_MAX = 20;
function jobNotFound() {
    return new KitApiError(404, {
        errors: [{ message: "GGT_RECORD_NOT_FOUND: Record Not Found Error: no background action with that id", extensions: { statusCode: 404, code: "GGT_RECORD_NOT_FOUND", fromSandbox: false } }],
        kind: "operation",
    });
}
function jobsUnavailable() {
    return new KitApiError(503, {
        errors: [{ message: "GGT_SERVICE_UNAVAILABLE: background actions are not available right now; try again shortly", extensions: { statusCode: 503, code: "GGT_SERVICE_UNAVAILABLE", fromSandbox: false } }],
        kind: "operation",
    });
}
function jobLost() {
    return errors.actionFailed("the background action did not finish (it was stopped or timed out before it could answer)").body;
}
export const RPC_BODY_LIMIT = 2 * 1024 * 1024;
export function mountRpc(fastify, engine, resolveShop, options = {}) {
    const preHandler = options.preHandler;
    fastify.post(RPC_PATH, {
        bodyLimit: RPC_BODY_LIMIT,
        onRequest: async (request, reply) => {
            startTiming(request);
            if (preHandler)
                await preHandler(request, reply);
        },
        onSend: async (request, reply, payload) => {
            reply.header("server-timing", serverTiming(request));
            return payload;
        },
    }, async (request, reply) => {
        let shopId;
        try {
            const body = parseRequest(request.body);
            const resolution = await timed(request, "shop", async () => resolveShop(request));
            if ("refuse" in resolution) {
                if (resolution.refuse === "invalidKey")
                    throw errors.invalidApiKey();
                if (body.op === "directUploadToken")
                    throw errors.permissionDenied("unauthenticated", "getDirectUploadToken", "files");
                if (body.op === "jobResult")
                    throw errors.permissionDenied("unauthenticated", "read", "backgroundAction");
                const verb = body.op === "findMany" || body.op === "findOne" || body.op === "findFirst" ? "read" : body.op === "deleteMany" ? "delete" : body.action;
                throw errors.permissionDenied("unauthenticated", verb, body.op === "globalAction" || body.op === "enqueue" ? body.action : body.model);
            }
            const principal = { kind: "shop", shopId: String(resolution.shopId) };
            shopId = principal.shopId;
            if (body.op === "enqueue" || body.op === "jobResult") {
                const jobs = options.jobs;
                if (!jobs)
                    throw errors.badRequest(`rpc ${body.op}: this App has no background jobs`);
                let data;
                try {
                    data = body.op === "enqueue" ? await enqueue(engine, jobs, body, principal.shopId) : await jobResult(engine.options.runner, jobs, body, principal.shopId, reply);
                }
                catch (error) {
                    if (error instanceof KitApiError)
                        throw error;
                    request.log.error({ err: error }, `compat rpc ${body.op}: the jobs service failed`);
                    if (reportingOn())
                        capture(error, { kind: "rpc", name: rpcName(body), shop: { id: shopId } });
                    throw jobsUnavailable();
                }
                return reply.code(200).header("cache-control", "no-store").send({ data });
            }
            const result = await timed(request, READ_OPS.has(body.op) ? "db" : "handler", () => engine.handle(body, principal));
            return reply.code(200).header("cache-control", "no-store").send(result);
        }
        catch (error) {
            const e = asBrowserError(error);
            if (e.status >= 500) {
                request.log.error({ err: error }, "compat rpc failed");
                if (reportingOn())
                    capture(error, { kind: "rpc", name: rpcName(request.body), shop: { id: shopId } });
            }
            if (e.body.errors.some((error) => error.extensions?.code === "GGT_TOO_MANY_REQUESTS" || error.extensions?.code === "GGT_SERVICE_UNAVAILABLE"))
                reply.header("retry-after", "1");
            return reply.code(e.status).header("cache-control", "no-store").send(e.body);
        }
    });
}
const READ_OPS = new Set(["findMany", "findOne", "findFirst"]);
function rpcName(body) {
    const b = body && typeof body === "object" ? body : {};
    const part = (v) => (typeof v === "string" && /^[A-Za-z0-9_:.-]{1,80}$/.test(v) ? v : undefined);
    const op = part(b.op) ?? "unknown op";
    const target = [part(b.model), part(b.action)].filter(Boolean).join(".");
    return target ? `${op} ${target}` : op;
}
async function enqueue(engine, jobs, body, shopId) {
    engine.checkGlobalAction(body.action, { kind: "shop", shopId });
    await jobs.prepare(shopId, body.action);
    const runner = engine.options.runner;
    const { id } = await runner.forShop(shopId, () => runner.transaction(async () => {
        await runner.query("select pg_advisory_xact_lock(hashtextextended($1, 0))", [`glow-kit:browser-jobs:${shopId}`]);
        if ((await jobs.queued(shopId, SHOP_QUEUED_JOBS_MAX, runner)) >= SHOP_QUEUED_JOBS_MAX)
            throw tooManyQueued();
        return jobs.enqueue(shopId, body.action, body.params ?? {}, body.options ?? {}, runner);
    }));
    void Promise.resolve(jobs.kick()).catch(() => { });
    return { id };
}
const STATUS = { created: "queued", retry: "queued", active: "running", completed: "succeeded", failed: "failed", cancelled: "failed" };
function tooManyQueued() {
    return errors.shopBusy(`this Shop already has ${SHOP_QUEUED_JOBS_MAX} background actions waiting to run; try again once some have finished`);
}
async function jobResult(runner, jobs, body, shopId, reply) {
    const deadline = Date.now() + Math.min(body.waitMs ?? 0, JOB_RESULT_MAX_WAIT_MS);
    let gone = false;
    const onClose = () => void (gone = true);
    reply.raw.once("close", onClose);
    try {
        for (;;) {
            const job = await runner.forShop(shopId, () => jobs.read(shopId, body.id, runner));
            if (!job)
                throw jobNotFound();
            const status = STATUS[job.state] ?? "queued";
            if (status === "succeeded" || status === "failed")
                return finished(body.id, status, job.output);
            if (status === "queued")
                void Promise.resolve(jobs.kick()).catch(() => { });
            const left = deadline - Date.now();
            if (left <= 0 || gone)
                return { id: body.id, status };
            await new Promise((resolve) => setTimeout(resolve, Math.min(JOB_POLL_MS, left)));
        }
    }
    finally {
        reply.raw.off("close", onClose);
    }
}
function finished(id, status, output) {
    const o = output && typeof output === "object" ? output : undefined;
    const ours = o?.kit === 1;
    const body = o?.body;
    if (status === "succeeded" && ours && o?.ok === true && body && typeof body === "object" && "data" in body)
        return { id, status, result: body };
    if (status === "failed" && ours && o?.ok === false && body && Array.isArray(body.errors) && body.errors.length)
        return { id, status, error: body };
    return status === "succeeded" ? { id, status, result: { data: null } } : { id, status: "failed", error: jobLost() };
}
export const MAX_BODY_DEPTH = 128;
function tooDeep(value, max) {
    const stack = [[value, 0]];
    while (stack.length) {
        const [v, d] = stack.pop();
        if (!v || typeof v !== "object")
            continue;
        if (d >= max)
            return true;
        for (const child of Array.isArray(v) ? v : Object.values(v))
            if (child && typeof child === "object")
                stack.push([child, d + 1]);
    }
    return false;
}
function parseRequest(body) {
    if (!body || typeof body !== "object" || Array.isArray(body))
        throw errors.badRequest("POST /_kit/rpc takes a JSON object");
    if (tooDeep(body, MAX_BODY_DEPTH))
        throw errors.badRequest(`the request nests more than ${MAX_BODY_DEPTH} levels deep`);
    const b = body;
    if (typeof b.op !== "string" || !OPS.has(b.op))
        throw errors.badRequest(`unknown rpc op ${JSON.stringify(b.op)}`);
    if (b.internal !== undefined) {
        throw new KitApiError(403, {
            errors: [{ message: "GGT_PERMISSION_DENIED: api.internal is only available to the App's backend", extensions: { statusCode: 403, code: "GGT_PERMISSION_DENIED", fromSandbox: false } }],
            kind: "graphql",
        });
    }
    const str = (k) => {
        if (typeof b[k] !== "string")
            throw errors.badRequest(`rpc ${b.op} needs a string "${k}"`);
    };
    if (b.op === "directUploadToken")
        return b;
    if (b.op === "jobResult") {
        str("id");
        if (b.waitMs !== undefined && (typeof b.waitMs !== "number" || !Number.isFinite(b.waitMs) || b.waitMs < 0))
            throw errors.badRequest('rpc jobResult: "waitMs" must be a non-negative number of milliseconds');
        return { op: "jobResult", id: b.id, ...(b.waitMs !== undefined ? { waitMs: b.waitMs } : {}) };
    }
    if (b.op === "enqueue")
        return parseEnqueue(b);
    if (b.op !== "globalAction")
        str("model");
    if (b.op === "action" || b.op === "bulkAction" || b.op === "globalAction")
        str("action");
    if (b.op === "findOne" && (b.id === undefined || b.id === null))
        throw errors.badRequest('rpc findOne needs "id"');
    if (b.op === "bulkAction" && !Array.isArray(b.inputs))
        throw errors.badRequest('rpc bulkAction needs "inputs"');
    return b;
}
export function parseEnqueue(b) {
    if (typeof b.action !== "string" || !b.action)
        throw errors.badRequest('rpc enqueue needs a string "action"');
    if (b.params !== undefined && (b.params === null || typeof b.params !== "object" || Array.isArray(b.params)))
        throw errors.badRequest('rpc enqueue: "params" must be an object');
    const options = {};
    if (b.options !== undefined) {
        if (b.options === null || typeof b.options !== "object" || Array.isArray(b.options))
            throw errors.badRequest('rpc enqueue: "options" must be an object');
        for (const [key, value] of Object.entries(b.options)) {
            if (key !== "retries")
                throw errors.badRequest(`rpc enqueue: option ${JSON.stringify(key.slice(0, 64))} is not available from the browser (only "retries" is)`);
            if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > BROWSER_ENQUEUE_MAX_RETRIES) {
                throw errors.badRequest(`rpc enqueue: "retries" must be an integer from 0 to ${BROWSER_ENQUEUE_MAX_RETRIES}`);
            }
            options.retries = value;
        }
    }
    return { op: "enqueue", action: b.action, params: b.params ?? {}, ...(b.options !== undefined ? { options } : {}) };
}
