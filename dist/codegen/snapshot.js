export class SnapshotError extends Error {
}
const SCALAR_TEXT = new Set(["String", "EmailAddress", "URL", "Color", "EncryptedString"]);
export function mapScalarType(ft, where) {
    if (ft.kind === "OBJECT" && ft.type === "StoredFile")
        return { pg: "jsonb", gadgetType: "file" };
    if (ft.kind === "OBJECT" && ft.type === "RichText")
        return { pg: "text", gadgetType: "richText" };
    if (ft.kind === "OBJECT" && ft.type === "Role" && ft.list)
        return { pg: "textArray", gadgetType: "roleList" };
    if (ft.kind === "OBJECT")
        return undefined;
    if (ft.type === "RecordState")
        return { pg: "text", gadgetType: "recordState", notNull: true };
    if (ft.kind === "ENUM") {
        return { pg: ft.list ? "textArray" : "text", gadgetType: "enum", ...(ft.enumValues ? { enumValues: ft.enumValues } : {}) };
    }
    if (ft.kind !== "SCALAR")
        throw new SnapshotError(`${where}: GraphQL type ${ft.type} (${ft.kind}) has no storage mapping`);
    if (ft.list) {
        if (SCALAR_TEXT.has(ft.type))
            return { pg: "textArray", gadgetType: "string" };
        throw new SnapshotError(`${where}: a list of ${ft.type} has no storage mapping yet`);
    }
    if (SCALAR_TEXT.has(ft.type))
        return { pg: "text", gadgetType: "string" };
    switch (ft.type) {
        case "GadgetID": return { pg: "gadgetId", gadgetType: "id" };
        case "Float": return { pg: "doublePrecision", gadgetType: "number" };
        case "Int": return { pg: "bigint", gadgetType: "number" };
        case "Boolean": return { pg: "boolean", gadgetType: "boolean" };
        case "DateTime": return { pg: "timestamptz", gadgetType: "dateTime" };
        case "Date": return { pg: "date", gadgetType: "dateTime" };
        case "JSON":
        case "JSONObject": return { pg: "jsonb", gadgetType: "json" };
        default:
            throw new SnapshotError(`${where}: GraphQL scalar ${ft.type} has no storage mapping`);
    }
}
export function upperFirstName(name) {
    return name.charAt(0).toUpperCase() + name.slice(1);
}
export function modelOfType(type) {
    const base = type.replace(/Connection$/, "");
    return base.charAt(0).toLowerCase() + base.slice(1);
}
