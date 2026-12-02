import { type FindArgs, type GadgetRecord, type GadgetRecordList } from "../compat/client/index.js";
export interface ReadOptions extends Omit<FindArgs, "live"> {
    /** Poll for changes (the Kit polls where Gadget pushes over a websocket). */
    live?: boolean;
    /** Send nothing until false. */
    pause?: boolean;
    /** Accepted for Gadget source compatibility, ignored. */
    requestPolicy?: string;
}
export interface ReadResult<T> {
    data: T | undefined;
    fetching: boolean;
    error: Error | undefined;
    /** True while a refetch is running over data already on screen. */
    stale: boolean;
}
export type Refetch = (context?: unknown) => void;
type Manager = Record<string, any>;
/** After a failed live poll the wait doubles each time, up to this. */
export declare const LIVE_MAX_BACKOFF_MS = 30000;
/** Records matching `filter`/`search`, in `sort` order: a GadgetRecordList. */
export declare function useFindMany<T extends GadgetRecordList<GadgetRecord> = GadgetRecordList<any>>(manager: Manager, options?: ReadOptions): [ReadResult<T>, Refetch];
/** The first record matching `filter`/`sort`, or `null` when none does (no error, as Gadget's). */
export declare function useFindFirst<T = GadgetRecord<any> | null>(manager: Manager, options?: ReadOptions): [ReadResult<T>, Refetch];
/** One record by id. A missing record is `error` (GGT_RECORD_NOT_FOUND). */
export declare function useFindOne<T = GadgetRecord<any>>(manager: Manager, id: string | number, options?: ReadOptions): [ReadResult<T>, Refetch];
/** Like useFindFirst. Kept so ported code reads the same. */
export declare function useMaybeFindFirst<T = GadgetRecord<any> | null>(manager: Manager, options?: ReadOptions): [ReadResult<T>, Refetch];
/** One record by id, or `null` when there is none (no error). */
export declare function useMaybeFindOne<T = GadgetRecord<any> | null>(manager: Manager, id: string | number, options?: ReadOptions): [ReadResult<T>, Refetch];
export {};
