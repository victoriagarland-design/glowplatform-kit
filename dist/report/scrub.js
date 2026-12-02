import { redactTextForError } from "../app/request-log.js";
export const MAX_STRING = 8_192;
const MAX_DEPTH = 6;
const MAX_ITEMS = 100;
const MAX_TAGS = 50;
const SECRET_MIN = 8;
const SECRET_ENV = /SECRET|TOKEN|PASSWORD|PASSWD|_KEY$|_KEYS$|^KEY$|API_KEY|DSN|DATABASE_URL|PRIVATE|CREDENTIAL/i;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
const SENDGRID_KEY = /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
const KEYED_VALUE = /((?:api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|token|secret|client[_-]?secret|password|passwd|pwd|authorization|x-api-key|private[_-]?key)["']?\s*[:=]\s*["']?)(?!\[redacted)[^\s"'&,;}]{4,}/gi;
const SENSITIVE_KEY = /token|secret|passw|pwd|authoriz|cookie|session|api[_-]?key|apikey|private[_-]?key|credential|signature|hmac|^key$|e-?mail|phone|address/i;
export const REDACTED = "[redacted]";
export function secretValuesOf(env) {
    const out = new Set();
    for (const [name, value] of Object.entries(env)) {
        if (!value || !SECRET_ENV.test(name))
            continue;
        for (const part of [value, ...value.split(",")]) {
            const v = part.trim();
            if (v.length >= SECRET_MIN)
                out.add(v);
            const colon = v.indexOf(":");
            if (colon > 0 && v.length - colon - 1 >= SECRET_MIN && !v.includes("://"))
                out.add(v.slice(colon + 1));
        }
    }
    return [...out].sort((a, b) => b.length - a.length);
}
export function scrubText(text, original, secrets) {
    let out = String(text);
    for (const secret of secrets)
        if (out.includes(secret))
            out = out.split(secret).join(REDACTED);
    out = redactTextForError(out, original)
        .replace(SENDGRID_KEY, REDACTED)
        .replace(BEARER, `$1 ${REDACTED}`)
        .replace(KEYED_VALUE, `$1${REDACTED}`)
        .replace(EMAIL, "[redacted email]");
    return out.length > MAX_STRING ? `${out.slice(0, MAX_STRING)}…` : out;
}
export function scrubValue(value, original, secrets, depth = 0) {
    try {
        if (typeof value === "string")
            return scrubText(value, original, secrets);
        if (value === null || value === undefined || typeof value === "number" || typeof value === "boolean")
            return value;
        if (typeof value === "bigint")
            return String(value);
        if (typeof value !== "object")
            return `[${typeof value}]`;
        if (depth >= MAX_DEPTH)
            return "[too deep]";
        if (value instanceof Error)
            return { name: scrubText(value.name, original, secrets), message: scrubText(value.message, original, secrets) };
        if (Array.isArray(value))
            return value.slice(0, MAX_ITEMS).map((v) => scrubValue(v, original, secrets, depth + 1));
        if (ArrayBuffer.isView(value))
            return `[${value.constructor.name}]`;
        const toJSON = value.toJSON;
        if (typeof toJSON === "function")
            return scrubValue(toJSON.call(value), original, secrets, depth + 1);
        const out = {};
        for (const key of Object.keys(value).slice(0, MAX_ITEMS)) {
            const k = scrubText(key, original, secrets);
            out[k] = SENSITIVE_KEY.test(key) ? REDACTED : scrubValue(value[key], original, secrets, depth + 1);
        }
        return out;
    }
    catch {
        return "[unserializable]";
    }
}
const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v) => typeof v === "string";
const FRAME_FIELDS = ["filename", "abs_path", "module", "function", "lineno", "colno", "in_app"];
const MECHANISM_FIELDS = ["type", "handled", "synthetic", "exception_id", "parent_id", "source", "is_exception_group"];
const PLAIN_FIELDS = ["event_id", "timestamp", "level", "platform", "release", "environment", "type"];
function pick(from, fields, text) {
    if (!isObj(from))
        return undefined;
    const out = {};
    for (const f of fields) {
        const v = from[f];
        if (v === undefined)
            continue;
        out[f] = str(v) ? text(v) : typeof v === "number" || typeof v === "boolean" ? v : undefined;
    }
    return out;
}
export function scrubEvent(event, original, secrets) {
    const text = (s) => scrubText(s, original, secrets);
    const out = {};
    for (const f of PLAIN_FIELDS)
        if (event[f] !== undefined && (str(event[f]) || typeof event[f] === "number"))
            out[f] = str(event[f]) ? text(event[f]) : event[f];
    const sdk = pick(event.sdk, ["name", "version"], (s) => s);
    if (sdk)
        out.sdk = sdk;
    if (str(event.message))
        out.message = text(event.message);
    else if (isObj(event.message) && str(event.message.formatted))
        out.message = text(event.message.formatted);
    if (isObj(event.logentry)) {
        const m = str(event.logentry.formatted) ? event.logentry.formatted : str(event.logentry.message) ? event.logentry.message : undefined;
        if (m !== undefined)
            out.logentry = { message: text(m) };
    }
    if (Array.isArray(event.fingerprint))
        out.fingerprint = event.fingerprint.filter(str).slice(0, 10).map(text);
    const exception = event.exception;
    if (isObj(exception) && Array.isArray(exception.values)) {
        out.exception = {
            values: exception.values.filter(isObj).map((value) => {
                const v = {};
                if (str(value.type))
                    v.type = text(value.type);
                if (str(value.value))
                    v.value = text(value.value);
                if (str(value.module))
                    v.module = text(value.module);
                const mechanism = pick(value.mechanism, MECHANISM_FIELDS, text);
                if (mechanism)
                    v.mechanism = mechanism;
                const frames = isObj(value.stacktrace) && Array.isArray(value.stacktrace.frames) ? value.stacktrace.frames : undefined;
                if (frames)
                    v.stacktrace = { frames: frames.map((f) => pick(f, FRAME_FIELDS, text) ?? {}) };
                return v;
            }),
        };
    }
    if (isObj(event.tags)) {
        const tags = {};
        for (const [k, v] of Object.entries(event.tags).slice(0, MAX_TAGS)) {
            if (v === undefined || v === null)
                continue;
            tags[text(k).slice(0, 32)] = SENSITIVE_KEY.test(k) ? REDACTED : text(String(v)).slice(0, 200);
        }
        out.tags = tags;
    }
    if (isObj(event.extra) && Object.keys(event.extra).length)
        out.extra = scrubValue(event.extra, original, secrets);
    return out;
}
