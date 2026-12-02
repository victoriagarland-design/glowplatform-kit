export const HEALTH_SLOTS = ["inboxLag", "dlq", "scheduleFreshness"];
export const CHECK_FAILED = "check failed";
export const CHECK_TIMED_OUT = "check timed out";
class CheckTimeout extends Error {
}
const NOT_CONFIGURED = () => ({ ok: null, status: "not configured" });
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const RESERVED_KEYS = new Set(["ok", "app", "release", "kit", "adapter", "db", "env", "timestamp"]);
export class HealthRegistry {
    #checks = new Map();
    constructor() {
        for (const slot of HEALTH_SLOTS)
            this.#checks.set(slot, { check: NOT_CONFIGURED, slot: true });
    }
    register(name, check) {
        if (!NAME.test(name) || RESERVED_KEYS.has(name))
            throw new Error(`invalid health check name: ${JSON.stringify(name)}`);
        const existing = this.#checks.get(name);
        if (existing && !(existing.slot && existing.check === NOT_CONFIGURED)) {
            throw new Error(`health check ${JSON.stringify(name)} is already registered`);
        }
        this.#checks.set(name, { check, slot: existing?.slot ?? false });
    }
    names() {
        return [...this.#checks.keys()];
    }
    async run(timeoutMs, onFailure, session) {
        const ctx = session ? { db: session.db } : undefined;
        const out = {};
        for (const [name, { check }] of this.#checks) {
            let timer;
            try {
                const result = await Promise.race([
                    Promise.resolve().then(() => check(ctx)),
                    new Promise((_, reject) => {
                        timer = setTimeout(() => reject(new CheckTimeout(`timed out after ${timeoutMs} ms`)), timeoutMs);
                    }),
                ]);
                out[name] = normalise(result);
            }
            catch (error) {
                if (error instanceof CheckTimeout)
                    session?.abandon?.(error);
                try {
                    onFailure?.(name, error);
                }
                catch {
                }
                out[name] = { ok: false, error: error instanceof CheckTimeout ? CHECK_TIMED_OUT : CHECK_FAILED };
            }
            finally {
                clearTimeout(timer);
            }
        }
        return out;
    }
}
function normalise(result) {
    if (result && typeof result === "object" && "ok" in result) {
        const ok = result.ok;
        if (ok === true || ok === false || ok === null)
            return result;
    }
    return { ok: false, error: "check returned no { ok } result" };
}
