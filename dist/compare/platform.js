import { spawn as nodeSpawn } from "node:child_process";
import pg from "pg";
import pino from "pino";
import { createClient } from "../compat/client/facade.js";
import { createCompat, inProcessTransport } from "../compat/index.js";
import { createDatabase } from "../db/database.js";
import { INTERNAL } from "../tenancy/index.js";
export class LoginRefused extends Error {
    name = "LoginRefused";
}
const PG_NAME = /^[A-Za-z0-9_]{1,63}$/;
export function urlOfShellAnswer(a) {
    if (a.host !== "127.0.0.1" && a.host !== "localhost")
        throw new LoginRefused(`glow db shell answered a host other than the local tunnel`);
    if (!Number.isInteger(a.port) || a.port < 1 || a.port > 65535)
        throw new LoginRefused("glow db shell answered no usable port");
    if (!PG_NAME.test(String(a.user)) || !PG_NAME.test(String(a.database)) || typeof a.password !== "string" || !a.password)
        throw new LoginRefused("glow db shell's answer is not the shape this compare expects");
    if (a.group !== "ro")
        throw new LoginRefused(`glow db shell gave a login of group ${JSON.stringify(String(a.group ?? "").slice(0, 10))}, not the read-only "ro"; compare reads with a read-only one only: run it without --rw`);
    const ssl = a.sslmode === "disable" ? "disable" : "no-verify";
    return `postgres://${encodeURIComponent(a.user)}:${encodeURIComponent(a.password)}@${a.host}:${a.port}/${encodeURIComponent(a.database)}?sslmode=${ssl}`;
}
export function glowEnv(env) {
    const out = {};
    for (const [k, v] of Object.entries(env))
        if (!/^(GADGET_|SHOPIFY_API_(KEY|SECRET)|COMPARE_DATABASE_URL$|KEY$|PGPASSWORD$|PGOPTIONS$|DATABASE_URL$)/.test(k))
            out[k] = v;
    return out;
}
export async function loginFromGlow(opts) {
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(opts.app))
        throw new LoginRefused(`${JSON.stringify(opts.app.slice(0, 40))} is not a Platform App id`);
    const viaNode = /\.(c|m)?js$/.test(opts.glow);
    const cmd = viaNode ? process.execPath : opts.glow;
    const args = [...(viaNode ? [opts.glow] : []), "db", "shell", opts.app, "--print", "--json"];
    const child = (opts.spawn ?? nodeSpawn)(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: glowEnv(opts.env ?? process.env) });
    let stderr = "";
    child.stderr?.on("data", (d) => (stderr = (stderr + d.toString("utf8")).slice(-2000)));
    const exited = new Promise((resolve) => {
        child.once("exit", (code) => resolve(code));
        child.once("error", () => resolve(null));
    });
    let answer;
    try {
        answer = await new Promise((resolve, reject) => {
            let out = "";
            const timer = setTimeout(() => reject(new Error(`glow db shell gave no login within ${Math.round((opts.timeoutMs ?? 90_000) / 1000)} s`)), opts.timeoutMs ?? 90_000);
            child.once("error", (e) => {
                clearTimeout(timer);
                reject(new Error(`glow could not start (${e.code ?? e.message})`));
            });
            child.once("exit", (code) => {
                clearTimeout(timer);
                reject(new Error(`glow db shell exited (${code}) before giving a login${stderr.trim() ? `: ${scrubLine(stderr.trim().split("\n").pop() ?? "")}` : ""}`));
            });
            child.stdout?.on("data", (d) => {
                out += d.toString("utf8");
                const start = out.indexOf("{");
                if (start < 0)
                    return;
                let parsed;
                try {
                    parsed = JSON.parse(out.slice(start));
                }
                catch {
                    if (out.length > 64_000) {
                        clearTimeout(timer);
                        reject(new LoginRefused("glow db shell printed something that is not its JSON answer"));
                    }
                    return;
                }
                clearTimeout(timer);
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                    reject(new LoginRefused("glow db shell printed something that is not its JSON answer"));
                else
                    resolve(parsed);
            });
        });
    }
    catch (error) {
        await stop(child, exited, opts.killAfterMs ?? 20_000, "its expiry");
        throw error;
    }
    let closing;
    const close = () => (closing ??= stop(child, exited, opts.killAfterMs ?? 20_000, answer.expiresAt ?? "its expiry"));
    const expires = Date.parse(String(answer.expiresAt));
    try {
        return {
            url: urlOfShellAnswer(answer),
            source: `glow db shell ${opts.app} (${answer.group}, until ${answer.expiresAt ?? "?"})`,
            close,
            ...(Number.isFinite(expires) ? { expiresAt: expires } : {}),
            ...(child.pid ? { pid: child.pid } : {}),
        };
    }
    catch (error) {
        await close();
        throw error;
    }
}
async function stop(child, exited, killAfterMs, until) {
    if (child.exitCode !== null || child.signalCode !== null)
        return;
    child.kill("SIGTERM");
    const outcome = await Promise.race([exited.then(() => "exited"), sleep(killAfterMs).then(() => "timeout")]);
    if (outcome === "timeout") {
        child.kill("SIGKILL");
        await Promise.race([exited, sleep(5_000)]);
        process.stderr.write(`compare: glow db shell did not stop within ${Math.round(killAfterMs / 1000)} s of SIGTERM and was killed; its login ends at ${until} regardless\n`);
    }
}
export function scrubLine(s) {
    return s
        .replace(/:\/\/([^\s:/@]+):[^\s@]*@/g, "://$1:<hidden>@")
        .replace(/password[^\n]*/gi, "password: <hidden>")
        .slice(0, 200);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms).unref?.());
