import { type Transport } from "./wire.js";
export interface HttpTransportOptions {
    /** Where the Kit serves RPC. Default `/_kit/rpc` on the page's origin. */
    url?: string;
    fetch?: typeof globalThis.fetch;
    /** Headers for each request, e.g. `{ authorization: "Bearer <session token>" }`. */
    headers?: () => Record<string, string> | Promise<Record<string, string>>;
}
export declare function httpTransport(options?: HttpTransportOptions): Transport;
