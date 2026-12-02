export type Status = "handled" | "unsupported";
export interface FieldTypeInfo {
    status: Status;
    /** What the field becomes. */
    storage: string;
    note: string;
}
/** Keys are Gadget `type` values. */
export declare const FIELD_TYPES: Record<string, FieldTypeInfo>;
/** Fields named in a Shopify model's `shopify.fields`: their types are not in the schema file. */
export declare const SHOPIFY_MANAGED = "shopify-managed";
export declare function isKnownFieldType(type: string): boolean;
