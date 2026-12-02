import { clientErrorOf, GadgetNotFoundError } from "./errors.js";
import { GadgetRecord, GadgetRecordList } from "./records.js";
import { encodeSelect, hydrate } from "./wire.js";
export const ACTION_REF = Symbol.for("glow-kit/actionRef");
export const LIVE_INTERVAL_MS = Symbol.for("glow-kit/liveIntervalMs");
export function pluralOf(model) {
    if (/[^aeiou]y$/.test(model))
        return `${model.slice(0, -1)}ies`;
    if (/(s|x|z|ch|sh)$/.test(model))
        return `${model}es`;
    return `${model}s`;
}
export function createClient(transport, options = {}) {
    const call = async (request) => {
        const res = await transport.send(options.internal && request.op !== "globalAction" && request.op !== "directUploadToken" && request.op !== "enqueue" && request.op !== "jobResult" ? { ...request, internal: true } : request);
        if (!res.ok)
            throw clientErrorOf(res.body);
        return res.body;
    };
    const toRecord = (data, hydrations) => {
        if (data === null || data === undefined)
            return null;
        return new GadgetRecord(hydrate(data, hydrations));
    };
    const modelCache = new Map();
    const model = (name) => {
        let m = modelCache.get(name);
        if (!m)
            modelCache.set(name, (m = modelManager(name, call, toRecord, options)));
        return m;
    };
    const globalCache = new Map();
    return new Proxy(Object.create(null), {
        get(_t, prop) {
            if (options.extra && prop in options.extra)
                return options.extra[prop];
            if (typeof prop === "symbol" || prop === "then" || prop === "toJSON")
                return undefined;
            let fn = globalCache.get(prop);
            if (!fn) {
                const g = async (params) => (await call({ op: "globalAction", action: prop, params: params ?? {} })).data;
                fn = new Proxy(g, {
                    get(_target, key) {
                        if (key === ACTION_REF)
                            return { kind: "global", action: prop };
                        return model(prop)[key];
                    },
                });
                globalCache.set(prop, fn);
            }
            return fn;
        },
    });
}
function encodeArgs(args) {
    if (!args)
        return args;
    const { live: _live, ...rest } = args;
    return rest.select ? { ...rest, select: encodeSelect(rest.select) } : rest;
}
function modelManager(name, call, toRecord, options) {
    const findMany = async (args) => {
        const { data, hydrations } = await call({ op: "findMany", model: name, args: encodeArgs(args) });
        const page = data;
        const records = page.records.map((r) => toRecord(r, hydrations));
        return GadgetRecordList.build(records, page.pageInfo, (cursor) => findMany({ ...args, after: cursor.after, before: cursor.before, ...(cursor.before ? { first: undefined, last: args?.first ?? args?.last } : {}) }));
    };
    const findOne = async (id, args) => {
        const { data, hydrations } = await call({ op: "findOne", model: name, id: String(id), args: encodeArgs(args) });
        return toRecord(data, hydrations);
    };
    const findFirst = async (args) => {
        const { data, hydrations } = await call({ op: "findFirst", model: name, args: encodeArgs(args) });
        return toRecord(data, hydrations);
    };
    const live = (args, read) => (args?.live ? poll(read, options.liveIntervalMs ?? 2000) : read());
    const base = {
        findMany: (args) => live(args, () => findMany(args)),
        findOne: (id, args) => live(args, async () => {
            const r = await findOne(id, args);
            if (!r)
                throw new GadgetNotFoundError(name);
            return r;
        }),
        maybeFindOne: (id, args) => live(args, () => findOne(id, args)),
        findFirst: (args) => live(args, async () => {
            const r = await findFirst(args);
            if (!r)
                throw new GadgetNotFoundError(pluralOf(name));
            return r;
        }),
        maybeFindFirst: (args) => live(args, () => findFirst(args)),
        findById: (id, args) => findOne(id, args).then((r) => {
            if (!r)
                throw new GadgetNotFoundError(name);
            return r;
        }),
    };
    if (options.internal) {
        base.deleteMany = async (args) => {
            await call({ op: "deleteMany", model: name, args: encodeArgs(args) });
        };
    }
    const actionCache = new Map();
    const manager = new Proxy(base, {
        get(target, key) {
            if (key === LIVE_INTERVAL_MS)
                return options.liveIntervalMs ?? 2000;
            if (typeof key === "symbol")
                return undefined;
            if (key in target)
                return target[key];
            if (key === "then" || key === "toJSON")
                return undefined;
            let fn = actionCache.get(key);
            if (fn)
                return fn;
            const bulk = /^bulk([A-Z].*)$/.exec(key);
            if (bulk) {
                const action = bulk[1].charAt(0).toLowerCase() + bulk[1].slice(1);
                fn = async (inputs) => {
                    const list = (inputs ?? []).map((input) => {
                        if (typeof input === "string" || typeof input === "number" || typeof input === "bigint")
                            return { id: String(input) };
                        const { id, ...params } = (input ?? {});
                        return id === undefined ? { params } : { id: String(id), params };
                    });
                    const { data, hydrations } = await call({ op: "bulkAction", model: name, action, inputs: list });
                    return data.map((r) => (r && typeof r === "object" && !Array.isArray(r) && "__typename" in r ? toRecord(r, hydrations) : r));
                };
            }
            else {
                fn = async (...args) => {
                    let id;
                    if (typeof args[0] === "string" || typeof args[0] === "number" || typeof args[0] === "bigint")
                        id = String(args.shift());
                    const params = (args[0] ?? {});
                    const opts = (args[1] ?? {});
                    const { data, hydrations } = await call({
                        op: "action",
                        model: name,
                        action: key,
                        ...(id !== undefined ? { id } : {}),
                        params,
                        ...(opts.select ? { select: encodeSelect(opts.select) } : {}),
                    });
                    return data && typeof data === "object" && !Array.isArray(data) && "__typename" in data ? toRecord(data, hydrations) : data;
                };
            }
            const ref = { kind: "model", model: name, action: bulk ? key : key };
            Object.defineProperty(ref, "manager", { value: manager });
            Object.defineProperty(fn, ACTION_REF, { value: ref });
            actionCache.set(key, fn);
            return fn;
        },
    });
    return manager;
}
function poll(read, intervalMs) {
    let last;
    let stopped = false;
    const iterator = {
        [Symbol.asyncIterator]() {
            return iterator;
        },
        async next() {
            while (!stopped) {
                if (last !== undefined)
                    await new Promise((r) => setTimeout(r, intervalMs));
                if (stopped)
                    break;
                const value = await read();
                const key = JSON.stringify(value);
                if (key !== last) {
                    last = key;
                    return { value, done: false };
                }
            }
            return { value: undefined, done: true };
        },
        async return() {
            stopped = true;
            return { value: undefined, done: true };
        },
    };
    return iterator;
}
