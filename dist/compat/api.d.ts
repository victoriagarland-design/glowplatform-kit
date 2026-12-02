import { type Principal } from "../tenancy/index.js";
import { type ActionRef } from "./client/facade.js";
import { type Transport } from "./client/wire.js";
import type { Engine } from "./engine.js";
import type { DirectUploadToken } from "./files.js";
export interface EnqueueOptions {
    id?: string;
    startAt?: Date | string;
    onDuplicateID?: "error" | "ignore";
    retries?: number | {
        retryCount?: number;
        backoffFactor?: number;
        initialInterval?: number;
        maxInterval?: number;
        randomizeInterval?: boolean;
    };
    queue?: string | {
        name: string;
        maxConcurrency?: number;
    };
    priority?: string;
}
/** The background-action seam (#8 builds the queue behind it). */
export type EnqueueHook = (target: ActionRef & {
    id?: string;
}, params: Record<string, unknown>, options: EnqueueOptions) => Promise<{
    id: string;
}>;
export interface BackendApiOptions {
    enqueue?: EnqueueHook;
    issueDirectUploadToken?: (principal: Principal) => Promise<DirectUploadToken>;
}
/** Engine calls in process, as `principal`, with the wire's failure shape. */
export declare function inProcessTransport(engine: Engine, principal?: Principal): Transport;
export declare function createBackendApi(engine: Engine, options?: BackendApiOptions): Record<string, any>;
