import { createRequire } from "node:module";
import { STATUS_CODES } from "node:http";
import { LogController } from "fastify";
import { pino, stdSerializers } from "pino";
export const REDACTED_QUERY_KEYS = new Set(["id_token", "session", "code", "hmac", "host", "state", "shop", "timestamp", "signature"]);
const KEPT_VALUE_MAX = 64;
export function redactUrl(url) {
    if (!url)
        return url ?? "";
    const at = url.indexOf("?");
    if (at < 0)
        return url;
    const parts = [];
    for (const [key, value] of new URLSearchParams(url.slice(at + 1))) {
        const k = encodeURIComponent(key);
        if (REDACTED_QUERY_KEYS.has(key.toLowerCase()))
            parts.push(`${k}=[redacted]`);
        else
            parts.push(`${k}=${encodeURIComponent(value.length > KEPT_VALUE_MAX ? `${value.slice(0, KEPT_VALUE_MAX)}…` : value)}`);
    }
    return parts.length ? `${url.slice(0, at)}?${parts.join("&")}` : url.slice(0, at);
}
const KEY_ALT = [...REDACTED_QUERY_KEYS].join("|");
const QUERY_VALUE_IN_TEXT = new RegExp(`([?&](?:${KEY_ALT})=)[^&\\s"'#\\\\]*`, "gi");
const STATE_IN_TEXT = /(state(?:FromCookie)?["']?\s*[:=]\s*["']?)[A-Za-z0-9_-]{8,}/gi;
const BARE_CREDENTIAL_IN_TEXT = /(\b(?:id_token|hmac|signature)=)[^&\s"'#\\]*/gi;
export function redactQueryValues(text) {
    return text.replace(QUERY_VALUE_IN_TEXT, "$1[redacted]").replace(BARE_CREDENTIAL_IN_TEXT, "$1[redacted]").replace(STATE_IN_TEXT, "$1[redacted]");
}
const JWT_IN_TEXT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g;
const SHOPIFY_TOKEN_IN_TEXT = /shp(?:at|ua|rt|ca|ss|pa)_[A-Za-z0-9_-]+/g;
const STRIPE_KEY_IN_TEXT = /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]+/g;
const WEBHOOK_SECRET_IN_TEXT = /\bwhsec_[A-Za-z0-9+/=_-]+/g;
const URL_PASSWORD_IN_TEXT = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s/?#@:]*:)[^\s/?#@]+(?=@)/gi;
const GOOGLE_ACCESS_TOKEN_IN_TEXT = /\bya29\.[A-Za-z0-9._-]{20,}/g;
const GITHUB_TOKEN_IN_TEXT = /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{22,})/g;
export function redactText(text) {
    return redactQueryValues(text)
        .replace(JWT_IN_TEXT, "[redacted]")
        .replace(SHOPIFY_TOKEN_IN_TEXT, "[redacted]")
        .replace(STRIPE_KEY_IN_TEXT, "[redacted]")
        .replace(WEBHOOK_SECRET_IN_TEXT, "[redacted]")
        .replace(URL_PASSWORD_IN_TEXT, "$1[redacted]")
        .replace(GOOGLE_ACCESS_TOKEN_IN_TEXT, "[redacted]")
        .replace(GITHUB_TOKEN_IN_TEXT, "[redacted]");
}
const QUOTED_VALUES = Symbol.for("glow-kit.quotedValues");
const QUOTED_MIN = 4;
function quotedForms(value) {
    const escaped = JSON.stringify(value).slice(1, -1);
    return escaped === value ? [value] : [value, escaped, JSON.stringify(escaped).slice(1, -1)];
}
const NONE = new Map();
function mergeQuoted(...lists) {
    const all = lists.filter((l) => l.size);
    if (all.length <= 1)
        return all[0] ?? NONE;
    return longestFirst(all.flatMap((l) => [...l]));
}
function longestFirst(entries) {
    entries.sort((a, b) => b[0].length - a[0].length);
    const out = new Map();
    for (const [form, length] of entries)
        out.set(form, Math.max(out.get(form) ?? 0, length));
    return out;
}
const QUOTED_OF = new WeakMap();
export function quotedValuesOf(error) {
    if (!error || (typeof error !== "object" && typeof error !== "function"))
        return NONE;
    const values = error[QUOTED_VALUES];
    if (!Array.isArray(values))
        return NONE;
    const hit = QUOTED_OF.get(values);
    if (hit && hit.length === values.length)
        return hit.quoted;
    const entries = [];
    for (const v of values)
        if (typeof v === "string" && v.length >= QUOTED_MIN)
            for (const form of quotedForms(v))
                entries.push([form, v.length]);
    const quoted = entries.length ? longestFirst(entries) : NONE;
    QUOTED_OF.set(values, { length: values.length, quoted });
    return quoted;
}
class Matcher {
    firstChild;
    sibling;
    unit;
    degree;
    wideAt;
    wide = [];
    fail;
    longest;
    label;
    constructor(quoted) {
        let size = 1;
        for (const form of quoted.keys())
            size += form.length;
        this.firstChild = new Int32Array(size).fill(-1);
        this.sibling = new Int32Array(size);
        this.unit = new Uint16Array(size);
        this.degree = new Int32Array(size);
        this.wideAt = new Int32Array(size).fill(-1);
        this.longest = new Int32Array(size);
        this.label = new Int32Array(size);
        let states = 1;
        for (const [form, length] of quoted) {
            let s = 0;
            for (let i = 0; i < form.length; i++) {
                const c = form.charCodeAt(i);
                let t = this.next(s, c);
                if (t < 0)
                    t = this.add(s, c, states++);
                s = t;
            }
            this.longest[s] = form.length;
            if (length > this.label[s])
                this.label[s] = length;
        }
        this.fail = new Int32Array(states);
        const queue = new Int32Array(states);
        let head = 0;
        let tail = 0;
        for (let t = this.firstChild[0]; t !== -1; t = this.sibling[t])
            queue[tail++] = t;
        while (head < tail) {
            const s = queue[head++];
            for (let t = this.firstChild[s]; t !== -1; t = this.sibling[t]) {
                const f = this.step(this.fail[s], this.unit[t]);
                this.fail[t] = f;
                if (!this.longest[t])
                    this.longest[t] = this.longest[f];
                if (this.label[f] > this.label[t])
                    this.label[t] = this.label[f];
                queue[tail++] = t;
            }
        }
    }
    next(s, c) {
        const w = this.wideAt[s];
        if (w >= 0)
            return this.wide[w].get(c) ?? -1;
        for (let t = this.firstChild[s]; t !== -1; t = this.sibling[t])
            if (this.unit[t] === c)
                return t;
        return -1;
    }
    add(s, c, t) {
        this.unit[t] = c;
        this.sibling[t] = this.firstChild[s];
        this.firstChild[s] = t;
        const d = ++this.degree[s];
        if (d > WIDE) {
            let w = this.wideAt[s];
            if (w < 0) {
                this.wideAt[s] = w = this.wide.length;
                const map = new Map();
                for (let u = this.firstChild[s]; u !== -1; u = this.sibling[u])
                    map.set(this.unit[u], u);
                this.wide.push(map);
            }
            else
                this.wide[w].set(c, t);
        }
        return t;
    }
    step(s, c) {
        for (;;) {
            const t = this.next(s, c);
            if (t >= 0)
                return t;
            if (s === 0)
                return 0;
            s = this.fail[s];
        }
    }
}
const WIDE = 4;
const MATCHERS = new WeakMap();
function matcherOf(quoted) {
    let matcher = MATCHERS.get(quoted);
    if (!matcher)
        MATCHERS.set(quoted, (matcher = new Matcher(quoted)));
    return matcher;
}
function withoutQuoted(text, quoted) {
    if (!quoted.size)
        return text;
    const matcher = matcherOf(quoted);
    const { longest, label } = matcher;
    const starts = [];
    const ends = [];
    const labels = [];
    let s = 0;
    for (let j = 0; j < text.length; j++) {
        s = matcher.step(s, text.charCodeAt(j));
        const n = longest[s];
        if (!n)
            continue;
        let start = j + 1 - n;
        let size = label[s];
        let k = starts.length;
        while (k > 0 && start < ends[k - 1]) {
            k--;
            if (starts[k] < start)
                start = starts[k];
            if (labels[k] > size)
                size = labels[k];
        }
        starts.length = ends.length = labels.length = k;
        starts.push(start);
        ends.push(j + 1);
        labels.push(size);
    }
    if (!starts.length)
        return text;
    let out = "";
    let from = 0;
    for (let k = 0; k < starts.length; k++) {
        out += `${text.slice(from, starts[k])}[redacted: a string of ${labels[k]} characters]`;
        from = ends[k];
    }
    return out + text.slice(from);
}
export const UNREADABLE_ERROR = "an error whose message could not be read";
export function logSafeMessage(error, { max = Infinity, name = true } = {}) {
    let text;
    try {
        const e = error;
        const message = e?.message;
        text = typeof message === "string" ? `${name && e.name && e.name !== "Error" ? `${e.name}: ` : ""}${message}` : String(error);
        text = withoutQuoted(text, quotedInChain(error));
    }
    catch {
        text = UNREADABLE_ERROR;
    }
    text = redactText(text);
    return text.length > max ? `${text.slice(0, max)}…` : text;
}
const MAX_DEPTH = 8;
const PINO_ERR_PROTO = Object.getPrototypeOf(stdSerializers.err(new Error("probe")));
function isPlain(v) {
    const proto = Object.getPrototypeOf(v);
    return proto === Object.prototype || proto === null;
}
function redactString(text, quoted) {
    return redactText(quoted.size ? withoutQuoted(text, quoted) : text);
}
export function redactTextForError(text, error) {
    return redactString(text, quotedForLine(error));
}
export const UNSERIALIZABLE = "[unserializable: a getter or toJSON threw]";
export function redactValue(value, depth = 0, quoted = NONE) {
    if (typeof value === "string")
        return redactString(value, quoted);
    if (!value || typeof value !== "object")
        return value;
    if (ArrayBuffer.isView(value))
        return value;
    if (depth >= MAX_DEPTH)
        return "[too deep]";
    if (Array.isArray(value))
        return value.map((v) => redactValue(v, depth + 1, quoted));
    if (value instanceof Error)
        return serializeErrorAt(value, depth + 1, quoted);
    const pinoErr = Object.getPrototypeOf(value) === PINO_ERR_PROTO;
    if (!pinoErr) {
        let toJSON;
        try {
            toJSON = value.toJSON;
        }
        catch {
            return UNSERIALIZABLE;
        }
        if (typeof toJSON === "function") {
            let json;
            try {
                json = toJSON.call(value);
            }
            catch {
                return UNSERIALIZABLE;
            }
            if (json !== value)
                return redactValue(json, depth + 1, quoted);
        }
        else if (!isPlain(value))
            return value;
    }
    let entries;
    try {
        entries = Object.entries(value);
    }
    catch {
        return UNSERIALIZABLE;
    }
    const out = pinoErr ? value : {};
    for (const [k, v] of entries) {
        if (k === "toJSON" && typeof v === "function") {
            if (pinoErr)
                delete out[k];
            continue;
        }
        out[k] = redactValue(v, depth + 1, quoted);
    }
    return out;
}
const CHAIN_MAX_DEPTH = 100;
const CHAIN_MAX_ERRORS = 1_000;
function quotedInChain(err) {
    const seen = new Set();
    const lists = [];
    const walk = (e, depth) => {
        if (!e || typeof e !== "object" || seen.has(e) || depth > CHAIN_MAX_DEPTH || seen.size >= CHAIN_MAX_ERRORS)
            return;
        seen.add(e);
        lists.push(quotedValuesOf(e));
        const x = e;
        walk(x.cause, depth + 1);
        const children = x.errors;
        if (Array.isArray(children))
            for (const child of children)
                walk(child, depth + 1);
    };
    walk(err, 0);
    return mergeQuoted(...lists);
}
function quotedForLine(err) {
    if (!err || typeof err !== "object")
        return NONE;
    try {
        return quotedInChain(err);
    }
    catch {
        try {
            return quotedValuesOf(err);
        }
        catch {
            return NONE;
        }
    }
}
function serializeErrorAt(err, depth, quoted = NONE) {
    if (!(err instanceof Error))
        return redactValue(err, depth, mergeQuoted(quoted, quotedForLine(err)));
    let serialized;
    let all;
    try {
        all = mergeQuoted(quoted, quotedInChain(err));
        serialized = stdSerializers.err(err);
    }
    catch {
        return { type: "Error", message: UNREADABLE_ERROR };
    }
    return redactValue(serialized, depth, all);
}
export function serializeRequest(req) {
    return {
        method: req.method,
        url: redactUrl(req.url),
        version: req.headers?.["accept-version"],
        host: req.host,
        remoteAddress: req.ip,
        remotePort: req.socket?.remotePort,
    };
}
export function serializeError(err) {
    return serializeErrorAt(err, 0);
}
const formatMessage = createRequire(createRequire(import.meta.url).resolve("pino"))("quick-format-unescaped");
const S = pino.symbols;
const REDACTED_LOGGER = Symbol.for("glow-kit.redactedLogger");
function hasOwnSerializer(serializers, key) {
    return Object.hasOwn(serializers, key) && typeof serializers[key] === "function";
}
function redactEntries(obj, serializers, quoted) {
    const out = {};
    for (const k of Object.keys(obj)) {
        let v;
        try {
            v = obj[k];
        }
        catch {
            out[k] = UNSERIALIZABLE;
            continue;
        }
        out[k] = hasOwnSerializer(serializers, k) ? v : redactValue(v, 1, quoted);
    }
    return out;
}
function redactMergingObject(log, obj, quoted) {
    if (!isPlain(obj))
        return obj;
    return redactEntries(obj, (log[S.serializersSym] ?? {}), quoted);
}
function lineError(log, first) {
    if (first instanceof Error)
        return first;
    try {
        return first[log[S.errorKeySym] ?? "err"];
    }
    catch {
        return undefined;
    }
}
function copiedErrorMessage(log, obj, err) {
    if (!err || typeof err !== "object")
        return undefined;
    let message;
    try {
        if (!(obj instanceof Error) && obj[log[S.messageKeySym] ?? "msg"] !== undefined)
            return undefined;
        message = err.message;
    }
    catch {
        return UNREADABLE_ERROR;
    }
    return typeof message === "string" ? logSafeMessage(err, { name: false }) : undefined;
}
function redactLogArgs(log, args) {
    const [first, ...rest] = args;
    if (first !== null && typeof first === "object") {
        const err = lineError(log, first);
        const quoted = quotedForLine(err);
        const obj = redactMergingObject(log, first, quoted);
        if (rest.length === 0) {
            const copied = copiedErrorMessage(log, first, err);
            return copied === undefined ? [obj] : [obj, copied];
        }
        const [msg, ...params] = rest;
        if (typeof msg !== "string")
            return [obj, ...rest.map((a) => redactValue(a, 0, quoted))];
        return [obj, redactString(String(formatMessage(msg, params, log[S.formatOptsSym])), quoted)];
    }
    if ((first === null || first === undefined) && typeof rest[0] === "string") {
        const [msg, ...params] = rest;
        return [first, redactText(String(formatMessage(msg, params, log[S.formatOptsSym])))];
    }
    if (typeof first === "string")
        return [redactText(String(formatMessage(first, rest, log[S.formatOptsSym])))];
    return args.map((a) => redactValue(a));
}
function redactBindings(bindings, serializers) {
    if (!bindings || typeof bindings !== "object" || !isPlain(bindings))
        return bindings;
    return redactEntries(bindings, serializers, NONE);
}
export function redactLogger(root) {
    const log = root;
    if (log[REDACTED_LOGGER])
        return root;
    Object.defineProperty(log, REDACTED_LOGGER, { value: true });
    const hooks = log[S.hooksSym] ?? {};
    const inner = hooks.logMethod;
    log[S.hooksSym] = {
        ...hooks,
        logMethod(args, method, level) {
            const out = redactLogArgs(this, args);
            return inner ? inner.call(this, out, method, level) : method.apply(this, out);
        },
    };
    log[S.serializersSym] = Object.assign(Object.create(null), log[S.serializersSym], { err: serializeError });
    log.level = log.level;
    const child = log.child;
    log.child = function (bindings, options) {
        const serializers = { ...this[S.serializersSym], ...options?.serializers };
        let opts = options;
        if (options && typeof options.msgPrefix === "string")
            opts = { ...opts, msgPrefix: redactText(options.msgPrefix) };
        if (options?.serializers && typeof options.serializers === "object")
            opts = { ...opts, serializers: Object.assign(Object.create(null), options.serializers) };
        return child.call(this, redactBindings(bindings, serializers), opts);
    };
    const setBindings = log.setBindings;
    log.setBindings = function (bindings) {
        return setBindings.call(this, redactBindings(bindings, this[S.serializersSym] ?? {}));
    };
    return root;
}
function ownStatus(error) {
    if (!error || typeof error !== "object")
        return undefined;
    const e = error;
    return [e.statusCode, e.status].find((c) => typeof c === "number" && Number.isInteger(c) && c >= 400 && c <= 599);
}
export function isServerFault(error) {
    try {
        const own = ownStatus(error);
        return !(own !== undefined && (own < 500 || error.expose === true));
    }
    catch {
        return true;
    }
}
export function genericServerErrorHandler(error, request, reply) {
    try {
        const own = ownStatus(error);
        if (own !== undefined && (own < 500 || error.expose === true)) {
            void error.message;
        }
        else {
            const status = own ?? (reply.statusCode >= 500 && reply.statusCode <= 599 ? reply.statusCode : 500);
            reply.code(status);
            reply.log.error({ req: request, res: reply, err: error }, logSafeMessage(error));
            const headers = error?.headers;
            if (headers && typeof headers === "object")
                reply.headers(headers);
            return reply.send(genericBody(status, request));
        }
    }
    catch (failure) {
        try {
            reply.log.error({ req: request, err: failure }, "the error handler could not handle this error: answered a generic 500");
        }
        catch {
        }
        return reply.code(500).send(genericBody(500, request));
    }
    throw error;
}
function genericBody(status, request) {
    const phrase = STATUS_CODES[status] ?? "Server Error";
    return { statusCode: status, error: phrase, message: phrase, requestId: request.id };
}
export class RedactingLogController extends LogController {
    routeNotFound(request, _reply, _metadata) {
        if (this.isLogDisabled(request))
            return;
        request.log.info(`Route ${request.raw.method}:${redactUrl(request.raw.url)} not found`);
    }
}
