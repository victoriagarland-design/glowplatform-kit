import net from "node:net";
import { intFromEnv } from "../config/env.js";
export const DEFAULT_EGRESS_CHECK = "shopify.com:443";
export const DEFAULT_EGRESS_WAIT_MS = 60_000;
export const MAX_EGRESS_WAIT_MS = 90_000;
const ANSWERED = new Set(["ECONNREFUSED"]);
export const tcpConnect = (target, timeoutMs) => new Promise((resolve, reject) => {
    const socket = net.connect({ host: target.host, port: target.port, timeout: timeoutMs });
    const done = (error) => {
        socket.destroy();
        if (error)
            reject(error);
        else
            resolve();
    };
    socket.once("connect", () => done());
    socket.once("timeout", () => done(Object.assign(new Error("connect timed out"), { code: "ETIMEDOUT" })));
    socket.once("error", (error) => (error.code && ANSWERED.has(error.code) ? done() : done(error)));
});
export function egressTargetsFromEnv(env) {
    const raw = (env.KIT_EGRESS_CHECK ?? DEFAULT_EGRESS_CHECK).trim();
    if (raw === "" || raw.toLowerCase() === "off")
        return [];
    return raw.split(",").map((item) => {
        const spec = item.trim();
        const m = /^([A-Za-z0-9.-]+)(?::(\d{1,5}))?$/.exec(spec);
        const port = m?.[2] === undefined ? 443 : Number(m[2]);
        if (!m || port < 1 || port > 65535)
            throw new Error(`KIT_EGRESS_CHECK: ${JSON.stringify(spec)} is not host[:port] (or set it to off)`);
        return { host: m[1], port };
    });
}
export async function waitForEgress(opts) {
    const connect = opts.connect ?? tcpConnect;
    const now = opts.now ?? Date.now;
    const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const attemptTimeoutMs = opts.attemptTimeoutMs ?? 750;
    const pauseMs = opts.pauseMs ?? 250;
    const t0 = now();
    let attempts = 0;
    let lastError;
    if (opts.targets.length === 0)
        return { ok: true, ms: 0, attempts: 0 };
    for (;;) {
        const target = opts.targets[attempts % opts.targets.length];
        const left = opts.deadlineMs - (now() - t0);
        if (left <= 0)
            return { ok: false, ms: now() - t0, attempts, lastError };
        attempts++;
        try {
            await connect(target, Math.min(attemptTimeoutMs, left));
            return { ok: true, ms: now() - t0, attempts, answered: `${target.host}:${target.port}` };
        }
        catch (error) {
            lastError = String(error?.code ?? error?.name ?? "error");
        }
        if (opts.deadlineMs - (now() - t0) <= 0)
            return { ok: false, ms: now() - t0, attempts, lastError };
        await sleep(pauseMs);
    }
}
export async function egressWaitForStart(adapterName, env, connect) {
    if (adapterName !== "gcp")
        return undefined;
    const targets = egressTargetsFromEnv(env);
    if (targets.length === 0)
        return undefined;
    const deadlineMs = intFromEnv(env, "KIT_EGRESS_WAIT_MS", DEFAULT_EGRESS_WAIT_MS, { min: 1000, max: MAX_EGRESS_WAIT_MS });
    return waitForEgress({ targets, deadlineMs, connect });
}
export function logEgressWait(logger, r) {
    if (!r)
        return;
    const fields = { egressWaitMs: r.ms, egressAttempts: r.attempts, ...(r.answered ? { egressAnswered: r.answered } : {}), ...(r.lastError ? { egressLastError: r.lastError } : {}) };
    if (r.ok)
        logger.info(fields, `glow-kit: outbound connections ready after ${r.ms} ms (${r.attempts} attempt${r.attempts === 1 ? "" : "s"})`);
    else
        logger.warn(fields, `glow-kit: outbound connections still failing after ${r.ms} ms (${r.attempts} attempts, last ${r.lastError ?? "?"}); starting anyway`);
}
