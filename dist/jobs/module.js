import { capture, reportingOn } from "../report/reporter.js";
export const TICK_PATH = "/_kit/jobs/tick";
export function jobsModule(jobs) {
    return {
        name: "jobs",
        register(kit) {
            jobs.attachApi(kit.api);
            kit.health.register("failedJobs", (ctx) => jobs.failedJobsHealth(ctx?.db));
            if (jobs.scheduler.schedules.length || jobs.schedulesOff)
                kit.health.register("scheduleFreshness", (ctx) => jobs.freshness(ctx?.db));
            if (jobs.mode === "tick") {
                kit.fastify.post(TICK_PATH, { logLevel: "warn" }, async (request, reply) => {
                    const auth = await kit.verifyServiceRequest("tick", request.headers);
                    if (!auth.ok) {
                        request.log.warn({ reason: auth.reason }, auth.unavailable ? "tick not checked: the caller's keys are unavailable" : "tick refused");
                        if (auth.unavailable)
                            return reply.code(503).send({ ok: false, error: "unavailable" });
                        return reply.code(401).send({ ok: false, error: "unauthorized" });
                    }
                    try {
                        const result = await jobs.tick();
                        await kit.db.warmPool?.();
                        request.log.info({ tick: result, principal: auth.principal }, "tick");
                        return reply.header("cache-control", "no-store").send(result);
                    }
                    catch (error) {
                        request.log.error({ err: error }, "tick failed");
                        if (reportingOn())
                            capture(error, { kind: "schedule", name: "tick" });
                        return reply.code(503).send({ ok: false, error: error.message });
                    }
                });
            }
            kit.fastify.addHook("onReady", async () => jobs.start());
            kit.onClose(() => jobs.stop());
        },
    };
}
