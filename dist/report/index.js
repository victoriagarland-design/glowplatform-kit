import { capture, flushReports as flush, reportingOn } from "./reporter.js";
export function reportError(error, options = {}) {
    if (!reportingOn())
        return;
    capture(error, {
        ...(options.name !== undefined ? { name: options.name } : {}),
        ...(options.shop !== undefined ? { shop: options.shop } : {}),
        ...(options.extra !== undefined ? { extra: options.extra } : {}),
    });
}
export function isReportingOn() {
    return reportingOn();
}
export function flushReports(timeoutMs) {
    return flush(timeoutMs);
}
