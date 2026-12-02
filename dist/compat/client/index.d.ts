import { type ClientOptions } from "./facade.js";
import { type HttpTransportOptions } from "./http.js";
import { type EnqueuePolling } from "./enqueue.js";
export { createClient, pluralOf, ACTION_REF, LIVE_INTERVAL_MS } from "./facade.js";
export type { ActionRef, ClientOptions } from "./facade.js";
export { httpTransport } from "./http.js";
export { browserEnqueue, ENQUEUE_POLL_RETRIES, ENQUEUE_POLL_RETRY_PAUSE_MS } from "./enqueue.js";
export type { BackgroundActionHandle, BrowserEnqueueOptions, EnqueuePolling } from "./enqueue.js";
export type { HttpTransportOptions } from "./http.js";
export { GadgetRecord, GadgetRecordList, isGadgetRecord } from "./records.js";
export { CombinedError, GadgetClientError, GadgetNotFoundError, GadgetOperationError, InvalidRecordError, KitGraphQLError, clientErrorOf, } from "./errors.js";
export type { FailureBody, ValidationError, WireError } from "./errors.js";
export { RPC_PATH, FIELD_ARGS, FIELD_ARGS_KEY, JOB_RESULT_MAX_WAIT_MS, BROWSER_ENQUEUE_MAX_RETRIES, encodeSelect, hydrate } from "./wire.js";
export type { FindArgs, Hydrations, JobResult, JobStatus, PageInfo, RpcRequest, RpcResult, RpcSuccess, Transport } from "./wire.js";
/**
 * The browser api: `createClient` over `/_kit/rpc`, with `$args` like Gadget's
 * client, and `api.enqueue(api.<globalAction>, params, { retries })` for an
 * action that runs longer than a request may (enqueue.ts).
 */
export declare function createBrowserApi(options?: HttpTransportOptions & Omit<ClientOptions, "internal" | "extra"> & {
    enqueuePolling?: EnqueuePolling;
}): Record<string, any>;