export function loginFromUrl(url) {
    return { url: withoutOptions(url), source: "COMPARE_DATABASE_URL", close: async () => { } };
}
export function withoutOptions(url) {
    let u;
    try {
        u = new URL(url);
    }
    catch {
        throw new LoginRefused("COMPARE_DATABASE_URL is not a postgres:// URL");
    }
    u.searchParams.delete("options");
    return u.toString();
}
export function withReadOnlyOption(url) {
    const u = new URL(url);
    const opt = "-c default_transaction_read_only=on";
    const had = u.searchParams.get("options");
    u.searchParams.set("options", had ? `${had} ${opt}` : opt);
    return u.toString();
}
export async function assertReadOnlyLogin(url) {
    const client = new pg.Client({ connectionString: withoutOptions(url), connectionTimeoutMillis: 15_000 });
    client.on("error", () => { });
    await client.connect();
    try {
        const r = await client.query(`select current_setting('transaction_read_only') as ro`);
        if (r.rows[0]?.ro !== "on") {
            throw new LoginRefused("the Platform login is not read-only (transaction_read_only is off): compare reads with a read-only login only (glow db shell without --rw)");
        }
        const w = await client.query(`select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'kit') and c.relkind in ('r', 'p', 'v', 'm', 'f')
          and (has_table_privilege(c.oid, 'INSERT') or has_table_privilege(c.oid, 'UPDATE') or has_table_privilege(c.oid, 'DELETE') or has_table_privilege(c.oid, 'TRUNCATE'))`);
        if ((w.rows[0]?.n ?? 0) > 0)
            throw new LoginRefused(`the Platform login may write ${w.rows[0].n} tables in public or kit (INSERT, UPDATE, DELETE or TRUNCATE): compare reads with a login that can only read`);
    }
    finally {
        await client.end().catch(() => { });
    }
}
export async function openPlatform(opts) {
    const env = { DATABASE_URL: withReadOnlyOption(opts.url), DB_POOL_MAX: "2", DB_QUERY_TIMEOUT_MS: "0" };
    const logger = pino({ level: "silent" });
    const db = await createDatabase(opts.host, { appId: `compare-${opts.appId}`.slice(0, 63), release: "compare", env }, logger);
    try {
        const r = await db.query(`select current_setting('transaction_read_only') as ro`);
        if (r.rows[0]?.ro !== "on")
            throw new LoginRefused("the Platform pool is not read-only");
        const compat = await createCompat({ manifest: opts.manifest, actionsDir: null, ...(opts.permissions ? { permissions: opts.permissions } : {}), shopConcurrency: false }, { root: process.cwd(), env: { DB_POOL_MAX: env.DB_POOL_MAX }, db, logger });
        return { db, compat, manifest: opts.manifest, permissions: opts.permissions ?? null, close: () => db.end() };
    }
    catch (error) {
        await db.end().catch(() => { });
        throw error;
    }
}
export async function platformRead(platform, call, principal = INTERNAL) {
    const inner = inProcessTransport(platform.compat.engine, principal);
    let last;
    const capture = {
        async send(request) {
            last = await inner.send(request);
            return last;
        },
    };
    const client = createClient(capture);
    const manager = client[call.model];
    try {
        await (call.id !== undefined ? manager[call.method](call.id, call.options) : manager[call.method](call.options));
    }
    catch {
    }
    if (!last)
        return { ok: false, code: "NO_REQUEST", status: 0 };
    if (last.ok)
        return { ok: true, data: last.body.data };
    const code = last.body.errors?.[0]?.extensions?.code ?? "ERROR";
    return { ok: false, code: String(code), status: last.status };
}
export async function rpcRequestOf(call) {
    let sent;
    const capture = {
        async send(request) {
            sent ??= request;
            return { ok: false, status: 599, body: { errors: [{ message: "captured, not sent", extensions: { code: "CAPTURED" } }] } };
        },
    };
    const manager = createClient(capture)[call.model];
    try {
        await (call.id !== undefined ? manager[call.method](call.id, call.options) : manager[call.method](call.options));
    }
    catch {
    }
    if (!sent)
        throw new Error(`the client sent no request for ${call.model}.${call.method}`);
    return sent;
}
