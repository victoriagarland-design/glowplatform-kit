export declare const MOUNT_ATTRIBUTE = "data-glow-mounted";
export declare const MOUNT_FAILED_ATTRIBUTE = "data-glow-mount-failed";
export declare const MOUNT_SELECTOR = "html[data-glow-mounted]";
export declare const REACT_VERSION_ATTRIBUTE = "data-glow-react";
export declare const MOUNT_CHECK_TIMEOUT_MS = 20000;
export declare const DEFAULT_ROOT_SELECTOR = "#root";
export declare const DEFAULT_SETTLE_MS = 1000;
/** Who decides the admin is mounted: the Kit's watcher, or the App via markMounted(). */
export type MountSignal = "auto" | "explicit";
/**
 * Set the mount marker now. Apps with `admin.mountSignal: "explicit"` call
 * this once their UI is really up (React Router 7 framework mode, which has no
 * `#root`, or an admin that is only "up" after its first data load). In
 * "auto" mode the watcher owns the marker and clears this at the next DOM
 * change unless its own conditions hold, so calling it there warns once.
 *
 * Returns the release recorded, or null when a mount failure is signalled
 * (data-glow-mount-failed is present), in which case nothing is marked.
 */
export declare function markMounted(release?: string): string | null;
/**
 * Signal that the admin did not mount: call it from an error boundary's
 * componentDidCatch (or wherever a fallback replaces the real UI). Sets
 * html[data-glow-mount-failed] and clears the marker, so the release check
 * fails even though the root still has children.
 */
export declare function markMountFailed(reason?: string): void;
/**
 * Mark the version of the App's own `react` package on <html>, for the release
 * pipeline's "one React version" check (glow-platform#295). Call it once at
 * startup with `React.version`, imported from `react` itself:
 *
 *   import React from "react";
 *   markReactVersion(React.version);
 *
 * React's DevTools hook only sees renderers (react-dom), so in React 18, where
 * react-dom does not refuse a mismatched react, a skew between the two is
 * otherwise found only if the checker's script scan finds react's own stamp.
 * Independent of the mount marker: the watcher never touches it.
 *
 * Returns the version recorded, or null (and clears the attribute) when
 * `version` is not a non-empty string.
 */
export declare function markReactVersion(version: unknown): string | null;
