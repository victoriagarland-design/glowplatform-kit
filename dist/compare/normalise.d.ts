import type { Manifest } from "../codegen/types.js";
/** JSON with object keys sorted at every depth: equal values, equal text. */
export declare function canonical(v: unknown): string;
/** What the details file shows instead of a value: 12 hex of a keyed hash, or `null`. */
export type Hasher = (v: unknown) => string;
/** A Hasher under a fresh random key (one per run): `null` for null, else the first 12 hex of HMAC-SHA256(key, canonical JSON). */
export declare function makeHasher(key?: Buffer): Hasher;
/** One field's value by its Gadget type. Anything that does not read as its type is kept as it came (and then differs). */
export declare function normaliseValue(gadgetType: string, v: unknown): unknown;
/**
 * A record (either side's) as `path -> normalised value`, by the read's
 * `select`. Fields the record does not carry read as null, so a field one
 * side leaves out differs from a value the other has.
 */
export declare function flattenRecord(manifest: Manifest, model: string, select: unknown, record: unknown, prefix?: string): Map<string, unknown>;
export interface FieldDiff {
    field: string;
    gadget: string;
    platform: string;
}
/** The fields whose normalised values differ, with each side's hash. */
export declare function diffFlat(gadget: Map<string, unknown>, platform: Map<string, unknown>, hash: Hasher): FieldDiff[];
