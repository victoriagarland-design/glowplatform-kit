export const RPC_PATH = "/_kit/rpc";
export const FIELD_ARGS = Symbol.for("gadget/fieldArgs");
export const FIELD_ARGS_KEY = "$args";
export const JOB_RESULT_MAX_WAIT_MS = 25_000;
export const BROWSER_ENQUEUE_MAX_RETRIES = 10;
export function encodeSelect(select) {
    if (Array.isArray(select))
        return select.map(encodeSelect);
    if (select && typeof select === "object" && !(select instanceof Date)) {
        const out = {};
        for (const [k, v] of Object.entries(select))
            out[k] = encodeSelect(v);
        const args = select[FIELD_ARGS];
        if (args !== undefined)
            out[FIELD_ARGS_KEY] = encodeSelect(args);
        return out;
    }
    return select;
}
export function hydrate(record, hydrations) {
    if (!record || !hydrations)
        return record;
    for (const [field, kind] of Object.entries(hydrations)) {
        const v = record[field];
        if (kind === "DateTime" && typeof v === "string")
            record[field] = new Date(v);
    }
    return record;
}
export function overTheWire(value) {
    return value === undefined ? value : JSON.parse(JSON.stringify(value));
}
