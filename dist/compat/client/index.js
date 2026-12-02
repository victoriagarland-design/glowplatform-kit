import { createClient } from "./facade.js";
import { clientErrorOf } from "./errors.js";
import { httpTransport } from "./http.js";
import { browserEnqueue } from "./enqueue.js";
export { createClient, pluralOf, ACTION_REF, LIVE_INTERVAL_MS } from "./facade.js";
export { httpTransport } from "./http.js";
export { browserEnqueue, ENQUEUE_POLL_RETRIES, ENQUEUE_POLL_RETRY_PAUSE_MS } from "./enqueue.js";
export { GadgetRecord, GadgetRecordList, isGadgetRecord } from "./records.js";
export { CombinedError, GadgetClientError, GadgetNotFoundError, GadgetOperationError, InvalidRecordError, KitGraphQLError, clientErrorOf, } from "./errors.js";
export { RPC_PATH, FIELD_ARGS, FIELD_ARGS_KEY, JOB_RESULT_MAX_WAIT_MS, BROWSER_ENQUEUE_MAX_RETRIES, encodeSelect, hydrate } from "./wire.js";
export function createBrowserApi(options = {}) {
    const transport = httpTransport(options);
    const getDirectUploadToken = async () => {
        const res = await transport.send({ op: "directUploadToken" });
        if (!res.ok)
            throw clientErrorOf(res.body);
        return res.body.data;
    };
    const api = createClient(transport, {
        liveIntervalMs: options.liveIntervalMs,
        extra: {
            $args: Symbol.for("gadget/fieldArgs"),
            internal: undefined,
            getDirectUploadToken,
            enqueue: browserEnqueue(transport, options.enqueuePolling),
        },
    });
    return api;
}
