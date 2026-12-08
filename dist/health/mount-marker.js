import { DEFAULT_ROOT_SELECTOR, DEFAULT_SETTLE_MS, MOUNT_ATTRIBUTE, MOUNT_FAILED_ATTRIBUTE, } from "../mount/index.js";
function glowMountWatcher(c) {
    var d = document;
    var h = d.documentElement;
    var timer = null;
    var baseline = null;
    function kids() {
        var r = d.querySelector(c.sel);
        return r ? Array.prototype.slice.call(r.children) : [];
    }
    function problem() {
        if (d.querySelector("[" + c.failed + "]"))
            return "mount failed";
        if (c.mode === "explicit")
            return "";
        var k = kids();
        if (!k.length)
            return "root empty";
        if (baseline && k.length === baseline.length && k.every(function (n, i) { return n === baseline[i]; }))
            return "root unchanged";
        return "";
    }
    function unmark(why) {
        if (timer !== null) {
            clearTimeout(timer);
            timer = null;
        }
        if (h.hasAttribute(c.mounted)) {
            h.removeAttribute(c.mounted);
            console.log("glow:unmounted " + c.release + " (" + why + ")");
        }
    }
    function check() {
        if (baseline === null)
            return;
        var why = problem();
        if (why)
            return unmark(why);
        if (c.mode === "explicit" || h.hasAttribute(c.mounted) || timer !== null)
            return;
        timer = setTimeout(function () {
            timer = null;
            var late = problem();
            if (late)
                return unmark(late);
            h.setAttribute(c.mounted, c.release);
            console.log("glow:mounted " + c.release);
        }, c.settle);
    }
    function start() {
        if (baseline !== null)
            return;
        baseline = kids();
        check();
    }
    new MutationObserver(check).observe(h, { childList: true, subtree: true, attributes: true, attributeFilter: [c.failed] });
    if (d.readyState === "loading") {
        d.addEventListener("readystatechange", function () {
            if (d.readyState !== "loading")
                start();
        });
    }
    else {
        start();
    }
}
export function mountWatcherScript(release, rootSelector = DEFAULT_ROOT_SELECTOR, settleMs = DEFAULT_SETTLE_MS, mountSignal = "auto") {
    if (mountSignal !== "auto" && mountSignal !== "explicit")
        throw new Error(`admin.mountSignal must be "auto" or "explicit", got ${JSON.stringify(mountSignal)}`);
    const config = {
        release,
        sel: rootSelector,
        settle: Math.max(0, Math.floor(settleMs)),
        mode: mountSignal,
        mounted: MOUNT_ATTRIBUTE,
        failed: MOUNT_FAILED_ATTRIBUTE,
    };
    return `(function(__name){return (${glowMountWatcher.toString()});})(function(f){return f;})(${scriptJson(config)});`;
}
export function injectMountMarker(html, opts) {
    const signal = opts.mountSignal ?? "auto";
    const tags = `<meta name="glow-app" content="${htmlAttr(opts.appId)}">` +
        `<meta name="glow-release" content="${htmlAttr(opts.release)}">` +
        `<meta name="glow-mount-signal" content="${htmlAttr(signal)}">` +
        `<script data-glow-mount-marker>${mountWatcherScript(opts.release, opts.rootSelector, opts.settleMs, signal)}</script>`;
    const head = /<head(\s[^>]*)?>/i.exec(html);
    if (head)
        return html.slice(0, head.index + head[0].length) + tags + html.slice(head.index + head[0].length);
    const doctype = /^\s*<!doctype[^>]*>/i.exec(html);
    const at = doctype ? doctype[0].length : 0;
    return html.slice(0, at) + `<head>${tags}</head>` + html.slice(at);
}
function scriptJson(value) {
    return JSON.stringify(value).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
}
function htmlAttr(value) {
    return value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}
