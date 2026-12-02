export const BODY_BUDGET_BYTES = 64 * 1024 * 1024;
export const BODY_BUDGET_RETRY_AFTER_SECONDS = 1;
const FASTIFY_DEFAULT_BODY_LIMIT = 1024 * 1024;
export function bodyCost(request) {
    const limit = request.routeOptions?.bodyLimit ?? FASTIFY_DEFAULT_BODY_LIMIT;
    const header = request.headers["content-length"];
    if (request.headers["transfer-encoding"] !== undefined)
        return limit;
    if (header === undefined)
        return 0;
    const length = Number(header);
    if (!Number.isSafeInteger(length) || length <= 0)
        return 0;
    return length > limit ? 0 : length;
}
function closed(request, reply) {
    return reply.raw.destroyed || reply.raw.writableFinished || request.raw.destroyed || request.raw.socket?.destroyed === true;
}
export function installBodyBudget(fastify, budgetBytes = BODY_BUDGET_BYTES) {
    let held = 0;
    fastify.addHook("preParsing", async (request, reply, payload) => {
        const cost = bodyCost(request);
        if (cost === 0)
            return payload;
        if (closed(request, reply))
            return payload;
        if (held + cost > budgetBytes) {
            request.log.warn({ bodyBudget: { heldBytes: held, wantBytes: cost, budgetBytes } }, "request refused: the body budget is full");
            await reply
                .code(503)
                .header("retry-after", String(BODY_BUDGET_RETRY_AFTER_SECONDS))
                .header("cache-control", "no-store")
                .send({ error: "busy", message: "The App is reading too many request bodies right now; try again shortly." });
            return payload;
        }
        held += cost;
        let released = false;
        reply.raw.once("close", () => {
            if (released)
                return;
            released = true;
            held -= cost;
        });
        return payload;
    });
    return { held: () => held };
}
