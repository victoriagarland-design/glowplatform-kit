import { timingSafeEqual } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import pino from "pino";
import { LocalFileStore } from "./file-store.js";
export { LocalFileStore, LOCAL_RANGE_HEADER, LOCAL_SIGNED_PATH } from "./file-store.js";
function hasPinoPretty() {
    try {
        createRequire(import.meta.url).resolve("pino-pretty");
        return true;
    }
    catch {
        return false;
    }
}
function bearer(value) {
    const v = Array.isArray(value) ? value[0] : value;
    const m = /^Bearer\s+(.+)$/i.exec(v ?? "");
    return m ? m[1].trim() : null;
}
export const localAdapter = {
    name: "local",
    requiredEnv: [],
    createLogger({ appId, release, env }) {
        const level = env.LOG_LEVEL ?? "info";
        const base = { app: appId, release };
        if (env.LOG_FORMAT === "pretty" && hasPinoPretty()) {
            return pino({ level, base, transport: { target: "pino-pretty", options: { colorize: true } } });
        }
        return pino({ level, base, timestamp: pino.stdTimeFunctions.isoTime });
    },
    requestLogBindings: () => ({}),
    async databaseConfig() {
        return {};
    },
    serviceEnv: () => ["KIT_SERVICE_SECRET"],
    async verifyServiceRequest(caller, headers, { env }) {
        const secret = env.KIT_SERVICE_SECRET?.trim();
        if (!secret)
            return { ok: false, reason: "KIT_SERVICE_SECRET is not set (or is blank), so no internal caller is accepted" };
        const presented = bearer(headers.authorization);
        if (!presented)
            return { ok: false, reason: "missing bearer token" };
        const a = Buffer.from(presented);
        const b = Buffer.from(secret);
        if (a.length !== b.length || !timingSafeEqual(a, b))
            return { ok: false, reason: "bad shared secret" };
        return { ok: true, principal: `local:${caller}` };
    },
    createFileStore({ appId, env }) {
        return new LocalFileStore(path.resolve(env.KIT_FILES_DIR ?? path.join(".glow-files", appId)), {
            baseUrl: env.GLOW_APP_URL,
            secret: env.KIT_FILES_SECRET,
        });
    },
};
