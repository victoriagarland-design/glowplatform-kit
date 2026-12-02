import type { FailureBody } from "./errors.js";
export declare const RPC_PATH = "/_kit/rpc";
/** The Gadget client's field-arguments symbol (`api.$args`). */
export declare const FIELD_ARGS: unique symbol;
/** How FIELD_ARGS is spelled in JSON. */
export declare const FIELD_ARGS_KEY = "$args";
export type FindArgs = {
    select?: Record<string | symbol, unknown>;
    filter?: unknown;
    sort?: unknown;
    search?: string;
    first?: number;
    last?: number;
    after?: string;
    before?: string;
    live?: boolean;
    [key: string]: unknown;
};
export type RpcRequest = {
    op: "findMany";
    model: string;
    args?: FindArgs;
    internal?: true;
} | {
    op: "findOne";
    model: string;
    id: string;
    args?: FindArgs;
    internal?: true;
} | {
    op: "findFirst";
    model: string;
    args?: FindArgs;
    internal?: true;
} | {
    op: "action";
    model: string;
    action: string;
    id?: string;
    params?: Record<string, unknown>;
    select?: Record<string, unknown>;
    internal?: true;
} | {
    op: "bulkAction";
    model: string;
    action: string;
    inputs: Array<{
        id?: string;
        params?: Record<string, unknown>;
    }>;
    internal?: true;
}
/** `api.internal.<model>.deleteMany({ filter, search })`: backend only (`/_kit/rpc` has no such op). */
 | {
    op: "deleteMany";
    model: string;
    args?: {
        filter?: unknown;
        search?: unknown;
    };
    internal?: true;
} | {
    op: "globalAction";
    action: string;
    params?: Record<string, unknown>;
}
/** Browser `api.enqueue(api.<globalAction>, params, { retries })`: a background job run as the caller's Shop. */
 | {
    op: "enqueue";
    action: string;
    params?: Record<string, unknown>;
    options?: {
        retries?: number;
    };
}
/** The state of a job the caller's Shop enqueued, waiting up to `waitMs` (capped at 25 s) for it to finish. */
 | {
    op: "jobResult";
    id: string;
    waitMs?: number;
}
/** `api.getDirectUploadToken()`: a signed PUT URL for one staged upload. */
 | {
    op: "directUploadToken";
};
/**
 * `internal: true` marks a backend-only `api.internal.*` call (unscoped, and
 * writes skip the model's actions). `/_kit/rpc` refuses any request that
 * carries it: only the in-process transport can send one.
 */
export type RpcOp = RpcRequest["op"];
export interface PageInfo {
    hasNextPage: boolean;
    hasPreviousPage: boolean;
    startCursor: string | null;
    endCursor: string | null;
}
export type Hydrations = Record<string, "DateTime">;
export type RpcSuccess = {
    data: unknown;
    hydrations?: Hydrations;
};
/** `jobResult`'s statuses: pg-boss's created and retry read as queued, active as running, completed as succeeded, failed and cancelled as failed. */
export type JobStatus = "queued" | "running" | "succeeded" | "failed";
/** `jobResult`'s `data`. `result` (succeeded) is the `globalAction` op's body; `error` (failed) its FailureBody. */
export interface JobResult {
    id: string;
    status: JobStatus;
    result?: RpcSuccess;
    error?: FailureBody;
}
/** The longest `waitMs` a `jobResult` request holds for, well inside a proxy's 100 s cut. */
export declare const JOB_RESULT_MAX_WAIT_MS = 25000;
/** The retries a browser enqueue may ask for, at most. */
export declare const BROWSER_ENQUEUE_MAX_RETRIES = 10;
export type RpcResult = {
    ok: true;
    status: 200;
    body: RpcSuccess;
} | {
    ok: false;
    status: number;
    body: FailureBody;
};
/** Anything that can carry an RpcRequest to a Kit server and bring back its answer. */
export interface Transport {
    send(request: RpcRequest): Promise<RpcResult>;
}
/** Replace FIELD_ARGS keys with "$args" so a select survives JSON. */
export declare function encodeSelect(select: unknown): unknown;
/** Turn the root model's DateTime fields into Dates (Gadget hydrates the root record's own fields only). */
export declare function hydrate<T extends Record<string, unknown> | null>(record: T, hydrations: Hydrations | undefined): T;
/** JSON-safe copy of a value, as it would look after crossing the wire (Dates become ISO strings). */
export declare function overTheWire<T>(value: T): T;
