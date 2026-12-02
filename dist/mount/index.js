export const MOUNT_ATTRIBUTE = "data-glow-mounted";
export const MOUNT_FAILED_ATTRIBUTE = "data-glow-mount-failed";
export const MOUNT_SELECTOR = "html[data-glow-mounted]";
export const REACT_VERSION_ATTRIBUTE = "data-glow-react";
export const MOUNT_CHECK_TIMEOUT_MS = 20_000;
export const DEFAULT_ROOT_SELECTOR = "#root";
export const DEFAULT_SETTLE_MS = 1_000;
let warnedAutoMode = false;
function releaseFromPage() {
    return document.querySelector('meta[name="glow-release"]')?.getAttribute("content") ?? "unknown";
}
export function markMounted(release) {
    const html = document.documentElement;
    if (document.querySelector(`[${MOUNT_FAILED_ATTRIBUTE}]`))
        return null;
    const value = release ?? releaseFromPage();
    const signal = document.querySelector('meta[name="glow-mount-signal"]')?.getAttribute("content");
    if (signal === "auto" && !warnedAutoMode) {
        warnedAutoMode = true;
        console.warn('glow: markMounted() was called but this admin is served with mountSignal "auto", so the Kit\'s watcher will ' +
            'clear the marker at the next DOM change unless the root qualifies. Set admin: { mountSignal: "explicit" } ' +
            "in defineApp() if the App signals its own mount.");
    }
    if (html.getAttribute(MOUNT_ATTRIBUTE) !== value) {
        html.setAttribute(MOUNT_ATTRIBUTE, value);
        console.log(`glow:mounted ${value}`);
    }
    return value;
}
export function markMountFailed(reason = "error") {
    const html = document.documentElement;
    html.setAttribute(MOUNT_FAILED_ATTRIBUTE, reason);
    if (html.hasAttribute(MOUNT_ATTRIBUTE))
        html.removeAttribute(MOUNT_ATTRIBUTE);
    console.log(`glow:mount-failed ${releaseFromPage()} (${reason})`);
}
export function markReactVersion(version) {
    const html = document.documentElement;
    const value = typeof version === "string" ? version.trim() : "";
    if (!value) {
        html.removeAttribute(REACT_VERSION_ATTRIBUTE);
        return null;
    }
    html.setAttribute(REACT_VERSION_ATTRIBUTE, value);
    return value;
}
