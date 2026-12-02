import type { SnapshotFieldType, TypeSnapshot } from "./snapshot.js";
type TypeRef = {
    kind: string;
    name: string | null;
    ofType?: TypeRef | null;
};
export declare function unwrap(ref: TypeRef): SnapshotFieldType;
export interface IntrospectOptions {
    app: string;
    /** Gadget model names (camelCase). */
    models: string[];
    /** The API key. Passed in by the caller from the environment; never logged or stored. */
    key: string;
    fetchImpl?: typeof fetch;
    now?: Date;
    /** Also record filter/sort inputs and their dependencies (additional read-only queries). */
    includeInputs?: boolean;
}
/** Only the development environment is ever read. */
export declare function developmentEndpoint(app: string): string;
export declare function introspectApp(opts: IntrospectOptions): Promise<TypeSnapshot>;
/**
 * Fill fields that `declared` (model -> field names from the schema files) lists but the snapshot
 * lacks, from a donor snapshot of the same Shopify model. Returns what was filled.
 */
export declare function fillFromDonor(snapshot: TypeSnapshot, donor: TypeSnapshot, declared: Record<string, string[]>): void;
export {};
