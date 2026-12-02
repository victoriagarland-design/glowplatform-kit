import { performance } from "node:perf_hooks";
export const TIMING_PHASES = ["auth", "lifecycle", "shop", "db", "handler"];
const timings = new WeakMap();
export function startTiming(request) {
    const t = timings.get(request);
    if (t)
        t.start = performance.now();
    else
        timings.set(request, { start: performance.now(), phases: new Map() });
}
function of(request) {
    let t = timings.get(request);
    if (!t) {
        t = { start: performance.now(), phases: new Map() };
        timings.set(request, t);
    }
    return t;
}
export async function timed(request, phase, fn) {
    const t0 = performance.now();
    try {
        return await fn();
    }
    finally {
        const t = of(request);
        t.phases.set(phase, (t.phases.get(phase) ?? 0) + (performance.now() - t0));
    }
}
const ms = (x) => (Math.round(x * 100) / 100).toString();
export function serverTiming(request) {
    const t = of(request);
    const parts = TIMING_PHASES.filter((p) => t.phases.has(p)).map((p) => `${p};dur=${ms(t.phases.get(p))}`);
    parts.push(`total;dur=${ms(performance.now() - t.start)}`);
    return parts.join(", ");
}
