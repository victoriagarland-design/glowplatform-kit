import { readFile } from "node:fs/promises";
import path from "node:path";
export const APP_BRIDGE_SRC = "https://cdn.shopify.com/shopifycloud/app-bridge.js";
export async function readViteManifest(dist) {
    for (const rel of [".vite/manifest.json", "manifest.json"]) {
        const file = path.join(dist, rel);
        let text;
        try {
            text = await readFile(file, "utf8");
        }
        catch {
            continue;
        }
        const parsed = JSON.parse(text);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
            throw new Error(`${file} is not a Vite manifest`);
        return { path: file, manifest: parsed };
    }
    return null;
}
export function planPreloads(manifest, extra = []) {
    const modules = [];
    const styles = [];
    const missing = [];
    const entries = [];
    const seen = new Set();
    const visit = (key) => {
        if (seen.has(key))
            return;
        seen.add(key);
        const chunk = manifest[key];
        if (!chunk)
            return;
        if (/\.m?js$/.test(chunk.file) && !modules.includes(chunk.file))
            modules.push(chunk.file);
        for (const dep of chunk.imports ?? [])
            visit(dep);
        for (const css of chunk.css ?? [])
            if (!styles.includes(css))
                styles.push(css);
    };
    for (const [key, chunk] of Object.entries(manifest)) {
        if (!chunk.isEntry)
            continue;
        entries.push(chunk.file);
        visit(key);
    }
    for (const wanted of extra) {
        const keys = manifest[wanted]
            ? [wanted]
            : Object.entries(manifest)
                .filter(([, c]) => c.src === wanted || c.name === wanted)
                .map(([k]) => k);
        if (!keys.length)
            missing.push(wanted);
        for (const key of keys)
            visit(key);
    }
    return { modules, styles, missing, entries };
}
function attr(value) {
    return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
export function referencedUrls(html) {
    const urls = new Set();
    outsideComments(html, (part) => {
        for (const m of part.matchAll(/\b(?:src|href)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi))
            urls.add(m[1] ?? m[2] ?? m[3] ?? "");
        return part;
    });
    return urls;
}
export function assetBase(html, entries) {
    const urls = referencedUrls(html);
    for (const file of entries) {
        for (const url of urls) {
            const bare = url.split(/[?#]/)[0];
            if (bare === file)
                return "";
            if (bare.endsWith("/" + file))
                return bare.slice(0, bare.length - file.length);
        }
    }
    return "/";
}
function matchOutsideComments(html, re) {
    const g = new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g");
    for (let m = g.exec(html); m; m = g.exec(html)) {
        const before = html.slice(0, m.index);
        if (before.lastIndexOf("<!--") <= before.lastIndexOf("-->"))
            return m;
    }
    return null;
}
export function injectPreloads(html, plan) {
    const base = assetBase(html, plan.entries ?? []);
    const urlOf = (file) => base + file.replace(/^\/+/, "");
    const have = new Set([...referencedUrls(html)].map((u) => u.split(/[?#]/)[0]));
    const tags = [];
    for (const file of plan.styles) {
        const url = urlOf(file);
        if (!have.has(url))
            tags.push(`<link rel="stylesheet" crossorigin href="${attr(url)}">`);
    }
    for (const file of plan.modules) {
        const url = urlOf(file);
        if (!have.has(url))
            tags.push(`<link rel="modulepreload" crossorigin href="${attr(url)}">`);
    }
    if (!tags.length)
        return html;
    const end = matchOutsideComments(html, /<\/head\s*>/i);
    if (!end)
        return html;
    return html.slice(0, end.index) + tags.join("") + html.slice(end.index);
}
function outsideComments(html, fn) {
    let out = "";
    let i = 0;
    while (i < html.length) {
        const open = html.indexOf("<!--", i);
        if (open < 0) {
            out += fn(html.slice(i));
            break;
        }
        out += fn(html.slice(i, open));
        const close = html.indexOf("-->", open + 4);
        const end = close < 0 ? html.length : close + 3;
        out += html.slice(open, end);
        i = end;
    }
    return out;
}
const API_KEY_META = /<meta\b[^>]*\bname\s*=\s*["']?shopify-api-key["']?[^>]*>/gi;
const APP_BRIDGE_SCRIPT = /<script\b[^>]*\bsrc\s*=\s*["']?https:\/\/cdn\.shopify\.com\/shopifycloud\/app-bridge\.js["']?[^>]*>\s*<\/script\s*>/gi;
export function appBridgeTagsIn(html) {
    const metas = [];
    let scripts = 0;
    outsideComments(html, (part) => {
        for (const m of part.matchAll(API_KEY_META))
            metas.push(m[0]);
        scripts += [...part.matchAll(APP_BRIDGE_SCRIPT)].length;
        return part;
    });
    return { metas, scripts };
}
export function injectAppBridge(html, apiKey) {
    const stripped = outsideComments(html, (part) => part.replace(API_KEY_META, "").replace(APP_BRIDGE_SCRIPT, ""));
    const tags = `<meta name="shopify-api-key" content="${attr(apiKey)}"><script src="${APP_BRIDGE_SRC}"></script>`;
    let head = null;
    const re = /<head(\s[^>]*)?>/gi;
    for (let m = re.exec(stripped); m; m = re.exec(stripped)) {
        const before = stripped.slice(0, m.index);
        if (before.lastIndexOf("<!--") <= before.lastIndexOf("-->")) {
            head = m;
            break;
        }
    }
    if (!head)
        return tags + stripped;
    const at = head.index + head[0].length;
    return stripped.slice(0, at) + tags + stripped.slice(at);
}
export function openedByShopifyAdmin(url) {
    const q = url.indexOf("?");
    if (q < 0)
        return false;
    const params = new URLSearchParams(url.slice(q + 1));
    return Boolean(params.get("shop") || params.get("host"));
}
