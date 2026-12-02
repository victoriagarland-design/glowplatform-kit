import { createHash } from "node:crypto";
export function snake(name) {
    return name
        .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
        .replace(/([A-Z]+)([A-Z][a-z])/g, "$1_$2")
        .toLowerCase();
}
export function upperFirst(name) {
    return name.charAt(0).toUpperCase() + name.slice(1);
}
export function lowerFirst(name) {
    return name.charAt(0).toLowerCase() + name.slice(1);
}
export function pgName(name) {
    if (name.length <= 63)
        return name;
    const hash = createHash("sha1").update(name).digest("hex").slice(0, 8);
    return `${name.slice(0, 54)}_${hash}`;
}
const RESERVED_KEYS = new Set(["constructor", "prototype", "__proto__"]);
export function isSafeKey(name) {
    return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name) && !RESERVED_KEYS.has(name);
}
