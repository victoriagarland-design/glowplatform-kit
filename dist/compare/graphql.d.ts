import { type ReadCall } from "./cases.js";
export interface BuiltRead {
    /** The root field with its arguments and selection, without an alias. */
    field: string;
    /** Variable definitions (`$first: Int`). */
    varDefs: string[];
    variables: Record<string, unknown>;
    /** connection: a list read (findMany / findFirst); record: findOne. */
    shape: "connection" | "record";
    /** The root field's name (`shopifyProducts`, `shopifyProduct`). */
    name: string;
}
/** A `select` object as a GraphQL selection set's contents. */
export declare function selectionOf(select: unknown, typename: boolean): string;
/** One read as its root field, with `prefix` (when set) on every variable name. */
export declare function buildRead(call: ReadCall, prefix?: string): BuiltRead;
/** The document the Gadget JS client sends for one call (as the golden recordings hold it). */
export declare function documentOf(call: ReadCall): {
    query: string;
    variables: Record<string, unknown>;
    operationName: string;
};
/** Several reads in one query document, each under its alias (`c0`, `r1`), variables prefixed with it. */
export declare function batchDocument(items: Array<{
    alias: string;
    call: ReadCall;
}>, name?: string): {
    query: string;
    variables: Record<string, unknown>;
    built: Map<string, BuiltRead>;
};
/**
 * The same call with the Shop's rows only, for Gadget: the key is not a Shop,
 * so compare asks for one Shop's rows with an explicit filter (`shop: { equals }`
 * on a Shop-scoped model, `id: { equals }` on the Shop model itself), ANDed with
 * the call's own filter. findOne is left as it is: its id is already the Shop's.
 */
export declare function forShop(call: ReadCall, shopFilter: Record<string, unknown> | null): ReadCall;
