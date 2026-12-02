import { type Transport } from "./wire.js";
export declare const ACTION_REF: unique symbol;
/** On a model manager: its `liveIntervalMs` (default 2000), which the React hooks poll `live: true` reads at. */
export declare const LIVE_INTERVAL_MS: unique symbol;
/** What `api.enqueue(action, …)` learns from the function it is handed. */
export type ActionRef = {
    kind: "global";
    action: string;
}
/** `manager` (not enumerable) is the model's `api.<model>`, which #7's `useActionForm({ findBy })` reads the record through. */
 | {
    kind: "model";
    model: string;
    action: string;
    manager?: Record<string, any>;
};
export interface ClientOptions {
    /** `live: true` reads poll at this interval (ms). Default 2000. Gadget pushes over a websocket; the Kit polls (README). */
    liveIntervalMs?: number;
    /** Mark requests as `api.internal` (backend only). */
    internal?: boolean;
    /** Extra top-level members (`enqueue`, `internal`, `getDirectUploadToken`, ...), checked before models. */
    extra?: Record<string | symbol, unknown>;
}
/** The plural Gadget uses in query names and in findFirst's not-found message. */
export declare function pluralOf(model: string): string;
export declare function createClient(transport: Transport, options?: ClientOptions): Record<string, any>;
