import pino from "pino";
const SEVERITY = {
    trace: "DEBUG",
    debug: "DEBUG",
    info: "INFO",
    warn: "WARNING",
    error: "ERROR",
    fatal: "CRITICAL",
};
export function cloudLogger({ appId, release, env }, destination) {
    return pino({
        level: env.LOG_LEVEL ?? "info",
        messageKey: "message",
        base: { app: appId, release },
        timestamp: pino.stdTimeFunctions.isoTime,
        formatters: {
            level: (label) => ({ severity: SEVERITY[label] ?? "DEFAULT" }),
        },
    }, destination);
}
function first(value) {
    return Array.isArray(value) ? value[0] : value;
}
export function traceBindings(headers, project) {
    if (!project)
        return {};
    let traceId;
    let spanId;
    let sampled;
    const tp = /^[\da-f]{2}-([\da-f]{32})-([\da-f]{16})-([\da-f]{2})$/i.exec(first(headers.traceparent)?.trim() ?? "");
    if (tp) {
        traceId = tp[1].toLowerCase();
        spanId = tp[2].toLowerCase();
        sampled = (parseInt(tp[3], 16) & 1) === 1;
    }
    else {
        const xc = /^([\da-f]{32})(?:\/(\d+))?(?:;o=([01]))?/i.exec(first(headers["x-cloud-trace-context"])?.trim() ?? "");
        if (!xc)
            return {};
        traceId = xc[1].toLowerCase();
        if (xc[2]) {
            try {
                spanId = BigInt(xc[2]).toString(16).padStart(16, "0").slice(-16);
            }
            catch {
                spanId = undefined;
            }
        }
        if (xc[3])
            sampled = xc[3] === "1";
    }
    return {
        "logging.googleapis.com/trace": `projects/${project}/traces/${traceId}`,
        ...(spanId ? { "logging.googleapis.com/spanId": spanId } : {}),
        ...(sampled !== undefined ? { "logging.googleapis.com/trace_sampled": sampled } : {}),
    };
}
