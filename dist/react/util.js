export function stableKey(value) {
    return JSON.stringify(value, (_k, v) => {
        if (typeof v === "bigint")
            return { $bigint: v.toString() };
        if (v && typeof v === "object" && !Array.isArray(v)) {
            return Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
        }
        return v;
    });
}
export function clientError(error) {
    return error instanceof Error ? error : new Error(String(error));
}
