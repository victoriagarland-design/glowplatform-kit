import { AsyncLocalStorage } from "node:async_hooks";
export const actionFrames = new AsyncLocalStorage();
let defaultHost;
export function setDefaultHost(host) {
    defaultHost = host;
}
export function currentHost() {
    const host = actionFrames.getStore()?.host ?? defaultHost;
    if (!host)
        throw new Error("glow-kit compat: no App is running (build the server with a manifest before using gadget-server's api)");
    return host;
}
