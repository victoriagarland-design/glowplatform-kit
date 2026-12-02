import { type ActionRef } from "../compat/client/index.js";
export interface ActionResult<T> {
    data: T | null;
    fetching: boolean;
    error: Error | undefined;
    stale: boolean;
}
export interface UseActionOptions {
    /** Fields to return from the action (Gadget's `select`). */
    select?: Record<string | symbol, unknown>;
}
export type Run<T> = (variables?: Record<string, any>, context?: unknown) => Promise<ActionResult<T>>;
/** `{ id, ...params }` (flat, or params under the model's key) → the client's `(id, params)`. */
export declare function splitVariables(ref: ActionRef, variables: Record<string, any> | undefined): {
    id: string | undefined;
    params: Record<string, unknown>;
};
/** A model action: `useAction(api.csvUpload.update)`. */
export declare function useAction<T = any>(action: any, options?: UseActionOptions): [ActionResult<T>, Run<T>];
/** A global action: `useGlobalAction(api.rollbackPrices)`. */
export declare function useGlobalAction<T = any>(action: any): [ActionResult<T>, Run<T>];
