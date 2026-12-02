import { type MountSignal } from "../mount/index.js";
export interface MountMarkerOptions {
    appId: string;
    release: string;
    /** CSS selector of the element the admin renders into (default `#root`). */
    rootSelector?: string;
    /** How long the root must stay rendered before the marker is set (default 1000 ms). */
    settleMs?: number;
    /** "auto" (default): the watcher decides. "explicit": only markMounted() marks. */
    mountSignal?: MountSignal;
}
/** The inline script that maintains html[data-glow-mounted]. */
export declare function mountWatcherScript(release: string, rootSelector?: string, settleMs?: number, mountSignal?: MountSignal): string;
/** Insert the static meta tags and the watcher script right after `<head>`. */
export declare function injectMountMarker(html: string, opts: MountMarkerOptions): string;
