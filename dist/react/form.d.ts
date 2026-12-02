import { type UseFormProps, type UseFormReturn } from "react-hook-form";
import { type ActionResult } from "./action.js";
export interface UseActionFormOptions extends UseFormProps<any> {
    /** Load this record into the form (model actions). */
    findBy?: string | number;
    /** Hold the `findBy` load back until false. */
    pause?: boolean;
    /** Fields to load and return. */
    select?: Record<string | symbol, unknown>;
    /** Only these field names are sent. */
    send?: string[] | (() => string[]);
    onSubmit?: () => void;
    onSuccess?: (data: any) => void;
    onError?: (error: Error) => void;
}
export interface UseActionFormResult extends UseFormReturn<any> {
    /** Validates, runs the action. Resolves with its result; never throws. Usable as `onSubmit={submit}`. */
    submit: (event?: {
        preventDefault?: () => void;
    } | unknown) => Promise<ActionResult<any> | undefined>;
    /** The record load's error, else the last run's. */
    error: Error | null;
    /** The last run's result data. */
    actionData: any;
    /** False until `findBy`'s record is loaded. */
    isReady: boolean;
}
export declare function useActionForm(action: any, options?: UseActionFormOptions): UseActionFormResult;
