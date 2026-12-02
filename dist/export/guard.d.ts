export declare class RefusedError extends Error {
    name: string;
}
/**
 * The origin of one environment of a Gadget App: `https://<app>--development.gadget.app`,
 * production's bare `https://<app>.gadget.app`, or `https://<app>--<env>.gadget.app`.
 * The same hosts as gadgetEndpoint (gadget.ts) minus `/api/graphql`; a test holds the two together.
 */
export declare function gadgetOrigin(app: string, environment?: string): string;
export declare function developmentOrigin(app: string): string;
/** Parse a GraphQL document and require every operation in it to be a query, and operationName (if given) to name one. */
export declare function assertReadOnlyDocument(query: unknown, operationName?: unknown): void;
/** Check a request before it is sent: origin, method, and every operation in the body. */
export declare function assertReadOnlyRequest(url: string, init: RequestInit, origin: string): void;
/** fetch, but only for read-only requests to `origin`, and never following a redirect. */
export declare function makeGuardedFetch(origin: string, doFetch?: typeof fetch): (url: string, init?: RequestInit) => Promise<Response>;
/** Only the generated client's readers may be called. */
export declare function assertReaderMethod(method: unknown): asserts method is string;
