import { parse } from "smol-toml";
import { DEFAULT_WEBHOOK_API_VERSION } from "./registry.js";
export class ShopifyConfigError extends Error {
    name = "ShopifyConfigError";
}
export function rewriteShopifyConfig(source, webhooks) {
    let before;
    try {
        before = parse(source);
    }
    catch (error) {
        throw new ShopifyConfigError(`not valid TOML: ${error.message}`);
    }
    const relative = webhooks.blocks.find((b) => b.uri.startsWith("/"));
    if (relative)
        assertBareApplicationUrl(before.application_url, relative.uri);
    const lines = scan(source);
    const segments = segment(lines);
    const eol = source.includes("\r\n") ? "\r\n" : "\n";
    const out = [];
    const emit = (text, lineEol = eol) => out.push({ text, eol: lineEol });
    const emitLines = (from, to) => {
        for (let i = from; i < to; i++)
            out.push({ text: lines[i].text, eol: lines[i].eol });
    };
    const hasWebhooks = segments.some((s) => s.kind === "webhooks");
    const hasSubscriptions = segments.some((s) => s.kind === "subscription");
    const existing = hasWebhooks ? currentApiVersion(lines, segments.find((s) => s.kind === "webhooks")) : null;
    const apiVersion = webhooks.apiVersion ?? existing ?? DEFAULT_WEBHOOK_API_VERSION;
    const generated = renderSubscriptionBlocks(webhooks.blocks);
    const emitGenerated = () => generated.forEach((l) => emit(l));
    const emitWebhooksTable = () => {
        emit("[webhooks]");
        emit(`api_version = ${tomlString(apiVersion)}`);
        emit("");
    };
    const firstSubscription = segments.findIndex((s) => s.kind === "subscription");
    const leadsIntoDropped = (k) => segments[k + 1]?.kind === "subscription" && k + 1 !== firstSubscription;
    const emitTrivia = (seg, k) => {
        if (!leadsIntoDropped(k))
            emitLines(seg.bodyEnd, seg.end);
    };
    let inserted = false;
    segments.forEach((seg, k) => {
        const next = segments[k + 1];
        if (seg.kind === "subscription") {
            if (!inserted) {
                if (!hasWebhooks)
                    emitWebhooksTable();
                emitGenerated();
                inserted = true;
            }
            emitTrivia(seg, k);
            return;
        }
        if (seg.kind === "webhooks") {
            emitLines(seg.start, seg.start + 1);
            let sawVersion = false;
            for (let i = seg.start + 1; i < seg.bodyEnd; i++) {
                const l = lines[i];
                if (l.top && l.key?.length === 1 && l.key[0] === "api_version") {
                    sawVersion = true;
                    out.push({ text: webhooks.apiVersion === null ? l.text : replaceStringValue(l.text, webhooks.apiVersion, i), eol: l.eol });
                }
                else
                    out.push({ text: l.text, eol: l.eol });
            }
            if (!sawVersion)
                out.splice(out.length - (seg.bodyEnd - seg.start - 1), 0, { text: `api_version = ${tomlString(apiVersion)}`, eol });
            if (!hasSubscriptions) {
                emit("");
                emitGenerated();
                inserted = true;
                if (seg.bodyEnd === seg.end && next)
                    emit("");
            }
            emitTrivia(seg, k);
            return;
        }
        emitLines(seg.start, seg.bodyEnd);
        emitTrivia(seg, k);
    });
    if (!inserted) {
        if (out.length && out[out.length - 1].text.trim())
            emit("");
        emitWebhooksTable();
        emitGenerated();
    }
    const endsWithNewline = source === "" || /\n$/.test(source);
    out.forEach((l, i) => {
        if (i < out.length - 1 && !l.eol)
            l.eol = eol;
    });
    const last = out[out.length - 1];
    if (last)
        last.eol = endsWithNewline ? last.eol || eol : "";
    const text = out.map((l) => l.text + l.eol).join("");
    verify(before, text, webhooks.blocks, apiVersion);
    return text;
}
export function configPubsubTopics(source) {
    let doc;
    try {
        doc = parse(source);
    }
    catch (error) {
        throw new ShopifyConfigError(`not valid TOML: ${error.message}`);
    }
    const webhooks = doc.webhooks;
    const subscriptions = Array.isArray(webhooks?.subscriptions) ? webhooks.subscriptions : [];
    const topics = [];
    for (const sub of subscriptions) {
        const m = typeof sub?.uri === "string" ? /^pubsub:\/\/[^:]*:(.*)$/.exec(sub.uri) : null;
        if (m && !topics.includes(m[1]))
            topics.push(m[1]);
    }
    return topics;
}
export function renderSubscriptionBlocks(blocks) {
    const out = [];
    blocks.forEach((b, i) => {
        if (i > 0)
            out.push("");
        out.push("[[webhooks.subscriptions]]");
        if (b.complianceTopics.length)
            out.push(`compliance_topics = ${inlineArray(b.complianceTopics)}`);
        if (b.filter !== null)
            out.push(`filter = ${tomlString(b.filter)}`);
        if (b.includeFields !== null)
            out.push(...arrayLines("include_fields", b.includeFields));
        if (b.topics.length)
            out.push(...arrayLines("topics", b.topics));
        out.push(`uri = ${tomlString(b.uri)}`);
    });
    return out;
}
export function subscriptionValues(blocks) {
    return blocks.map((b) => {
        const v = {};
        if (b.complianceTopics.length)
            v.compliance_topics = [...b.complianceTopics];
        if (b.filter !== null)
            v.filter = b.filter;
        if (b.includeFields !== null)
            v.include_fields = [...b.includeFields];
        if (b.topics.length)
            v.topics = [...b.topics];
        v.uri = b.uri;
        return v;
    });
}
function arrayLines(key, values) {
    if (values.length < 2)
        return [`${key} = ${inlineArray(values)}`];
    return [`${key} = [`, ...values.map((v) => `  ${tomlString(v)},`), "]"];
}
function inlineArray(values) {
    return values.length ? `[ ${values.map(tomlString).join(", ")} ]` : "[ ]";
}
function tomlString(s) {
    return JSON.stringify(s);
}
function currentApiVersion(lines, seg) {
    for (let i = seg.start + 1; i < seg.bodyEnd; i++) {
        const l = lines[i];
        if (l.top && l.key?.length === 1 && l.key[0] === "api_version") {
            const m = /=\s*("(?:[^"\\]|\\.)*"|'[^']*')/.exec(l.text);
            if (!m)
                throw new ShopifyConfigError(`line ${i + 1}: webhooks.api_version must be a one-line string`);
            return m[1].startsWith('"') ? JSON.parse(m[1]) : m[1].slice(1, -1);
        }
    }
    return null;
}
function replaceStringValue(text, value, index) {
    const m = /^(\s*api_version\s*=\s*)("(?:[^"\\]|\\.)*"|'[^']*')(.*)$/.exec(text);
    if (!m)
        throw new ShopifyConfigError(`line ${index + 1}: webhooks.api_version must be a one-line string`);
    return `${m[1]}${tomlString(value)}${m[3]}`;
}
function scan(source) {
    const lines = [];
    let pos = 0;
    while (pos < source.length) {
        const nl = source.indexOf("\n", pos);
        const raw = nl === -1 ? source.slice(pos) : source.slice(pos, nl);
        const crlf = raw.endsWith("\r") && nl !== -1;
        lines.push({ text: crlf ? raw.slice(0, -1) : raw, eol: nl === -1 ? "" : crlf ? "\r\n" : "\n", top: false, header: null, key: null });
        pos = nl === -1 ? source.length : nl + 1;
    }
    let multiline = null;
    let depth = 0;
    lines.forEach((line, n) => {
        const t = line.text;
        let i = 0;
        line.top = multiline === null && depth === 0;
        if (line.top) {
            i = t.length - t.trimStart().length;
            if (t[i] === "[") {
                line.header = parseHeader(t.slice(i), n);
                return;
            }
            if (i < t.length && t[i] !== "#") {
                const k = readKeyPath(t, i);
                if (!k || t[k.end] !== "=")
                    throw new ShopifyConfigError(`line ${n + 1}: cannot read this key`);
                line.key = k.path;
                i = k.end + 1;
            }
        }
        while (i < t.length) {
            if (multiline === '"""') {
                if (t[i] === "\\") {
                    i += 2;
                    continue;
                }
                if (t.startsWith('"""', i)) {
                    i += 3;
                    for (let extra = 0; extra < 2 && t[i] === '"'; extra++)
                        i++;
                    multiline = null;
                    continue;
                }
                i++;
                continue;
            }
            if (multiline === "'''") {
                const j = t.indexOf("'''", i);
                if (j === -1) {
                    i = t.length;
                    break;
                }
                i = j + 3;
                for (let extra = 0; extra < 2 && t[i] === "'"; extra++)
                    i++;
                multiline = null;
                continue;
            }
            const c = t[i];
            if (c === "#")
                break;
            if (t.startsWith('"""', i)) {
                multiline = '"""';
                i += 3;
            }
            else if (t.startsWith("'''", i)) {
                multiline = "'''";
                i += 3;
            }
            else if (c === '"') {
                i++;
                while (i < t.length && t[i] !== '"')
                    i += t[i] === "\\" ? 2 : 1;
                i++;
            }
            else if (c === "'") {
                const j = t.indexOf("'", i + 1);
                i = j === -1 ? t.length : j + 1;
            }
            else {
                if (c === "[" || c === "{")
                    depth++;
                else if (c === "]" || c === "}")
                    depth--;
                i++;
            }
        }
    });
    return lines;
}
function parseHeader(s, n) {
    const array = s.startsWith("[[");
    const k = readKeyPath(s, array ? 2 : 1);
    const close = array ? "]]" : "]";
    if (!k || !s.startsWith(close, k.end))
        throw new ShopifyConfigError(`line ${n + 1}: cannot read this table header`);
    const rest = s.slice(k.end + close.length).trim();
    if (rest && !rest.startsWith("#"))
        throw new ShopifyConfigError(`line ${n + 1}: unexpected text after the table header`);
    return { path: k.path, array };
}
function readKeyPath(s, i) {
    const path = [];
    for (;;) {
        while (s[i] === " " || s[i] === "\t")
            i++;
        let m;
        const rest = s.slice(i);
        if ((m = /^[A-Za-z0-9_-]+/.exec(rest)))
            path.push(m[0]);
        else if ((m = /^"(?:[^"\\]|\\.)*"/.exec(rest)))
            path.push(JSON.parse(m[0]));
        else if ((m = /^'[^']*'/.exec(rest)))
            path.push(m[0].slice(1, -1));
        else
            return null;
        i += m[0].length;
        while (s[i] === " " || s[i] === "\t")
            i++;
        if (s[i] !== ".")
            return { path, end: i };
        i++;
    }
}
function segment(lines) {
    const starts = [0];
    lines.forEach((l, i) => {
        if (l.header && i > 0)
            starts.push(i);
    });
    const segments = starts.map((start, k) => {
        const end = starts[k + 1] ?? lines.length;
        const header = lines[start]?.header ?? null;
        let bodyEnd = end;
        if (header) {
            while (bodyEnd > start + 1 && isTrivia(lines[bodyEnd - 1]))
                bodyEnd--;
        }
        return { kind: header ? kindOf(header, start) : "preamble", start, bodyEnd, end };
    });
    for (const seg of segments)
        checkSegment(lines, seg);
    if (segments.filter((s) => s.kind === "webhooks").length > 1)
        throw new ShopifyConfigError("[webhooks] appears twice");
    return segments;
}
function isTrivia(l) {
    const t = l.text.trim();
    return l.top && !l.header && (!t || t.startsWith("#"));
}
function kindOf(header, start) {
    const [first, second] = header.path;
    if (first !== "webhooks")
        return "other";
    if (header.path.length === 1) {
        if (header.array)
            throw new ShopifyConfigError(`line ${start + 1}: [[webhooks]] must be the table [webhooks]`);
        return "webhooks";
    }
    if (second === "subscriptions")
        return "subscription";
    if (second === "privacy_compliance") {
        throw new ShopifyConfigError(`line ${start + 1}: [webhooks.privacy_compliance] is the legacy form of the compliance webhooks: remove it; the generated subscriptions carry compliance_topics`);
    }
    throw new ShopifyConfigError(`line ${start + 1}: [${header.path.join(".")}] is not something the generator knows how to keep: move it out of webhooks or remove it`);
}
function checkSegment(lines, seg) {
    for (let i = seg.start; i < seg.end; i++) {
        const key = lines[i].key;
        if (!key)
            continue;
        if (seg.kind === "preamble" && key[0] === "webhooks") {
            throw new ShopifyConfigError(`line ${i + 1}: write webhooks as the table [webhooks], not the key ${key.join(".")}`);
        }
        if (seg.kind === "webhooks" && key[0] === "subscriptions") {
            throw new ShopifyConfigError(`line ${i + 1}: write subscriptions as [[webhooks.subscriptions]] tables, not the key ${key.join(".")}`);
        }
    }
}
function assertBareApplicationUrl(value, uri) {
    const fix = "Set application_url to the App's origin (https://<host>, no path), or declare a Pub/Sub delivery for this environment (webhooks.delivery.<env> = { pubsubTopic })";
    if (typeof value !== "string") {
        throw new ShopifyConfigError(`the subscriptions use the relative uri "${uri}", which Shopify CLI appends to application_url, and this config has no application_url. ${fix}.`);
    }
    let bare = /^https:\/\/[^/?#\s]+\/?$/.test(value);
    if (bare) {
        try {
            const url = new URL(value);
            bare = url.username === "" && url.password === "";
        }
        catch {
            bare = false;
        }
    }
    if (!bare) {
        throw new ShopifyConfigError(`application_url must be a bare origin when the subscriptions use the relative uri "${uri}": Shopify CLI appends the uri to application_url as text (it does not resolve it), so "${value}" would deliver to "${value.replace(/\/+$/, "")}${uri}". ${fix}.`);
    }
}
function verify(before, text, blocks, apiVersion) {
    let after;
    try {
        after = parse(text);
    }
    catch (error) {
        throw new Error(`webhooks toml: the rewritten config does not parse (a bug in the generator; the file was not written): ${error.message}`);
    }
    const { webhooks: wb, ...restBefore } = before;
    const { webhooks: wa, ...restAfter } = after;
    const { subscriptions: _old, api_version: _v, ...keptBefore } = (wb ?? {});
    const expected = { ...keptBefore, api_version: apiVersion, subscriptions: subscriptionValues(blocks) };
    if (canonical(restBefore) !== canonical(restAfter) || canonical(expected) !== canonical(wa)) {
        throw new Error("webhooks toml: the rewrite would change more than the webhook subscriptions (a bug in the generator; the file was not written)");
    }
}
function canonical(v) {
    return JSON.stringify(v, (_k, x) => {
        if (typeof x === "bigint")
            return `${x}n`;
        if (x && typeof x === "object" && !Array.isArray(x) && !(x instanceof Date)) {
            return Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
        }
        return x;
    });
}
export function unifiedDiff(before, after, labels, context = 3) {
    if (before === after)
        return "";
    const a = splitLines(before);
    const b = splitLines(after);
    const n = a.length;
    const m = b.length;
    const width = m + 1;
    const lcs = new Int32Array((n + 1) * (m + 1));
    for (let i = n - 1; i >= 0; i--) {
        for (let j = m - 1; j >= 0; j--) {
            lcs[i * width + j] = a[i] === b[j] ? lcs[(i + 1) * width + j + 1] + 1 : Math.max(lcs[(i + 1) * width + j], lcs[i * width + j + 1]);
        }
    }
    const ops = [];
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
        if (i < n && j < m && a[i] === b[j])
            ops.push({ op: " ", text: a[i], ai: i++, bi: j++ });
        else if (j >= m || (i < n && lcs[(i + 1) * width + j] >= lcs[i * width + j + 1]))
            ops.push({ op: "-", text: a[i], ai: i++, bi: j });
        else
            ops.push({ op: "+", text: b[j], ai: i, bi: j++ });
    }
    const out = [`--- ${labels.from}`, `+++ ${labels.to}`];
    let k = 0;
    while (k < ops.length) {
        while (k < ops.length && ops[k].op === " ")
            k++;
        if (k >= ops.length)
            break;
        const start = Math.max(0, k - context);
        let end = k;
        for (;;) {
            while (end < ops.length && ops[end].op !== " ")
                end++;
            let run = end;
            while (run < ops.length && ops[run].op === " ")
                run++;
            if (run < ops.length && run - end <= 2 * context)
                end = run;
            else {
                end = Math.min(ops.length, end + context);
                break;
            }
        }
        const hunk = ops.slice(start, end);
        const aLen = hunk.filter((o) => o.op !== "+").length;
        const bLen = hunk.filter((o) => o.op !== "-").length;
        const aStart = aLen ? hunk[0].ai + 1 : hunk[0].ai;
        const bStart = bLen ? hunk[0].bi + 1 : hunk[0].bi;
        out.push(`@@ -${aStart},${aLen} +${bStart},${bLen} @@`);
        for (const o of hunk)
            out.push(`${o.op}${o.text}`);
        k = end;
    }
    return `${out.join("\n")}\n`;
}
function splitLines(s) {
    if (!s)
        return [];
    const parts = s.split(/\r?\n/);
    if (parts[parts.length - 1] === "")
        parts.pop();
    return parts;
}
