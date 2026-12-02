export const HEALTH_STATEMENT_TIMEOUT_MS = 2_000;
export function openHealthSession(connect, opts) {
    const statementTimeoutMs = Math.max(1, Math.floor(opts.statementTimeoutMs ?? HEALTH_STATEMENT_TIMEOUT_MS));
    const started = performance.now();
    let client;
    let broken;
    let released = false;
    const onError = (error) => void (broken ??= error);
    const release = () => {
        if (released || !client)
            return;
        released = true;
        const c = client;
        c.release(broken);
        if (broken)
            c.on("error", () => { });
        c.off("error", onError);
    };
    const abandon = (reason) => {
        broken ??= reason;
        release();
    };
    let active = 0;
    const abandonIfBusy = (reason) => {
        if (active > 0)
            abandon(reason);
    };
    const db = {
        query: async (text, params) => {
            if (broken || released || !client)
                throw broken ?? new Error("the /health client was released");
            active += 1;
            try {
                return await client.query(text, params);
            }
            finally {
                active -= 1;
            }
        },
    };
    const close = async () => {
        if (released || !client)
            return;
        if (broken)
            return release();
        let timer;
        try {
            await Promise.race([
                client.query("reset statement_timeout"),
                new Promise((_, reject) => {
                    timer = setTimeout(() => reject(new Error(`reset timed out after ${opts.timeoutMs} ms`)), opts.timeoutMs);
                }),
            ]);
            release();
        }
        catch (error) {
            abandon(error);
        }
        finally {
            clearTimeout(timer);
        }
    };
    return new Promise((resolve, reject) => {
        let settled = false;
        const fail = (error) => {
            if (client)
                abandon(error);
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            reject(error);
        };
        const timer = setTimeout(() => fail(new Error(`timed out after ${opts.timeoutMs} ms`)), opts.timeoutMs);
        (async () => {
            const acquired = await connect();
            if (settled)
                return acquired.release();
            client = acquired;
            acquired.on("error", onError);
            await acquired.query(`set statement_timeout = ${statementTimeoutMs}`);
            await acquired.query("select 1");
            if (settled)
                return;
            settled = true;
            clearTimeout(timer);
            resolve({ latencyMs: Math.round(performance.now() - started), db, abandon, abandonIfBusy, close });
        })().catch((error) => fail(error));
    });
}
