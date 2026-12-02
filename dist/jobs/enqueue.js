import { createHash } from "node:crypto";
export const DEFAULT_RETRY_COUNT = 10;
export const DEFAULT_QUEUE = "default";
export const APP_QUEUE_PREFIX = "app.";
export const KIT_QUEUE_PREFIX = "kit.";
const PRIORITIES = { LOW: -10, DEFAULT: 0, HIGH: 10 };
const QUEUE_NAME = /^[\w.\-/]+$/;
export const SHOP_JOB_RETENTION_SECONDS = 7 * 24 * 60 * 60;
export class DuplicateJobIdError extends Error {
    jobId;
    code = "GGT_DUPLICATE_BACKGROUND_ACTION_ID";
    constructor(jobId) {
        super(`a background action with id ${JSON.stringify(jobId)} already exists`);
        this.jobId = jobId;
        this.name = "DuplicateJobIdError";
    }
}
export function actionKey(ref) {
    return ref.kind === "model" ? `${ref.model}.${ref.action}` : ref.action;
}
export function toTarget(target) {
    if (typeof target === "string") {
        if (!target.trim())
            throw new TypeError("enqueue: the action name is empty");
        return { kind: "global", action: target };
    }
    if (!target || (target.kind !== "global" && target.kind !== "model") || typeof target.action !== "string") {
        throw new TypeError("enqueue: expected an action name or { kind, action }");
    }
    return target;
}
export function resolveQueue(queue, prefix = APP_QUEUE_PREFIX) {
    let gadgetName = DEFAULT_QUEUE;
    let maxConcurrency = null;
    if (typeof queue === "string") {
        gadgetName = queue;
        maxConcurrency = 1;
    }
    else if (queue) {
        gadgetName = queue.name;
        maxConcurrency = 1;
        if (queue.maxConcurrency !== undefined) {
            if (!Number.isInteger(queue.maxConcurrency) || queue.maxConcurrency < 1) {
                throw new TypeError(`enqueue: queue.maxConcurrency must be a positive integer, got ${queue.maxConcurrency}`);
            }
            maxConcurrency = queue.maxConcurrency;
        }
    }
    const name = `${prefix}${gadgetName}`;
    if (!gadgetName || !QUEUE_NAME.test(name))
        throw new TypeError(`enqueue: invalid queue name ${JSON.stringify(gadgetName)}`);
    return { gadgetName, name, maxConcurrency };
}
export function retryOptions(retries) {
    const policy = typeof retries === "number" ? { retryCount: retries } : (retries ?? {});
    const count = policy.retryCount ?? DEFAULT_RETRY_COUNT;
    if (!Number.isInteger(count) || count < 0)
        throw new TypeError(`enqueue: retries must be a non-negative integer, got ${count}`);
    const initialMs = policy.initialInterval ?? 1000;
    return {
        retryLimit: count,
        retryDelay: Math.max(1, Math.round(initialMs / 1000)),
        retryBackoff: true,
        ...(policy.maxInterval !== undefined ? { retryDelayMax: Math.max(1, Math.ceil(policy.maxInterval / 1000)) } : {}),
    };
}
export function priorityOf(priority) {
    if (priority === undefined)
        return 0;
    const p = PRIORITIES[String(priority).toUpperCase()];
    if (p === undefined)
        throw new TypeError(`enqueue: priority must be LOW, DEFAULT or HIGH, got ${JSON.stringify(priority)}`);
    return p;
}
export function startAfterOf(startAt) {
    if (startAt === undefined)
        return undefined;
    const d = startAt instanceof Date ? startAt : new Date(startAt);
    if (Number.isNaN(d.getTime()))
        throw new TypeError(`enqueue: startAt is not a date: ${JSON.stringify(startAt)}`);
    return d;
}
const JOB_ID_NAMESPACE = "6d1f9c5e-2b7a-4c1e-9f3d-8a5b0e4c7d21";
export function uuidv5(name, namespace = JOB_ID_NAMESPACE) {
    const ns = Buffer.from(namespace.replace(/-/g, ""), "hex");
    const hash = createHash("sha1").update(ns).update(name, "utf8").digest();
    const b = hash.subarray(0, 16);
    b[6] = (b[6] & 0x0f) | 0x50;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = b.toString("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
export const EXPIRE_MARGIN_SECONDS = 60;
export const MAX_EXPIRE_SECONDS = 24 * 60 * 60;
export const MAX_HANDLER_TIMEOUT_MS = (MAX_EXPIRE_SECONDS - EXPIRE_MARGIN_SECONDS) * 1000;
export function expireInSecondsFor(timeoutMs) {
    return Math.ceil(timeoutMs / 1000) + EXPIRE_MARGIN_SECONDS;
}
export function planSend(target, params, options = {}, prefix = APP_QUEUE_PREFIX, timeoutMs, shape = {}) {
    const t = toTarget(target);
    if (params !== undefined && (params === null || typeof params !== "object" || Array.isArray(params))) {
        throw new TypeError("enqueue: params must be an object");
    }
    const resolved = resolveQueue(options.queue, prefix);
    const queue = shape.unlimited ? { ...resolved, maxConcurrency: null } : resolved;
    if (shape.fifoKey !== undefined && (typeof shape.fifoKey !== "string" || !shape.fifoKey))
        throw new TypeError("enqueue: a FIFO key must be a non-empty string");
    if (shape.groupKey !== undefined) {
        if (typeof shape.groupKey !== "string" || !shape.groupKey)
            throw new TypeError("enqueue: a group key must be a non-empty string");
        if (queue.maxConcurrency !== null)
            throw new TypeError("enqueue: a group key is for a queue with no concurrency limit");
    }
    const startAfter = startAfterOf(options.startAt);
    if (options.id !== undefined && (typeof options.id !== "string" || !options.id))
        throw new TypeError("enqueue: id must be a non-empty string");
    if (shape.shop !== undefined) {
        if (typeof shape.shop?.shopId !== "string" || !shape.shop.shopId)
            throw new TypeError("enqueue: a Shop's job needs the Shop's id");
        if (t.kind !== "global")
            throw new TypeError("enqueue: a Shop's job runs a global action");
    }
    const data = {
        v: 1,
        target: t,
        params: params ?? {},
        ...(options.id !== undefined ? { id: options.id } : {}),
        ...(shape.shop !== undefined ? { shop: { shopId: shape.shop.shopId } } : {}),
    };
    return {
        queue,
        policy: shape.fifoKey !== undefined ? "key_strict_fifo" : "standard",
        data,
        options: {
            ...(shape.fifoKey !== undefined ? { singletonKey: shape.fifoKey } : {}),
            ...retryOptions(options.retries),
            priority: priorityOf(options.priority),
            ...(startAfter ? { startAfter } : {}),
            ...(options.id !== undefined ? { id: uuidv5(options.id) } : {}),
            ...(queue.maxConcurrency !== null ? { group: { id: queue.name } } : shape.groupKey !== undefined ? { group: { id: shape.groupKey } } : {}),
            ...(timeoutMs !== undefined ? { expireInSeconds: expireInSecondsFor(timeoutMs) } : {}),
            ...(shape.shop !== undefined ? { deleteAfterSeconds: SHOP_JOB_RETENTION_SECONDS } : {}),
        },
    };
}
