export const FIELD_TYPES = {
    string: { status: "handled", storage: "`text`", note: "`validations.required` is NOT NULL; `unique` is a unique index (scoped by another field when `scopeByField` is set)." },
    number: { status: "handled", storage: "`bigint` (number) when `decimals: 0`, else `double precision`", note: "Gadget rounds to `decimals` on write; the Kit's compat layer does the same. No `numeric`, because Gadget hands JavaScript a number." },
    boolean: { status: "handled", storage: "`boolean`", note: "" },
    dateTime: { status: "handled", storage: "`timestamptz`, or `date` when `includeTime: false`", note: "" },
    json: { status: "handled", storage: "`jsonb`", note: "" },
    email: { status: "handled", storage: "`text`", note: "Format is validated by compat on write, as Gadget does. Listed in the manifest as an email column." },
    url: { status: "handled", storage: "`text`", note: "No App uses it." },
    color: { status: "handled", storage: "`text`", note: "No App uses it." },
    richText: { status: "handled", storage: "`text` holding the markdown source", note: "HTML is rendered on read by compat (Gadget returns `{ markdown, truncatedHTML }`)." },
    enum: { status: "handled", storage: "`text` with a CHECK of the options; `text[]` with a `<@` CHECK for multiple selections", note: "No CHECK when `acceptUnlistedOptions` is true. A TypeScript union is derived either way. Text, not a Postgres enum: removing a value from a Postgres enum is not a plain migration." },
    encryptedString: { status: "handled", storage: "`text` holding the value as Gadget's Internal API returns it (plaintext)", note: "The Internal API returns these values decrypted; the exporter stores that string as is and never logs it. At-rest encryption is not added. No App uses it." },
    file: { status: "handled", storage: "`jsonb` holding `{ key, fileName, mimeType, size }` (a `StoredFile`)", note: "The bytes live in the FileStore under `<model>/<shopId>/<recordId>/<uuid>-<filename>`; the redaction map lists the prefixes. Nullable even when required (the pointer is set only once the file is stored); compat enforces `required` on write." },
    roleList: { status: "handled", storage: "`text[]`", note: "Gadget role keys." },
    belongsTo: { status: "handled", storage: "`<field>_id bigint` plus an index and a foreign key", note: "NOT NULL when required. A self-reference gets the index but no foreign key, so a record can be imported before its parent." },
    hasMany: { status: "handled", storage: "no column (the child's belongsTo holds it)", note: "Recorded as relation metadata in the manifest." },
    hasOne: { status: "handled", storage: "no column (the child's belongsTo holds it)", note: "Recorded as relation metadata in the manifest. No App uses it." },
    hasManyThrough: { status: "handled", storage: "no column (the join model's two belongsTo hold it)", note: "Recorded as relation metadata in the manifest. No App uses it." },
    password: { status: "unsupported", storage: "none", note: "Gadget's password hashing cannot be reproduced from the schema file; verifying hashes needs the export, so this stops the run. No App uses it." },
    vector: { status: "unsupported", storage: "none", note: "Needs the pgvector extension, which the app role cannot create. No App uses it." },
    computed: { status: "unsupported", storage: "none", note: "A computed field is code, not data, so the App reimplements it. No App uses it." },
};
export const SHOPIFY_MANAGED = "shopify-managed";
export function isKnownFieldType(type) {
    return Object.hasOwn(FIELD_TYPES, type);
}
