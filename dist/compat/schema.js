export class Schema {
    manifest;
    models = new Map();
    constructor(manifest) {
        this.manifest = manifest;
        for (const [name, m] of Object.entries(manifest.models))
            this.models.set(name, buildModel(name, m));
    }
    model(name) {
        return this.models.get(name);
    }
}
export function typenameOf(model) {
    return model.charAt(0).toUpperCase() + model.slice(1);
}
function buildModel(name, m) {
    const columns = new Map();
    for (const [key, c] of Object.entries(m.columns))
        columns.set(key, { ...c, key, pg: c.pg ?? inferPg(c.gadgetType) });
    const fields = new Map();
    for (const [key, column] of columns)
        fields.set(key, { kind: "column", name: key, column });
    for (const relation of m.relations) {
        if (relation.kind === "belongsTo") {
            const column = columns.get(relation.column ?? `${relation.field}Id`);
            if (column)
                fields.set(relation.field, { kind: "belongsTo", name: relation.field, relation, column });
        }
        else {
            fields.set(relation.field, { kind: relation.kind, name: relation.field, relation });
        }
    }
    return {
        name,
        table: m.table,
        typename: typenameOf(name),
        externalId: m.externalId,
        searchable: m.search !== false,
        scope: m.scope,
        columns,
        fields,
        dateTimeFields: [...columns.values()].filter((c) => c.gadgetType === "dateTime").map((c) => c.key),
    };
}
function inferPg(gadgetType) {
    switch (gadgetType) {
        case "id":
        case "belongsTo":
            return "gadgetId";
        case "dateTime":
            return "timestamptz";
        case "number":
            return "doublePrecision";
        case "boolean":
            return "boolean";
        case "json":
        case "file":
        case "vector":
            return "jsonb";
        case "roleList":
            return "textArray";
        default:
            return "text";
    }
}
export const TEXT_TYPES = new Set(["string", "enum", "email", "url", "richText", "color"]);
