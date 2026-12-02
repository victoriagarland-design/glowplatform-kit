import type { PgKind } from "./types.js";
export interface SnapshotFieldType {
    /** The GraphQL type name with list/non-null wrappers removed: String, Float, JSON, RecordState, ShopifyShop, ... */
    type: string;
    kind: "SCALAR" | "ENUM" | "OBJECT" | "OTHER";
    list?: true;
    nonNull?: true;
    /** Gadget serves enums as scalars named ...Enum, whose values introspection cannot list. Shopify enums get no CHECK anyway: Shopify adds values. */
    enumValues?: string[];
}
export interface TypeSnapshot {
    app: string;
    environment: "development";
    /** ISO date the introspection ran. */
    introspectedAt: string;
    /**
     * Fields the App's schema file declares but its development environment lacks (a stale
     * environment), typed from another App's snapshot of the same Shopify model. Re-introspect
     * after refreshing the environment, and this goes away.
     */
    filledFrom?: {
        app: string;
        introspectedAt: string;
        fields: Record<string, string[]>;
    };
    /** Gadget model name (camelCase, as in api/models) to field name to type. */
    models: Record<string, Record<string, SnapshotFieldType>>;
    /** Exact input wrappers and enum values, including the transitive filter/sort dependencies. */
    inputTypes?: Record<string, {
        kind: "INPUT_OBJECT";
        fields: Record<string, string>;
    } | {
        kind: "ENUM";
        values: string[];
    } | {
        kind: "SCALAR";
    }>;
}
export declare class SnapshotError extends Error {
}
export interface MappedType {
    pg: PgKind;
    gadgetType: string;
    enumValues?: string[];
    notNull?: boolean;
}
/**
 * Snapshot type to storage. Returns undefined for a relationship (OBJECT):
 * the caller decides between belongsTo, hasOne and hasMany.
 */
export declare function mapScalarType(ft: SnapshotFieldType, where: string): MappedType | undefined;
export declare function upperFirstName(name: string): string;
/** `ShopifyOrderLineItemConnection` -> `shopifyOrderLineItem`. */
export declare function modelOfType(type: string): string;
