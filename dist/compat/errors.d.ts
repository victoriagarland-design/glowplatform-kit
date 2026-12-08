import { type FailureBody, type ValidationError } from "./client/errors.js";
export declare class KitApiError extends Error {
    readonly status: number;
    readonly body: FailureBody;
    constructor(status: number, body: FailureBody);
}
/**
 * graphql-js's `inspect` (graphql 16, jsutils/inspect), which Gadget's
 * variable-coercion messages print values with: a port, since graphql keeps it
 * internal (jsutils) and the port also reports what it printed. Its bounds
 * matter beyond the wording: a value nested past INSPECT_MAX_DEPTH is printed
 * as `[Object]`, not quoted. Each string it prints (a string value, or what a
 * `toJSON` returns as a string) is pushed onto `printed` when one is given.
 */
export declare function inspect(value: unknown, printed?: string[]): string;
/**
 * `JSON.stringify(value)`, pushing each string it prints onto `printed` (after
 * any `toJSON`): for a message that quotes a value in full rather than through
 * inspect().
 */
export declare function stringifyQuoting(value: unknown, printed: string[]): string;
export declare const errors: {
    pageSizeTooBig: (n: number, cursor: "first" | "last") => KitApiError;
    pageSizeNegative: (n: number, cursor: "first" | "last") => KitApiError;
    /** Gadget's wording quotes the value (golden: errors.invalidId--findOne-non-numeric-id), so the error carries it as QUOTED_VALUES for the log sinks to replace. */
    invalidId: (value: unknown, variable?: string) => KitApiError;
    /** Unknown (or unfilterable) field in a filter, or unknown sort field: GraphQL variable coercion. */
    invalidVariable: (variable: "filter" | "sort", value: unknown, field: string, type: string) => KitApiError;
    /**
     * A filter operator the field type does not have, or a value of the wrong
     * shape. `detailPrints`: the strings `detail` prints of the value, when it
     * prints any (stringifyQuoting collects them).
     */
    invalidVariableValue: (variable: "filter" | "sort", value: unknown, detail: string, detailPrints?: readonly string[]) => KitApiError;
    unknownSelectField: (field: string, typename: string) => KitApiError;
    unsupportedSearch: (model: string) => KitApiError;
    /**
     * Gadget answers a garbage cursor with an uncoded 500; the Kit answers 400
     * (README, known differences) with the same uncoded shape.
     */
    invalidCursor: (cursor: unknown) => KitApiError;
    /** `first` / `last` that is not an integer: Gadget's wording quotes the value (JSON), so the error carries it as QUOTED_VALUES. */
    nonIntegerPageSize: (value: unknown) => KitApiError;
    /** The Kit's own wording: prints the kind of the value, never the value. */
    selectNotObject: (select: unknown) => KitApiError;
    permissionDenied: (role: string, verb: string, model: string) => KitApiError;
    /** A Shop session writing the shopifyShop fields compat keeps for the backend (write.ts shopProtectedKeys). */
    shopFieldsProtected: (role: string, verb: string, fields: string[]) => KitApiError;
    permissionDeniedGlobalAction: (role: string, action: string) => KitApiError;
    invalidApiKey: () => KitApiError;
    unknownModel: (model: string) => KitApiError;
    unknownAction: (model: string | null, action: string) => KitApiError;
    badRequest: (message: string) => KitApiError;
    /** A record an action was asked to act on that does not exist (or is another Shop's). */
    recordNotFound: (model: string, id: string) => KitApiError;
    invalidRecord: (model: string, validationErrors: ValidationError[]) => KitApiError;
    /** An action that threw: Gadget reports it inside the mutation result as a GadgetOperationError. */
    actionFailed: (message: string, code?: string, statusCode?: number) => KitApiError;
    transactionTooLong: (ms: number, limitMs: number) => KitApiError;
    /** An api.internal write outside an action's transaction that ran past its bound (8 s unless the Runner was given another). */
    writeTooLong: (ms: number, limitMs: number) => KitApiError;
    /**
     * A bare statement (Runner.query with no transaction around it) that ran past its bound: maxTransactionMs plus the
     * server backstop, 10 s unless the Runner was given another (glow-kit#261).
     */
    statementTooLong: (ms: number, limitMs: number) => KitApiError;
    /** A read (outside an action) that ran past its bound (8 s unless the Runner was given another). */
    readTooLong: (ms: number, limitMs: number) => KitApiError;
    actionTimeout: (ms: number) => KitApiError;
    /**
     * The database connection was lost under a statement (glow-platform#120, item 7): Postgres terminated the backend
     * (57P01-57P03), a connection exception (class 08), or the socket closed. `reason` names which, and never quotes the
     * driver's message: a connect error carries the database's address.
     */
    databaseUnavailable: (reason: string) => KitApiError;
    /**
     * A statement the database refused for a reason the Kit does not map (glow-kit#308). The browser gets this, never
     * Postgres's own text, which names tables and columns and shows the query's shape; the detail goes to the log.
     */
    databaseFailed: () => KitApiError;
    /** A Shop's request that found the Shop's share of the database pool busy (shop-slots.ts). */
    shopBusy: (detail: string) => KitApiError;
};
/**
 * What lost the database connection, when that is what `error` is: the SQLSTATE, the socket code, or
 * "connection closed". Undefined for anything else, and for any error the database layer did not raise
 * (`FROM_DATABASE`, src/db/database.ts).
 */
export declare function connectionLost(error: unknown): string | undefined;
/**
 * asKitError for a reply to the browser (glow-kit#308): an error whose message is the database's own text
 * (DATABASE_TEXT: raised by the database and not mapped, directly or through the in-process api of an action)
 * becomes the generic databaseFailed. The caller logs `error` itself, so the detail is kept. The App's own server
 * code keeps the full text through asKitError: it is not a browser.
 */
export declare function asBrowserError(error: unknown): KitApiError;
export declare function asKitError(error: unknown): KitApiError;
