import pino, { type Logger } from "pino";
import type { HostContext, RequestHeaders } from "../../host/types.js";
export declare function cloudLogger({ appId, release, env }: HostContext, destination?: pino.DestinationStream): Logger;
/**
 * Trace bindings from W3C `traceparent` (preferred) or Google's
 * `X-Cloud-Trace-Context: TRACE_ID/SPAN_ID;o=1` (span id in decimal).
 */
export declare function traceBindings(headers: RequestHeaders, project: string | undefined): Record<string, string | boolean>;
