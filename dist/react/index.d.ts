import type { ReactNode } from "react";
export { useFindMany, useFindFirst, useFindOne, useMaybeFindFirst, useMaybeFindOne } from "./read.js";
export type { ReadOptions, ReadResult, Refetch } from "./read.js";
export { useAction, useGlobalAction, splitVariables } from "./action.js";
export type { ActionResult, Run, UseActionOptions } from "./action.js";
export { useActionForm } from "./form.js";
export type { UseActionFormOptions, UseActionFormResult } from "./form.js";
export * from "react-hook-form";
export declare function Provider({ children }: {
    children?: ReactNode;
    [prop: string]: unknown;
}): ReactNode;
