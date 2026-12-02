/** One field exactly as it appears in a Gadget `schema.gadget.ts`. */
export interface GadgetField {
    type: string;
    storageKey?: string;
    default?: unknown;
    validations?: {
        required?: boolean;
        unique?: boolean | {
            scopeByField?: string;
        };
        [rule: string]: unknown;
    };
    options?: string[];
    acceptMultipleSelections?: boolean;
    acceptUnlistedOptions?: boolean;
    decimals?: number;
    includeTime?: boolean;
    allowPublicAccess?: boolean;
    parent?: {
        model: string;
    };
    children?: {
        model: string;
        belongsToField: string;
    };
    sibling?: {
        model: string;
        relatedField: string;
    };
    join?: {
        model: string;
        belongsToSelfField: string;
        belongsToSiblingField: string;
    };
    [key: string]: unknown;
}
export interface GadgetShopifyFieldOptions {
    fetchData?: string;
    filterIndex?: boolean;
    searchIndex?: boolean;
}
export interface GadgetModelSchema {
    type: string;
    storageKey: string;
    comment?: string;
    fields: Record<string, GadgetField>;
    shopify?: {
        fields?: Record<string, true | GadgetShopifyFieldOptions>;
    };
    [key: string]: unknown;
}
export interface GadgetModelFile {
    /** Gadget model name, the directory name under api/models. */
    model: string;
    file: string;
    schema: GadgetModelSchema;
}
/** How a column is stored in Postgres (one case per Drizzle builder the emitter uses). */
export type PgKind = "gadgetId" | "text" | "bigint" | "doublePrecision" | "boolean" | "timestamptz" | "date" | "jsonb" | "textArray";
export interface ColumnIR {
    /** Gadget field name (what `api` callers use). */
    field: string;
    /** Drizzle property name, the Gadget field name, or `<field>Id` for a belongsTo. */
    key: string;
    /** Postgres column name. */
    column: string;
    gadgetType: string;
    pg: PgKind;
    notNull: boolean;
    /**
     * `validations.required` on a column that stays nullable in Postgres (a file:
     * its pointer is set only after the file is stored). Compat enforces it on
     * write exactly as it does `notNull`.
     */
    required?: true;
    /** A literal default (already JSON-safe), if the Gadget field has one. */
    default?: unknown;
    /** Union of allowed values for enums (TypeScript type, and a CHECK unless unlisted options are allowed). */
    enumOptions?: string[];
    enumCheck?: boolean;
    /** belongsTo target. `omitted`: the App's reason for no foreign key (`omitForeignKeys`). */
    references?: {
        model: string;
        table: string;
        foreignKey: boolean;
        omitted?: string;
    };
    unique?: {
        scopeByKey?: string;
    };
    /** `json` columns keep a TypeScript type name for `$type<...>()`. */
    tsType?: string;
    /** Where the column's type came from. */
    origin: "gadget" | "snapshot";
    /** Shopify enums keep their values for the manifest only: no CHECK, because Shopify adds values. */
    enumValues?: string[];
    flags: {
        encrypted?: boolean;
        richText?: boolean;
        file?: {
            allowPublicAccess: boolean;
        };
        email?: boolean;
        validations?: Record<string, unknown>;
        /** Gadget's `filterIndex: false`: the field can be selected but not filtered or sorted on. */
        filterIndex?: false;
        /** Gadget's `searchIndex: false`: `search` skips the field. */
        searchIndex?: false;
    };
}
export interface RelationIR {
    kind: "belongsTo" | "hasMany" | "hasOne" | "hasManyThrough";
    field: string;
    /** belongsTo: the column key on this model. */
    column?: string;
    /** Target model name (belongsTo: parent; hasMany/hasOne: child; hasManyThrough: sibling). */
    model: string;
    /** hasMany/hasOne: the child's belongsTo field. hasManyThrough: the join model and its two fields. */
    inverseField?: string;
    through?: {
        model: string;
        selfField: string;
        siblingField: string;
    };
    required?: boolean;
}
export type ScopeRule = {
    scope: "root";
    column: "id";
} | {
    scope: "shop";
    field: string;
    column: string;
    nullable: boolean;
} | {
    scope: "via";
    path: Array<{
        field: string;
        column: string;
        model: string;
    }>;
    reason: string;
} | {
    scope: "global";
    reason: string;
};
export interface ModelIR {
    name: string;
    table: string;
    gadgetStorageKey: string;
    comment?: string;
    /** A model Gadget's Shopify connection owns (`DataModel-Shopify-*`). */
    shopify?: {
        resource: string;
    };
    /** Its primary key is assigned by Shopify (or by Gadget) and imported as is, never generated. */
    externalId: boolean;
    /** Gadget's model-level `searchIndex: false`: `search` on the model is refused (GGT_UNSUPPORTED_SEARCH). */
    searchIndex?: false;
    columns: ColumnIR[];
    relations: RelationIR[];
    scope: ScopeRule;
}
export interface Warning {
    model?: string;
    field?: string;
    code: string;
    message: string;
}
export interface RedactionEntry {
    model: string;
    table: string;
    /** How rows of this model are found for a shop. */
    by: {
        column: string;
    } | {
        via: Array<{
            column: string;
            model: string;
        }>;
    };
    /** Additional match for rows stored unlinked (a `shopDomain` column), compared lower-cased. */
    alsoMatch?: Array<{
        column: string;
        match: "lowerCaseEquals";
    }>;
    note?: string;
}
export interface Manifest {
    generatedFrom: {
        app: string;
        models: number;
    };
    /** Why there is no token column. */
    tokens: string;
    /** Gadget model name to table/columns/relations/validations: what compat and tenancy read. */
    models: Record<string, {
        table: string;
        export: string;
        shopify: boolean;
        externalId: boolean;
        /** Present (false) when the model has search indexing turned off. */
        search?: false;
        scope: ScopeRule;
        columns: Record<string, {
            column: string;
            gadgetType: string;
            /** How the column is stored (compat converts values by it). */
            pg: PgKind;
            notNull: boolean;
            /**
             * Present (true) on a required field whose column is nullable: a file,
             * whose pointer is set only once the file is stored. Compat refuses a
             * write without it, as it does a `notNull` column's.
             */
            required?: true;
            enumOptions?: string[];
            /** Shopify enum values, informational: no CHECK. */
            enumValues?: string[];
            unique?: boolean | {
                scopeByKey: string;
            };
            references?: string;
            encrypted?: boolean;
            richText?: boolean;
            file?: boolean;
            /**
             * Present (true) on a file field Gadget declares `allowPublicAccess: true`:
             * its files are stored under `public/` and served at a public URL (compat
             * `isPublicField`, the exporter, shop/redact's `filePrefixes`).
             */
            allowPublicAccess?: true;
            email?: boolean;
            default?: unknown;
            validations?: Record<string, unknown>;
            /** Present (false) when Gadget's `filterIndex: false`: not filterable or sortable. */
            filterable?: false;
            /** Present (false) when Gadget's `searchIndex: false`: not searched. */
            searchable?: false;
            /**
             * Present (true) when the Shopify connection owns the field: the model's
             * `shopify.fields` block, or a field Gadget adds to every Shop (`state`,
             * `grantedScopes`, …). Compat refuses Shop-session writes to these on
             * shopifyShop (write.ts `shopProtectedKeys`).
             */
            shopify?: true;
        }>;
        relations: RelationIR[];
    }>;
    scoping: {
        root: string;
        shopOwned: string[];
        via: string[];
        global: Array<{
            model: string;
            reason: string;
        }>;
    };
    redaction: {
        /** Children before parents; the shop row (root) is last. */
        deleteOrder: RedactionEntry[];
        /** Directories to delete under the Shop's file prefix, one per model with a file field. */
        filePrefixes: Array<{
            model: string;
            field: string;
            prefix: string;
        }>;
        retained: Array<{
            model: string;
            reason: string;
        }>;
    };
    /** Parents before children: the order the exporter imports and FKs hold. */
    importOrder: string[];
}
