import { PgBoss } from "pg-boss";
import { glowEnvOf, intFromEnv } from "../config/env.js";
import { POOL_DEFAULT_MAX } from "../db/database.js";
import { DB_UNREACHABLE, describeError, isConnectionError, logLimiter } from "../health/log-limit.js";
import { capture, flushReports, reportingOn, reportsPending, withReportContext } from "../report/reporter.js";
import { ORDERED_QUEUE, WEBHOOK_ACTION, WEBHOOK_QUEUE } from "../webhooks/store.js";
import { kitBossDb } from "./boss-db.js";
import { actionKey, APP_QUEUE_PREFIX, DEFAULT_QUEUE, DuplicateJobIdError, EXPIRE_MARGIN_SECONDS, KIT_QUEUE_PREFIX, MAX_HANDLER_TIMEOUT_MS, planSend, toTarget } from "./enqueue.js";
import { checkLimit, failedJobsHealth, listFailed } from "./failed.js";
import { JOBS_SCHEMA } from "./migrate.js";
import { DEFAULT_SCHEDULE_GRACE_MS, resolveSchedules, Scheduler } from "./scheduler.js";
import { JOBS_MODES, } from "./types.js";
import { logSafeMessage } from "../app/request-log.js";
function errorCode(error) {
    try {
        return error?.code;
    }
    catch {
        return undefined;
    }
}
export const JOBS_ENV = {
    JOBS_MODE: "inprocess (default) | worker | tick | none. `glow-kit worker` always runs as worker.",
    JOBS_CONCURRENCY: "Jobs one process runs at once (default DB_POOL_MAX − 2 in inprocess and tick, DB_POOL_MAX − 1 in worker; above that, set or defaulted, the process refuses to start).",
    JOBS_WEBHOOK_RESERVE: "1 (default) | 0: with JOBS_CONCURRENCY of 2 or more, one slot only webhook jobs may use, so App and sync jobs cannot take them all. 0 for a service with no webhooks.",
    JOBS_WEBHOOK_SHOP_CONCURRENCY: "Unordered webhook jobs of one Shop that run at once, counted across every process (default 2), so one Shop's bulk edit cannot hold every slot.",
    JOBS_POLL_MS: "How often an idle inprocess/worker loop looks for jobs (default 1000 inprocess, 500 worker).",
    JOBS_SCHEDULE_POLL_MS: "How often inprocess/worker evaluate schedules (default 10000).",
    JOBS_TICK_BUDGET_MS: "tick: stop starting jobs after this long, then wait for those running (default 40000).",
    JOBS_TICK_WAIT_MS: "tick: after the budget, answer once running jobs finish or this long has passed (default 60000).",
    JOBS_SCHEDULES: "on (default) | off: off loads no schedules (a dev environment that should not mail or sync).",
    JOBS_SCHEDULE_GRACE_MS: "/health: a schedule is overdue when its latest slot is this old and unfired (default 180000).",
    KIT_TICK_AUDIENCE: "gcp, tick mode: the OIDC audience Cloud Scheduler's token must carry (the tick URL).",
    KIT_TICK_SERVICE_ACCOUNT: "gcp, tick mode: the service account email Cloud Scheduler signs as.",
};
export function jobsConcurrency(env, mode) {
    const poolMax = intFromEnv(env, "DB_POOL_MAX", POOL_DEFAULT_MAX, { min: 1, max: 100 });
    const reserved = mode === "worker" ? 1 : 2;
    const limit = poolMax - reserved;
    const fallback = Math.max(1, limit);
    const n = intFromEnv(env, "JOBS_CONCURRENCY", fallback, { min: 1, max: 100 });
    if (mode !== "none" && n > limit) {
        const what = env.JOBS_CONCURRENCY?.trim() ? `JOBS_CONCURRENCY=${n}` : `DB_POOL_MAX=${poolMax} (JOBS_CONCURRENCY would default to ${n})`;
        throw new Error(`${what} leaves fewer than ${reserved} of DB_POOL_MAX=${poolMax} connections free in ${mode} mode ` +
            `(${mode === "worker" ? "the job loop's own queries" : "requests and the job loop's own queries"} need them). ` +
            `JOBS_CONCURRENCY must be at most DB_POOL_MAX − ${reserved}: lower it or raise DB_POOL_MAX (a worker deploys with DB_POOL_MAX=8).`);
    }
    return n;
}
export const JOBS_SCHEMA_MISSING = "jobs schema not migrated";
export const JOBS_SCHEMA_UNREADABLE = "jobs schema not readable";
export const SCHEDULES_OFF_IN_PRODUCTION = "JOBS_SCHEDULES=off in production";
export const WEBHOOK_QUEUES = [`${KIT_QUEUE_PREFIX}${WEBHOOK_QUEUE}`, `${KIT_QUEUE_PREFIX}${ORDERED_QUEUE}`];
const WEBHOOK_SHOP_GROUPED_QUEUE = `${KIT_QUEUE_PREFIX}${WEBHOOK_QUEUE}`;
export const WEBHOOK_SHOP_CONCURRENCY_DEFAULT = 2;
export const SHOP_JOB_QUEUE = `${APP_QUEUE_PREFIX}${DEFAULT_QUEUE}`;
export const SHOP_OUTPUT_VERSION = 1;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const JOB_FAILED_FOR_GOOD = "job failed for good";
export const NOT_READY_RETRY_MS = 30_000;
export class JobsNotReadyError extends Error {
    constructor(cause) {
        const reason = cause?.message ?? String(cause);
        super(`jobs are not available: ${reason}${/not installed|requires migrations|kit_/.test(reason) ? " (run glow-kit migrate-jobs)" : ""}`, { cause });
        this.name = "JobsNotReadyError";
    }
}
export function jobsModeFromEnv(env) {
    const raw = (env.JOBS_MODE ?? "").trim() || "inprocess";
    if (!JOBS_MODES.includes(raw))
        throw new Error(`JOBS_MODE=${JSON.stringify(raw)} is not one of ${JOBS_MODES.join(", ")}`);
    return raw;
}
export class Jobs {
    mode;
    schema;
    scheduler;
    #db;
    #logger;
    #clock;
    #environment;
    #handlers = new Map();
    #handlerTimeouts = new Map();
    #concurrency;
    #webhookReserve;
    #webhookShopConcurrency;
    #pollMs;
    #schedulePollMs;
    #tickBudgetMs;
    #tickWaitMs;
    #graceMs;
    #poolMax;
    #since;
    #shouldLog = logLimiter();
    #shouldLogFinal = logLimiter();
    #finalSuppressed = new Map();
    #api;
    #shopRunner;
    #timeoutOf;
    #boss;
    #ready = false;
    #starting;
    #lastStartError;
    #retryAt = 0;
    #ensured = new Map();
    #inFlight = new Set();
    #othersInFlight = 0;
    #counts = { started: 0, completed: 0, failed: 0 };
    #running = false;
    #stopped = false;
    #loop;
    #wake;
    #scheduleTimer;
    #notReadyLogged = false;
    #ticking;
    #kicking;
    #kickAgain = false;
    #polls = Promise.resolve();
    #rotation = 0;
    constructor(deps) {
        this.mode = deps.mode;
        this.schema = deps.schema ?? JOBS_SCHEMA;
        this.#db = deps.db;
        this.#logger = deps.logger.child({ module: "jobs" });
        this.#clock = deps.options?.clock;
        const env = deps.env;
        this.#concurrency = jobsConcurrency(env, this.mode);
        this.#webhookReserve = this.#concurrency >= 2 ? intFromEnv(env, "JOBS_WEBHOOK_RESERVE", 1, { min: 0, max: 1 }) : 0;
        this.#webhookShopConcurrency = intFromEnv(env, "JOBS_WEBHOOK_SHOP_CONCURRENCY", WEBHOOK_SHOP_CONCURRENCY_DEFAULT, { min: 1, max: 100 });
        this.#poolMax = intFromEnv(env, "DB_POOL_MAX", POOL_DEFAULT_MAX, { min: 1, max: 100 });
        this.#pollMs = intFromEnv(env, "JOBS_POLL_MS", this.mode === "worker" ? 500 : 1000, { min: 50, max: 60_000 });
        this.#schedulePollMs = intFromEnv(env, "JOBS_SCHEDULE_POLL_MS", 10_000, { min: 50, max: 600_000 });
        this.#tickBudgetMs = intFromEnv(env, "JOBS_TICK_BUDGET_MS", 40_000, { min: 100, max: 3_000_000 });
        this.#tickWaitMs = intFromEnv(env, "JOBS_TICK_WAIT_MS", 60_000, { min: 0, max: 3_000_000 });
        this.#graceMs = intFromEnv(env, "JOBS_SCHEDULE_GRACE_MS", DEFAULT_SCHEDULE_GRACE_MS, { min: 1_000, max: 86_400_000 });
        for (const [key, handler] of Object.entries(deps.options?.handlers ?? {})) {
            if (typeof handler === "function")
                this.register(key, handler);
            else
                this.register(key, handler.run, { timeoutMs: handler.timeoutMs });
        }
        const working = this.mode === "inprocess" || this.mode === "worker";
        this.#boss = new PgBoss({
            db: kitBossDb(this.#db),
            schema: this.schema,
            migrate: false,
            createSchema: false,
            supervise: working,
            schedule: false,
            registerInstance: false,
            useListenNotify: false,
            ...(this.#clock ? { clock: this.#clock } : {}),
        });
        this.#boss.on("error", (err) => this.#logger.warn({ err: { message: err.message, code: err.code } }, "pg-boss error"));
        this.#boss.on("warning", (w) => this.#logger.warn({ warning: w.message }, "pg-boss warning"));
        this.schedulesOff = schedulesOffFromEnv(env);
        this.#environment = glowEnvOf(env);
        this.scheduler = new Scheduler(this.schedulesOff ? [] : resolveSchedules([...(deps.options?.schedules ?? []), ...(deps.kitSchedules ?? []).map((e) => ({ ...e, internal: true }))]), this.#db, this.schema, (s, slot, conn) => this.enqueue(s.target, s.params, { ...s.options, id: `schedule:${s.name}:${slot.toISOString()}`, onDuplicateID: "ignore" }, { ...conn, internal: s.internal }), (name, error) => {
            if (this.#shouldLog(`schedule:${name}:${error?.message}`)) {
                this.#logger.error({ err: error, schedule: name }, "schedule evaluation failed");
                if (reportingOn())
                    capture(error, { kind: "schedule", name });
            }
        });
        this.#since = this.now();
    }
    schedulesOff;
    now() {
        return this.#clock ? this.#clock.now() : Date.now();
    }
    register(key, handler, opts = {}) {
        if (this.#handlers.has(key))
            throw new Error(`jobs: a handler for ${JSON.stringify(key)} is already registered`);
        if (opts.timeoutMs !== undefined && !(Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0)) {
            throw new TypeError(`jobs: the timeout of handler ${JSON.stringify(key)} must be a positive number of milliseconds`);
        }
        if (opts.timeoutMs !== undefined && opts.timeoutMs > MAX_HANDLER_TIMEOUT_MS) {
            throw new RangeError(`jobs: the timeout of handler ${JSON.stringify(key)} is ${opts.timeoutMs} ms, above the maximum of ${MAX_HANDLER_TIMEOUT_MS} ms ` +
                `(pg-boss refuses an expiry above 24 hours, and a job expires ${EXPIRE_MARGIN_SECONDS} s after its timeout)`);
        }
        this.#handlers.set(key, handler);
        if (opts.timeoutMs !== undefined)
            this.#handlerTimeouts.set(key, opts.timeoutMs);
    }
    attachApi(api, opts = {}) {
        this.#api = api;
        if (opts.timeoutMs)
            this.#timeoutOf = opts.timeoutMs;
    }
    attachShopRunner(run) {
        this.#shopRunner = run;
    }
    async enqueue(target, params, options = {}, conn = {}) {
        const plan = this.#plan(target, params, options, conn);
        const boss = await this.ready();
        await this.#ensureQueue(plan.queue.name, plan.queue.maxConcurrency, plan.policy);
        const sendOptions = conn.db ? { ...plan.options, db: kitBossDb(conn.db) } : plan.options;
        const id = await boss.send(plan.queue.name, plan.data, sendOptions);
        if (id === null) {
            if (options.onDuplicateID === "ignore")
                return { id: options.id };
            throw new DuplicateJobIdError(options.id);
        }
        this.#wake?.();
        return { id: options.id ?? id };
    }
    async prepare(target, options = {}, conn = {}) {
        const plan = this.#plan(target, {}, options, conn);
        await this.ready();
        await this.#ensureQueue(plan.queue.name, plan.queue.maxConcurrency, plan.policy);
    }
    #plan(target, params, options, conn) {
        const t = toTarget(target);
        if ((conn.fifoKey !== undefined || conn.unlimited || conn.groupKey !== undefined) && !conn.internal) {
            throw new TypeError("enqueue: fifoKey, unlimited and groupKey are for the Kit's own queues");
        }
        const key = actionKey(t);
        if (conn.shop !== undefined && (conn.internal || conn.timeoutMs !== undefined))
            throw new TypeError("enqueue: a Shop's job is an App job");
        const timeoutMs = conn.shop !== undefined ? this.#timeoutOf?.(t) : (conn.timeoutMs ?? this.#handlerTimeouts.get(key) ?? (this.#handlers.has(key) ? undefined : this.#timeoutOf?.(t)));
        return planSend(t, params, options, conn.internal ? KIT_QUEUE_PREFIX : APP_QUEUE_PREFIX, timeoutMs, {
            ...(conn.unlimited ? { unlimited: true } : {}),
            ...(conn.fifoKey !== undefined ? { fifoKey: conn.fifoKey } : {}),
            ...(conn.groupKey !== undefined ? { groupKey: conn.groupKey } : {}),
            ...(conn.shop !== undefined ? { shop: conn.shop } : {}),
        });
    }
    ready() {
        if (this.#ready)
            return Promise.resolve(this.#boss);
        if (this.#stopped)
            return Promise.reject(new JobsNotReadyError(new Error("the jobs service is stopped")));
        if (this.#lastStartError && Date.now() < this.#retryAt)
            return Promise.reject(this.#lastStartError);
        return (this.#starting ??= (async () => {
            try {
                await this.#boss.start();
                await this.#db.query(`select 1 from ${this.schema}.kit_schedule, ${this.schema}.kit_queue limit 0`);
                this.#ready = true;
                this.#lastStartError = undefined;
                if (this.#notReadyLogged)
                    this.#logger.info("jobs schema found; jobs are running");
                return this.#boss;
            }
            catch (error) {
                const err = error instanceof JobsNotReadyError ? error : new JobsNotReadyError(error);
                this.#lastStartError = err;
                this.#retryAt = Date.now() + 1_000;
                throw err;
            }
            finally {
                this.#starting = undefined;
            }
        })());
    }
    start() {
        if (this.#running || this.#stopped)
            return;
        if (this.mode !== "inprocess" && this.mode !== "worker")
            return;
        this.#running = true;
        if (this.mode === "worker") {
            void this.#prewarm();
            if (this.schedulesOff && this.#environment === "production")
                this.#logger.error({ env: { GLOW_ENV: "production", JOBS_SCHEDULES: "off" } }, SCHEDULES_OFF_IN_PRODUCTION);
        }
        this.#loop = this.#runLoop();
        if (this.scheduler.schedules.length) {
            const evaluate = () => {
                if (!this.#running)
                    return;
                this.#evaluateSchedules().finally(() => {
                    if (this.#running)
                        this.#scheduleTimer = setTimeout(evaluate, this.#schedulePollMs).unref();
                });
            };
            evaluate();
        }
    }
    async #prewarm() {
        const started = performance.now();
        const results = await Promise.allSettled(Array.from({ length: this.#poolMax }, () => this.#db.query("select 1")));
        const failed = results.filter((r) => r.status === "rejected").length;
        this.#logger.info({ connections: this.#poolMax - failed, failed, ms: Math.round(performance.now() - started) }, "pool pre-warmed");
    }
    async #evaluateSchedules() {
        try {
            await this.ready();
            const fired = await this.scheduler.evaluate(this.now());
            if (fired.length) {
                this.#logger.info({ fired }, "schedules fired");
                this.#wake?.();
            }
            return fired;
        }
        catch (error) {
            this.#logNotReady(error);
            return [];
        }
    }
    async #runLoop() {
        while (this.#running) {
            let started = 0;
            try {
                await this.ready();
                started = await this.#pollOnce();
            }
            catch (error) {
                this.#logNotReady(error);
                if (!this.#ready) {
                    await this.#sleep(NOT_READY_RETRY_MS);
                    continue;
                }
            }
            if (started === 0)
                await this.#sleep(this.#pollMs);
        }
    }
    #logNotReady(error) {
        if (error instanceof JobsNotReadyError) {
            if (!this.#notReadyLogged)
                this.#logger.warn({ err: { message: error.message } }, "jobs are not running yet; retrying every 30 s");
            this.#notReadyLogged = true;
        }
        else {
            this.#logger.error({ err: error }, "jobs loop error");
        }
    }
    #sleep(ms) {
        if (!this.#running)
            return Promise.resolve();
        return new Promise((resolve) => {
            const timer = setTimeout(done, ms);
            timer.unref();
            const freed = this.#inFlight.size ? Promise.race(this.#inFlight) : undefined;
            function done() {
                clearTimeout(timer);
                resolve();
            }
            this.#wake = () => {
                this.#wake = undefined;
                done();
            };
            if (this.#inFlight.size >= this.#concurrency)
                freed?.then(done, done);
        });
    }
    async #ensureQueue(name, maxConcurrency, policy = "standard") {
        const known = this.#ensured.get(name);
        if (known && known.max === maxConcurrency && known.policy === policy)
            return;
        if (!known || known.policy !== policy) {
            let existing = await this.#boss.getQueue(name);
            if (!existing) {
                try {
                    await this.#boss.createQueue(name, { policy });
                }
                catch (error) {
                    if (!(existing = await this.#boss.getQueue(name)))
                        throw error;
                }
            }
            if (existing && (existing.policy ?? "standard") !== policy) {
                throw new Error(`jobs: queue ${name} exists with policy ${existing.policy}, not ${policy}`);
            }
        }
        await this.#db.query(`insert into ${this.schema}.kit_queue (name, max_concurrency) values ($1, $2)
       on conflict (name) do update set max_concurrency = excluded.max_concurrency, updated_at = now()
       where ${this.schema}.kit_queue.max_concurrency is distinct from excluded.max_concurrency`, [name, maxConcurrency]);
        this.#ensured.set(name, { max: maxConcurrency, policy });
    }
    #pollOnce() {
        const run = this.#polls.then(() => this.#pollNow());
        this.#polls = run.catch(() => { });
        return run;
    }
    async #pollNow() {
        if (this.#stopped)
            return 0;
        const { rows: queues } = await this.#db.query(`select q.name, k.max_concurrency from ${this.schema}.queue q left join ${this.schema}.kit_queue k using (name)
       where (q.name like 'app.%' or q.name like 'kit.%')
         and exists (select 1 from ${this.schema}.job j where j.name = q.name and j.state < 'active' and not j.blocked
                     and j.start_after <= ${this.schema}.job_now())
       order by q.name`);
        if (queues.length === 0)
            return 0;
        const start = this.#rotation++ % queues.length;
        let open = [...queues.slice(start), ...queues.slice(0, start)];
        let started = 0;
        while (open.length > 0) {
            const stillOpen = [];
            for (let i = 0; i < open.length; i++) {
                const q = open[i];
                const free = this.#concurrency - this.#inFlight.size;
                if (free <= 0 || this.#stopped)
                    return started;
                const webhook = WEBHOOK_QUEUES.includes(q.name);
                const room = webhook ? free : Math.min(free, this.#concurrency - this.#webhookReserve - this.#othersInFlight);
                if (room <= 0)
                    continue;
                const share = Math.min(room, Math.ceil(free / (open.length - i)));
                const batchSize = q.max_concurrency === null ? share : Math.min(share, q.max_concurrency);
                const perShop = q.name === WEBHOOK_SHOP_GROUPED_QUEUE && q.max_concurrency === null;
                const groupConcurrency = q.max_concurrency ?? (perShop ? this.#webhookShopConcurrency : null);
                const jobs = await this.#boss.fetch(q.name, {
                    batchSize,
                    ...(groupConcurrency !== null ? { groupConcurrency } : {}),
                    includeMetadata: true,
                });
                for (const job of jobs)
                    this.#track(this.#run(job), webhook);
                started += jobs.length;
                if (jobs.length === batchSize || (perShop && jobs.length > 0))
                    stillOpen.push(q);
            }
            open = stillOpen;
        }
        return started;
    }
    #track(p, webhook) {
        this.#inFlight.add(p);
        if (!webhook)
            this.#othersInFlight += 1;
        p.finally(() => {
            this.#inFlight.delete(p);
            if (!webhook)
                this.#othersInFlight -= 1;
        });
    }
    #run(job) {
        if (!reportingOn())
            return this.#runJob(job);
        return withReportContext(jobReportContext(job), async () => {
            try {
                await this.#runJob(job);
            }
            finally {
                if (reportsPending())
                    await flushReports();
            }
        });
    }
    async #runJob(job) {
        this.#counts.started += 1;
        const data = job.data;
        const attempt = { id: job.id, retryCount: job.retryCount };
        const gadgetQueue = job.name.replace(/^(app|kit)\./, "");
        const logger = this.#logger.child({ job: { id: data?.id ?? job.id, queue: gadgetQueue, action: data?.target ? actionKey(data.target) : undefined, retryCount: job.retryCount } });
        let shopFailure;
        try {
            if (!data || data.v !== 1 || !data.target)
                throw new Error(`job ${job.id} has no Kit payload`);
            if (data.shop !== undefined) {
                const outcome = await this.#runAsShop(data);
                if (!outcome.ok) {
                    shopFailure = { kit: SHOP_OUTPUT_VERSION, ok: false, status: outcome.status, body: outcome.body };
                    throw outcome.error;
                }
                await this.#boss.complete(job.name, attempt, { kit: SHOP_OUTPUT_VERSION, ok: true, body: outcome.body });
            }
            else {
                await this.#dispatch(data, { jobId: data.id ?? job.id, queue: gadgetQueue, retryCount: job.retryCount, target: data.target, logger, db: this.#db });
                await this.#boss.complete(job.name, attempt);
            }
            this.#counts.completed += 1;
        }
        catch (error) {
            this.#counts.failed += 1;
            const message = logSafeMessage(error, { name: false });
            const code = errorCode(error);
            logger.warn({ err: { message, code } }, "job failed");
            const limit = job.retryLimit;
            const final = typeof limit === "number" && job.retryCount >= limit;
            if (final && !WEBHOOK_QUEUES.includes(job.name))
                this.#logFinal(logger, job.name, data, message, code, job.retryCount + 1);
            const report = reportingOn() && (typeof limit !== "number" || final);
            if (report)
                capture(error, jobReportContext(job));
            await this.#boss
                .fail(job.name, attempt, shopFailure ?? { message, code: code ?? null })
                .catch((e) => logger.error({ err: { message: e.message } }, "could not record the job failure; it will expire and retry"));
        }
    }
    #logFinal(logger, queue, data, message, code, attempts) {
        try {
            let action = queue;
            try {
                if (data?.target)
                    action = actionKey(data.target);
            }
            catch {
            }
            const key = `${queue}:${action}`;
            if (!this.#shouldLogFinal(key)) {
                this.#finalSuppressed.set(key, (this.#finalSuppressed.get(key) ?? 0) + 1);
                return;
            }
            const suppressed = this.#finalSuppressed.get(key) ?? 0;
            this.#finalSuppressed.delete(key);
            logger.error({ err: { message, code: code ?? undefined }, attempts, ...(suppressed ? { suppressed } : {}), hint: "glow-kit jobs failed; glow-kit jobs retry --id <job id>" }, JOB_FAILED_FOR_GOOD);
        }
        catch {
        }
    }
    async #runAsShop(data) {
        if (!this.#shopRunner)
            throw new Error("a Shop's job needs compat to run it, and this App has none attached");
        if (data.target.kind !== "global")
            throw new Error("a Shop's job runs a global action");
        return this.#shopRunner(data.shop.shopId, data.target.action, data.params ?? {});
    }
    async shopJob(id, shopId, db = this.#db) {
        if (typeof id !== "string" || !UUID.test(id) || typeof shopId !== "string" || !shopId)
            return null;
        const { rows } = await db.query(`select state, output from ${this.schema}.job where name = $1 and id = $2 and data->'shop'->>'shopId' = $3`, [SHOP_JOB_QUEUE, id, shopId]);
        return rows[0] ?? null;
    }
    async queuedShopJobs(shopId, limit, db = this.#db) {
        const { rows } = await db.query(`select count(*)::int as n from (select 1 from ${this.schema}.job where name = $1 and state in ('created', 'retry') and data->'shop'->>'shopId' = $2 limit $3) waiting`, [SHOP_JOB_QUEUE, shopId, limit]);
        return Number(rows[0]?.n ?? 0);
    }
    kick() {
        if (this.#stopped)
            return Promise.resolve();
        if (this.mode === "inprocess" || this.mode === "worker") {
            this.#wake?.();
            return Promise.resolve();
        }
        if (this.mode !== "tick")
            return Promise.resolve();
        if (this.#kicking) {
            this.#kickAgain = true;
            return this.#kicking;
        }
        const kicking = (async () => {
            try {
                do {
                    this.#kickAgain = false;
                    await this.ready();
                    if (this.#stopped)
                        return;
                    if (this.#inFlight.size < this.#concurrency)
                        await this.#pollOnce();
                } while (this.#kickAgain && !this.#stopped);
            }
            catch (error) {
                const message = logSafeMessage(error, { name: false });
                if (this.#shouldLog(`kick:${message}`))
                    this.#logger.warn({ err: { message, code: errorCode(error) } }, "jobs: could not start jobs on a kick");
            }
        })();
        this.#kicking = kicking.finally(() => (this.#kicking = undefined));
        return this.#kicking;
    }
    async #dispatch(data, ctx) {
        const key = actionKey(data.target);
        const handler = this.#handlers.get(key);
        if (handler)
            return handler(data.params, ctx);
        const api = this.#api;
        if (!api)
            throw new Error(`no handler for ${key}, and no api to call it on`);
        if (data.target.kind === "global")
            return api[data.target.action](data.params);
        const model = api[data.target.model];
        return data.target.id !== undefined ? model[data.target.action](data.target.id, data.params) : model[data.target.action](data.params);
    }
    tick() {
        return (this.#ticking ??= this.#tick().finally(() => (this.#ticking = undefined)));
    }
    async #tick() {
        const started = performance.now();
        const before = { ...this.#counts };
        const boss = await this.ready();
        const fired = this.scheduler.schedules.length ? await this.scheduler.evaluate(this.now()) : [];
        const deadline = started + this.#tickBudgetMs;
        let budgetExhausted = false;
        for (;;) {
            if (performance.now() >= deadline) {
                budgetExhausted = true;
                break;
            }
            const n = this.#inFlight.size < this.#concurrency ? await this.#pollOnce() : 0;
            if (n === 0) {
                if (this.#inFlight.size === 0)
                    break;
                await Promise.race([Promise.race(this.#inFlight), delay(Math.max(0, deadline - performance.now()))]);
            }
        }
        const waited = await Promise.race([Promise.allSettled([...this.#inFlight]).then(() => true), delay(this.#tickWaitMs).then(() => false)]);
        const stillRunning = waited ? 0 : this.#inFlight.size;
        if (stillRunning)
            this.#logger.warn({ stillRunning, waitMs: this.#tickWaitMs }, "tick: answering with jobs still running");
        let supervised = false;
        try {
            await boss.supervise();
            supervised = true;
        }
        catch (error) {
            this.#logger.warn({ err: { message: error.message } }, "tick: supervise failed");
        }
        return {
            ok: true,
            fired,
            started: this.#counts.started - before.started,
            completed: this.#counts.completed - before.completed,
            failed: this.#counts.failed - before.failed,
            budgetExhausted,
            stillRunning,
            supervised,
            durationMs: Math.round(performance.now() - started),
        };
    }
    async freshness(db) {
        try {
            if (this.schedulesOff) {
                if (this.#environment === "production")
                    return { ok: false, error: SCHEDULES_OFF_IN_PRODUCTION, hint: "unset JOBS_SCHEDULES on every production service" };
                return { ok: null, status: "off", hint: "JOBS_SCHEDULES=off: this environment loads no schedules" };
            }
            return await this.scheduler.freshness(this.now(), this.#graceMs, this.#since, db);
        }
        catch (error) {
            const err = error;
            const described = describeError(error);
            if (this.#shouldLog(`freshness:${described.message}`)) {
                this.#logger.error({ err: described }, "/health: scheduleFreshness could not read the schedules");
            }
            if (err?.code === "42P01" || err?.code === "3F000")
                return { ok: false, error: JOBS_SCHEMA_MISSING, hint: "run glow-kit migrate-jobs" };
            return { ok: false, error: isConnectionError(error) ? DB_UNREACHABLE : JOBS_SCHEMA_UNREADABLE };
        }
    }
    failedJobsHealth(db) {
        return failedJobsHealth(db ?? this.#db, this.schema, WEBHOOK_QUEUES, this.now(), (error) => {
            const described = describeError(error);
            if (this.#shouldLog(`failedJobs:${described.message}`))
                this.#logger.error({ err: described }, "/health: failedJobs could not read the jobs table");
        });
    }
    listFailed(q = {}) {
        return listFailed(this.#db, this.schema, WEBHOOK_QUEUES, q);
    }
    async retryFailed(q) {
        checkLimit(q.limit);
        const found = await this.listFailed(q);
        if (q.dryRun || found.jobs.length === 0)
            return { ...found, retried: 0, dryRun: q.dryRun === true };
        const boss = await this.ready();
        const byQueue = new Map();
        for (const j of found.jobs)
            byQueue.set(j.queue, [...(byQueue.get(j.queue) ?? []), j.id]);
        let retried = 0;
        for (const [queue, ids] of byQueue)
            retried += (await boss.retry(queue, ids)).affected;
        return { ...found, retried, dryRun: false };
    }
    async failedJobs(queue, limit = 100) {
        if (!queue.startsWith(KIT_QUEUE_PREFIX))
            throw new TypeError(`jobs: failedJobs reads the Kit's own queues, not ${queue}`);
        const { rows } = await this.#db.query(`select id, data from ${this.schema}.job where name = $1 and state = 'failed' order by created_on limit $2`, [queue, limit]);
        return rows;
    }
    async deleteJob(queue, id) {
        if (!queue.startsWith(KIT_QUEUE_PREFIX))
            throw new TypeError(`jobs: deleteJob is for the Kit's own queues, not ${queue}`);
        const boss = await this.ready();
        await boss.deleteJob(queue, id);
    }
    async stop(graceMs = 8_000) {
        if (this.#stopped)
            return;
        this.#stopped = true;
        this.#running = false;
        clearTimeout(this.#scheduleTimer);
        this.#wake?.();
        await this.#loop?.catch(() => { });
        const settled = (async () => {
            await this.#kicking;
            await Promise.allSettled([...this.#inFlight, ...(this.#ticking ? [this.#ticking] : [])]);
        })();
        await Promise.race([settled, delay(graceMs)]);
        await this.#starting?.catch(() => { });
        await this.#boss.stop({ graceful: false, close: false }).catch(() => { });
    }
}
export function schedulesOffFromEnv(env) {
    const raw = (env.JOBS_SCHEDULES ?? "").trim().toLowerCase() || "on";
    if (raw !== "on" && raw !== "off")
        throw new Error(`JOBS_SCHEDULES=${JSON.stringify(env.JOBS_SCHEDULES)} is not on or off`);
    return raw === "off";
}
function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms).unref());
}
function jobReportContext(job) {
    const data = job.data;
    const action = data?.target ? actionKey(data.target) : job.name;
    const schedule = typeof data?.id === "string" && data.id.startsWith("schedule:") ? data.id.slice("schedule:".length).replace(/:\d{4}-\d{2}-\d{2}T.*$/, "") : undefined;
    const kind = action.startsWith("kit:sync") ? "sync" : action === WEBHOOK_ACTION ? "webhook" : schedule !== undefined ? "schedule" : "job";
    const shopId = data?.shop?.shopId;
    const shopDomain = kind === "sync" && typeof data?.params?.shop === "string" ? data.params.shop : undefined;
    const shop = shopId ? { id: shopId } : shopDomain ? { domain: shopDomain } : undefined;
    return { kind, name: kind === "schedule" ? schedule : action, ...(shop ? { shop } : {}) };
}
