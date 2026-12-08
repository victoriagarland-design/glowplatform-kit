/**
 * The values a server error's message quotes because Gadget's wording does
 * (an invalid id). Non-enumerable, so it never travels or prints; the Kit's
 * log redaction (app/request-log.ts) replaces each with its kind and length.
 * Symbol.for, so server and browser code agree without importing each other.
 */
export declare const QUOTED_VALUES: symbol;
/**
 * Marks an error, or a failure body, whose message is the database's own text (glow-kit#308): a statement Postgres
 * refused for a reason the Kit does not map. Non-enumerable, so it never travels; it rides with QUOTED_VALUES across
 * the in-process api, so an action that lets such an error escape, or a Shop's background job that fails on one,
 * is still recognised where the reply is made for the browser (asBrowserError, the Shop job runner).
 */
export declare const DATABASE_TEXT: symbol;
/** Whether `value` carries DATABASE_TEXT. */
export declare function isDatabaseText(value: unknown): boolean;
/** Copy `from`'s QUOTED_VALUES (when it has any) and its DATABASE_TEXT mark onto `to`, and return `to`. */
export declare function carryQuotedValues<T>(from: unknown, to: T): T;
/** One error as it travels on the wire (`/_kit/rpc`) and as `graphQLErrors[i]` exposes it. */
export interface WireError {
    message: string;
    extensions: {
        statusCode?: number;
        code?: string;
        fromSandbox: false;
        [key: string]: unknown;
    };
}
/** One entry of `CombinedError.graphQLErrors`, as urql's GraphQLError exposes it. */
export declare class KitGraphQLError extends Error {
    name: string;
    readonly extensions: WireError["extensions"];
    readonly path: readonly string[] | undefined;
    constructor(wire: WireError, path?: readonly string[]);
}
/** urql's CombinedError: what every GraphQL-level failure looks like to App code. */
export declare class CombinedError extends Error {
    name: string;
    readonly graphQLErrors: KitGraphQLError[];
    readonly networkError: Error | undefined;
    readonly response: unknown;
    constructor(input: {
        graphQLErrors?: WireError[];
        networkError?: Error;
        response?: unknown;
    });
}
/** Base for the client-raised errors that carry a `code` (Gadget's GadgetError family). */
export declare class GadgetClientError extends Error {
    readonly code: string;
    readonly statusCode: number;
    readonly causedByClient: boolean;
    constructor(message: string, code: string, statusCode: number, causedByClient: boolean);
}
/** findOne / findFirst / findById with nothing to return. Raised by the client, not the server. */
export declare class GadgetNotFoundError extends GadgetClientError {
    name: string;
    constructor(dataPath: string);
}
/** An action whose result says `success: false` with one error (Gadget's GadgetOperationError). */
export declare class GadgetOperationError extends GadgetClientError {
    name: string;
    constructor(message: string, code: string, statusCode?: number);
}
export interface ValidationError {
    apiIdentifier: string;
    message: string;
}
/** A save refused by a validation (GGT_INVALID_RECORD), with Gadget's `validationErrors` list. */
export declare class InvalidRecordError extends GadgetClientError {
    name: string;
    readonly validationErrors: ValidationError[];
    readonly modelApiIdentifier: string | undefined;
    readonly record: unknown;
    constructor(message: string, validationErrors: ValidationError[], modelApiIdentifier?: string, record?: unknown);
}
/**
 * How the Kit's server reports a failure before it reaches a client: HTTP
 * status plus the wire errors. Both transports (in-process and `/_kit/rpc`)
 * turn it into the client-side error the Gadget client would throw.
 */
export interface FailureBody {
    errors: WireError[];
    /** Set for action failures that Gadget reports inside a successful result. */
    kind?: "graphql" | "operation" | "invalidRecord";
    validationErrors?: ValidationError[];
    model?: string;
}
/** Turn a failure body into the error the Gadget JS client throws. */
export declare function clientErrorOf(body: FailureBody): Error;
