export declare const APP_BRIDGE_SRC = "https://cdn.shopify.com/shopifycloud/app-bridge.js";
/** One entry of Vite's build manifest (`build.manifest: true`), as far as the Kit reads it. */
export interface ViteManifestChunk {
    file: string;
    src?: string;
    name?: string;
    isEntry?: boolean;
    isDynamicEntry?: boolean;
    imports?: string[];
    dynamicImports?: string[];
    css?: string[];
}
export type ViteManifest = Record<string, ViteManifestChunk>;
/** Vite 5+ writes `<outDir>/.vite/manifest.json`; Vite 4 wrote `<outDir>/manifest.json`. Null when neither is there. */
export declare function readViteManifest(dist: string): Promise<{
    path: string;
    manifest: ViteManifest;
} | null>;
export interface PreloadPlan {
    /** Module scripts to preload (`/assets/…`), in the order found. */
    modules: string[];
    /** Stylesheets those chunks import. */
    styles: string[];
    /** Keys asked for that the manifest does not have. */
    missing: string[];
    /** The entries' own files: how injectPreloads finds the base the page loads its assets from. */
    entries: string[];
}
/**
 * The chunks to preload: every entry (`isEntry`) plus the chunks named in
 * `extra` by manifest key, source path or chunk name (an App whose entry loads
 * its main chunk with a dynamic import, as priceglow's boot.ts does, names
 * that chunk: `main`), each
 * with its static imports, transitively, and their CSS. Dynamic imports are
 * not followed: they are the routes a page may never visit.
 */
export declare function planPreloads(manifest: ViteManifest, extra?: readonly string[]): PreloadPlan;
/** Every `src` and `href` value in `html` outside comments, however it is quoted (double, single or not at all). */
export declare function referencedUrls(html: string): Set<string>;
/**
 * The prefix the page loads its build from (Vite's `base`: `/`, `/admin/`,
 * `./`), read from the page's own reference to an entry chunk: the value of
 * the `src` or `href` that ends with the entry's file. `/` when the page
 * references none (glow-kit#58: the base was hard-coded).
 */
export declare function assetBase(html: string, entries: readonly string[]): string;
/**
 * Add `<link rel="modulepreload">` and `<link rel="stylesheet">` for the plan
 * just before the real `</head>` (not one inside a comment), leaving out any
 * URL the page already references outside comments, in any quoting (Vite
 * writes the entry and its direct imports itself). URLs carry the page's own
 * base (assetBase), so they match what the page references and resolve as
 * its own do.
 */
export declare function injectPreloads(html: string, plan: PreloadPlan): string;
/** What the App's own HTML already says about App Bridge, outside comments. */
export declare function appBridgeTagsIn(html: string): {
    metas: string[];
    scripts: number;
};
/**
 * Put the API key's meta tag and App Bridge's script first in `<head>`.
 *
 * Shopify, App Bridge (https://shopify.dev/docs/api/app-home/v2.0/apis): add
 * `<meta name="shopify-api-key" content="%SHOPIFY_API_KEY%" />` and
 * `<script src="https://cdn.shopify.com/shopifycloud/app-bridge.js"></script>`
 * to the app's HTML head. The script also checks itself as it runs
 * (cdn.shopify.com/shopifycloud/app-bridge.js, read 2026-11-21): it aborts,
 * throwing "Shopify's App Bridge must be included as the first <script> tag
 * and must link to Shopify's CDN. Do not use async, defer or type=module.",
 * when its tag is `type="module"`, `async` or `defer`, or its src is not
 * Shopify's CDN; when it is merely not the first blocking classic
 * `<script src>` it only warns ("should be the first script tag in the
 * document"). Putting it first in `<head>` satisfies both. The Kit's inline
 * mount watcher and the App's module scripts are not counted. The meta tag
 * comes first because the script reads it as it runs.
 *
 * The two go in together or not at all: a meta tag with no script would tell
 * an App's boot code that App Bridge is there when nothing loads it. So any
 * `shopify-api-key` meta tag and any App Bridge script tag already in the
 * App's HTML (outside comments) are taken out and replaced by the Kit's pair,
 * which carries this deployment's key: a key baked into a build is the same
 * bytes in every environment, so it is at best this key again and at worst
 * another environment's, or Shopify's template placeholder
 * `%SHOPIFY_API_KEY%`. The admin module logs what it replaced at start.
 */
export declare function injectAppBridge(html: string, apiKey: string): string;
/** True when the request came from the Shopify admin, which always opens an embedded app with `shop` and `host`. */
export declare function openedByShopifyAdmin(url: string): boolean;
