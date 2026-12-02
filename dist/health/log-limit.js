export const LOG_REPEAT_INTERVAL_MS = 60_000;
export const DB_UNREACHABLE = "database unreachable";
export function logLimiter(intervalMs = LOG_REPEAT_INTERVAL_MS, now = Date.now, maxKeys = LOG_LIMITER_MAX_KEYS) {
    const last = new Map();
    return (key) => {
        const t = now();
        const at = last.get(key);
        if (at !== undefined && t - at < intervalMs)
            return false;
        if (last.size >= 100)
            for (const [k, v] of last)
                if (t - v >= intervalMs)
                    last.delete(k);
        last.delete(key);
        while (last.size >= maxKeys)
            last.delete(last.keys().next().value);
        last.set(key, t);
        return true;
    };
}
export const LOG_LIMITER_MAX_KEYS = 1_000;
export const UNPRINTABLE_ERROR = "unprintable error";
export function describeError(error) {
    let message = UNPRINTABLE_ERROR;
    let code;
    try {
        const m = error?.message;
        message = String(m ?? error);
    }
    catch {
        message = UNPRINTABLE_ERROR;
    }
    try {
        const c = error?.code;
        if (c !== undefined && c !== null)
            code = String(c);
    }
    catch {
    }
    return code === undefined ? { message } : { message, code };
}
export function isConnectionError(error) {
    const code = String(error?.code ?? "");
    if (/^(08|28|57P)/.test(code))
        return true;
    if (code === "22023")
        return true;
    if (/^[0-9A-Z]{5}$/.test(code))
        return false;
    return true;
}
