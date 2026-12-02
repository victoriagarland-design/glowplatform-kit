export { KIT_SCHEMA_LOCK } from "../db/kit-schema.js";
export interface KitSchema {
    /** The module's export name for `sql` (for example `GDPR_SCHEMA_SQL`). */
    readonly name: string;
    /** Idempotent DDL: `create schema if not exists kit`, then the module's tables. */
    readonly sql: string;
}
/** Every `kit` schema, in the order to apply them. */
export declare const KIT_SCHEMAS: readonly KitSchema[];
