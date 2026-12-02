import { ACTION_REF } from "./facade.js";
import { clientErrorOf, CombinedError } from "./errors.js";
import { JOB_RESULT_MAX_WAIT_MS } from "./wire.js";
export const ENQUEUE_POLL_RETRIES = 4;
export const ENQUEUE_POLL_RETRY_PAUSE_MS = 1_000;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const LOST = { errors: [{ message: "GGT_UNKNOWN: the background action failed", extensions: { statusCode: 500, code: "GGT_UNKNOWN", fromSandbox: false } }], kind: "operation" };
function transient(error) {
    return error instanceof CombinedError && error.networkError !== undefined;
}
export function browserEnqueue(transport, polling = {}) {
    const waitMs = polling.waitMs ?? JOB_RESULT_MAX_WAIT_MS;
    const retries = polling.retries ?? ENQUEUE_POLL_RETRIES;
    const pauseMs = polling.retryPauseMs ?? ENQUEUE_POLL_RETRY_PAUSE_MS;
    const wait = async (id) => {
        let failures = 0;
        for (;;) {
            let res;
            try {
                res = await transport.send({ op: "jobResult", id, waitMs });
            }
            catch (error) {
                if (!transient(error) || ++failures > retries)
                    throw error;
                await sleep(pauseMs);
                continue;
            }
            if (!res.ok) {
                if (res.status >= 500 && ++failures <= retries) {
                    await sleep(pauseMs);
                    continue;
                }
                throw clientErrorOf(res.body);
            }
            failures = 0;
            const answer = res.body.data;
            if (answer.status === "succeeded")
                return answer.result?.data ?? null;
            if (answer.status === "failed")
                throw clientErrorOf(answer.error ?? LOST);
        }
    };
    return async (action, params, options) => {
        const ref = action?.[ACTION_REF];
        if (!ref)
            throw new Error("api.enqueue() takes an action from api, e.g. api.enqueue(api.bulkUpdatePrices, { ids })");
        if (ref.kind !== "global")
            throw new Error(`api.enqueue() from the browser runs global actions only; call api.${ref.model}.${ref.action}() directly`);
        const res = await transport.send({ op: "enqueue", action: ref.action, params: params ?? {}, ...(options !== undefined ? { options } : {}) });
        if (!res.ok)
            throw clientErrorOf(res.body);
        const { id } = res.body.data;
        let pending;
        return {
            id,
            result: () => (pending ??= wait(id).catch((error) => {
                pending = undefined;
                throw error;
            })),
        };
    };
}
