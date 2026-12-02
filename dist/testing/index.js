import { createServer } from "node:net";
import { randomBytes } from "node:crypto";
import pg from "pg";
import { startApp } from "../runtime/start.js";
export { grantAll } from "./grants.js";
export async function seedShopifyShop(api, fields) {
    return api.internal.shopifyShop.create({ state: "created.installed", ...fields });
}
export const DEFAULT_TEST_ADMIN_URL = "postgres://postgres@127.0.0.1:5418/postgres";
export const MIN_POSTGRES_MAJOR = 18;
export function testAdminUrl(env = process.env) {
    return env.KIT_TEST_DATABASE_URL?.trim() || DEFAULT_TEST_ADMIN_URL;
}
async function withAdmin(adminUrl, fn) {
    const client = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 5_000 });
    await client.connect();
    try {
        return await fn(client);
    }
    finally {
        await client.end();
    }
}
function ident(name) {
    if (!/^[a-z_][a-z0-9_]*$/.test(name))
        throw new Error(`unsafe identifier ${name}`);
    return `"${name}"`;
}
export function checkTestServer(server, where) {
    const major = parseInt(server.version, 10);
    if (!(major >= MIN_POSTGRES_MAJOR)) {
        throw new Error(`Seam A needs Postgres ${MIN_POSTGRES_MAJOR}+, but ${where} is ${server.version}`);
    }
    if (server.encoding !== "UTF8") {
        throw new Error(`Seam A needs a UTF8 Postgres, but ${where} makes new databases as ${server.encoding}: re-create it with \`initdb -E UTF8 --locale=en_US.UTF-8\``);
    }
}
export async function createTestDatabase(opts = {}) {
    const adminUrl = opts.adminUrl ?? testAdminUrl();
    const name = `${opts.prefix ?? "kit_test"}_${randomBytes(5).toString("hex")}`;
    const hostless = /^(postgres(?:ql)?:\/\/[^/?#]*@)\//.test(adminUrl);
    const u = new URL(hostless ? adminUrl.replace("@/", "@kit-test-placeholder/") : adminUrl);
    u.pathname = `/${name}`;
    const url = hostless ? u.toString().replace("@kit-test-placeholder/", "@/") : u.toString();
    const { serverVersion, role } = await withAdmin(adminUrl, async (c) => {
        const { rows } = await c.query(`select current_setting('server_version') as server_version, current_user as role,
              (select pg_encoding_to_char(encoding) from pg_database where datname = 'template1') as encoding`);
        const version = rows[0].server_version;
        checkTestServer({ version, encoding: rows[0].encoding }, redact(adminUrl));
        await c.query(`create database ${ident(name)}`);
        await c.query(`alter database ${ident(name)} set search_path = public`);
        return { serverVersion: version, role: rows[0].role };
    });
    return {
        name,
        url,
        serverVersion,
        role,
        block: () => withAdmin(adminUrl, async (c) => {
            await c.query(`alter database ${ident(name)} allow_connections false`);
            await c.query("select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()", [name]);
        }),
        unblock: () => withAdmin(adminUrl, async (c) => void (await c.query(`alter database ${ident(name)} allow_connections true`))),
        sql: async (text, params) => {
            const client = new pg.Client({ connectionString: url });
            await client.connect();
            try {
                return (await client.query(text, params)).rows;
            }
            finally {
                await client.end();
            }
        },
        drop: () => withAdmin(adminUrl, async (c) => void (await c.query(`drop database if exists ${ident(name)} with (force)`))),
    };
}
export async function stoppedDatabaseUrl() {
    const port = await new Promise((resolve, reject) => {
        const srv = createServer();
        srv.once("error", reject);
        srv.listen(0, "127.0.0.1", () => {
            const p = srv.address().port;
            srv.close(() => resolve(p));
        });
    });
    return `postgres://postgres@127.0.0.1:${port}/stopped`;
}
export async function startTestApp(opts) {
    const databaseUrl = typeof opts.database === "string" ? opts.database : opts.database?.url;
    const env = {
        GLOW_RELEASE: `test-${randomBytes(4).toString("hex")}`,
        LOG_LEVEL: process.env.KIT_TEST_LOG_LEVEL ?? "silent",
        HEALTH_CACHE_MS: "0",
        ...(databaseUrl ? { DATABASE_URL: databaseUrl } : {}),
        ...opts.env,
    };
    const running = await startApp({ app: opts.app, adapter: opts.adapter ?? "local", env, port: 0, host: "127.0.0.1" });
    const fetchApp = (path, init) => fetch(new URL(path, running.url), init);
    return {
        ...running,
        fetch: fetchApp,
        async get(path, init) {
            const res = await fetchApp(path, init);
            const text = await res.text();
            let body = text;
            try {
                body = JSON.parse(text);
            }
            catch {
            }
            return { status: res.status, headers: res.headers, body };
        },
    };
}
function redact(url) {
    try {
        const u = new URL(url);
        if (u.password)
            u.password = "***";
        return u.toString();
    }
    catch {
        return "<database url>";
    }
}
