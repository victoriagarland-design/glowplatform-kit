import type { Manifest, PgKind, RelationIR, ScopeRule } from "../codegen/types.js";
export type ManifestModel = Manifest["models"][string];
export type ManifestColumn = ManifestModel["columns"][string];
export interface ColumnMeta extends ManifestColumn {
    /** Drizzle key: the Gadget field name, or `<field>Id` for a belongsTo. */
    key: string;
    pg: PgKind;
}
/** What one name in a select / filter / sort / params object refers to. */
export type FieldRef = {
    kind: "column";
    name: string;
    column: ColumnMeta;
}
/** The belongsTo field itself (`shop`), whose id is stored in `column` (`shopId`). */
 | {
    kind: "belongsTo";
    name: string;
    relation: RelationIR;
    column: ColumnMeta;
} | {
    kind: "hasMany" | "hasOne" | "hasManyThrough";
    name: string;
    relation: RelationIR;
};
export interface ModelMeta {
    name: string;
    table: string;
    /** GraphQL type name, as Gadget spells it: `shopifyProduct` → `ShopifyProduct`. */
    typename: string;
    externalId: boolean;
    /** False when the model has search indexing turned off. */
    searchable: boolean;
    scope: ScopeRule;
    columns: Map<string, ColumnMeta>;
    fields: Map<string, FieldRef>;
    /** DateTime fields, which the client turns into `Date`s. */
    dateTimeFields: string[];
}
export declare class Schema {
    readonly manifest: Manifest;
    readonly models: Map<string, ModelMeta>;
    constructor(manifest: Manifest);
    model(name: string): ModelMeta | undefined;
}
export declare function typenameOf(model: string): string;
/** Gadget field types whose values `search` looks at. */
export declare const TEXT_TYPES: Set<string>;
