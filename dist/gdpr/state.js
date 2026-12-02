const CHILDREN = { installed: "installed", uninstalled: "uninstalled" };
export function readInstallState(value) {
    if (typeof value === "string") {
        const s = value.trim();
        if (s.startsWith("{")) {
            try {
                return readInstallState(JSON.parse(s));
            }
            catch {
                return "unknown";
            }
        }
        const parts = s.split(".");
        if (parts.length !== 2 || parts[0] !== "created")
            return "unknown";
        return CHILDREN[parts[1]] ?? "unknown";
    }
    if (value && typeof value === "object" && !Array.isArray(value)) {
        const keys = Object.keys(value);
        if (keys.length !== 1 || keys[0] !== "created")
            return "unknown";
        const child = value.created;
        return typeof child === "string" ? (CHILDREN[child] ?? "unknown") : "unknown";
    }
    return "unknown";
}
