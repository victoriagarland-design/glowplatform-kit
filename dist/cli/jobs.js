import { createDatabase, oneOffEnv } from "../db/database.js";
import { FAILED_LIST_LIMIT, FAILED_LIST_MAX } from "../jobs/failed.js";
import { Jobs } from "../jobs/jobs.js";
import { redactLogger } from "../app/request-log.js";
import { releaseOf } from "../config/env.js";
import { loadAppModule, pickAdapter } from "../runtime/start.js";
export const JOBS_USAGE = `jobs: usage:
  glow-kit jobs failed [--queue <name>] [--id <id>[,<id>]] [--limit <n>] [app-module]
  glow-kit jobs retry (--id <id>[,<id>] | --queue <name>) [--limit <n>] [--dry-run] [app-module]
    --queue is pg-boss's name (app.default) or the Gadget queue's (default); --limit default ${FAILED_LIST_LIMIT}, at most ${FAILED_LIST_MAX}`;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseJobsArgs(sub, args) {
    const query = {};
    let dryRun = false;
    const rest = [];
    for (let i = 0; i < args.length; i++) {
        const a = args[i];
        const eq = a.indexOf("=");
        const [flag, inline] = a.startsWith("--") && eq > 0 ? [a.slice(0, eq), a.slice(eq + 1)] : [a, undefined];
        const value = () => inline ?? args[++i];
        if (a === "--dry-run" && sub === "retry")
            dryRun = true;
        else if (flag === "--queue") {
            const q = value();
            if (!q)
                return { error: "--queue needs a queue name" };
            query.queue = q;
        }
        else if (flag === "--id") {
            const ids = (value() ?? "").split(",").map((s) => s.trim()).filter(Boolean);
            const bad = ids.find((id) => !UUID.test(id));
            if (!ids.length || bad !== undefined)
                return { error: `--id takes job ids (uuids), comma-separated${bad ? `, not ${JSON.stringify(bad)}` : ""}` };
            query.ids = [...(query.ids ?? []), ...ids];
        }
        else if (flag === "--limit") {
            const v = value() ?? "";
            if (!/^\d{1,9}$/.test(v) || Number(v) < 1 || Number(v) > FAILED_LIST_MAX)
                return { error: `--limit must be a whole number from 1 to ${FAILED_LIST_MAX}, not ${JSON.stringify(v)}` };
            query.limit = Number(v);
        }
        else if (a.startsWith("--"))
            return { error: `unknown option ${a}` };
        else
            rest.push(a);
    }
    if (rest.length > 1)
        return { error: `one app-module at most, not ${rest.join(" ")}` };
    if (sub === "retry" && !query.ids && query.queue === undefined)
        return { error: "retry needs --id or --queue (it does not retry every failed job at once)" };
    return { query, dryRun, ...(rest[0] ? { appModule: rest[0] } : {}) };
}
function row(j) {
    return [j.id, j.queue, j.action, j.failedAt, String(j.attempts), j.message].join("\t");
}
export async function jobsCommand(args) {
    const [sub, ...rest] = args;
    if (sub !== "failed" && sub !== "retry") {
        process.stderr.write(`${JOBS_USAGE}\n`);
        return 2;
    }
    const parsed = parseJobsArgs(sub, rest);
    if ("error" in parsed) {
        process.stderr.write(`jobs ${sub}: ${parsed.error}\n${JOBS_USAGE}\n`);
        return 2;
    }
    const app = await loadAppModule(parsed.appModule);
    const env = oneOffEnv(process.env);
    const adapter = pickAdapter(env.GLOW_ADAPTER);
    const ctx = { appId: app.id, release: releaseOf(env), env };
    const logger = redactLogger(adapter.createLogger(ctx));
    const db = await createDatabase(adapter, ctx, logger);
    const jobs = new Jobs({ appId: app.id, db, logger, env, mode: "none", ...(app.jobs ? { options: app.jobs } : {}) });
    try {
        if (sub === "failed") {
            const { jobs: found, matched } = await jobs.listFailed(parsed.query);
            for (const j of found)
                process.stdout.write(`${row(j)}\n`);
            const more = matched > found.length ? `; showing the oldest ${found.length} (--limit)` : "";
            process.stderr.write(`jobs failed: ${matched} failed job${matched === 1 ? "" : "s"}${more}. Columns: id, queue, action, failed at, attempts, error\n`);
            return 0;
        }
        const result = await jobs.retryFailed({ ...parsed.query, dryRun: parsed.dryRun });
        for (const j of result.jobs)
            process.stdout.write(`${row(j)}\n`);
        const more = result.matched > result.jobs.length ? `; ${result.matched - result.jobs.length} more match (--limit)` : "";
        if (result.dryRun)
            process.stderr.write(`jobs retry: dry run, nothing changed: ${result.jobs.length} failed job${result.jobs.length === 1 ? "" : "s"} would be retried${more}\n`);
        else
            process.stderr.write(`jobs retry: ${result.retried} of ${result.jobs.length} queued for one more attempt${result.retried < result.jobs.length ? " (the rest stopped being failed meanwhile)" : ""}${more}\n`);
        return 0;
    }
    catch (error) {
        process.stderr.write(`jobs ${sub}: ${error.message}\n`);
        return 1;
    }
    finally {
        await jobs.stop(0).catch(() => { });
        await db.end();
    }
}
