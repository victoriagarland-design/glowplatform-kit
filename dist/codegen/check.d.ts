import { type TypeSnapshot } from "./snapshot.js";
import type { ModelIR } from "./types.js";
export interface TypeMismatch {
    model: string;
    field: string;
    emitted: string;
    gadget: string;
}
export interface CheckResult {
    checked: number;
    mismatches: TypeMismatch[];
    /** Fields Gadget serves that the schema file does not declare (not emitted; informational). */
    undeclared: string[];
}
/** Compare every emitted column with the snapshot. Own numbers declared `decimals: 0` are bigint by choice and accepted against Float. */
export declare function checkTypes(models: ModelIR[], snapshot: TypeSnapshot): CheckResult;
export interface SnapshotDiff {
    added: string[];
    removed: string[];
    changed: Array<{
        field: string;
        was: string;
        now: string;
    }>;
}
/** Committed snapshot vs a fresh one: what Gadget changed since. */
export declare function diffSnapshots(committed: TypeSnapshot, live: TypeSnapshot): SnapshotDiff;
