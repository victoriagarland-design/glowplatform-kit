import { Grants } from "../compat/permissions.js";
import { readInstallState } from "../gdpr/state.js";
import { GADGET_MAX_PAGE } from "../export/gadget.js";
import { INTERNAL } from "../tenancy/index.js";
import { readCallOf, RECORD_OF_SHOP } from "./cases.js";
import { BUCKETS, classify, EXPLAINED, loadLedger, rowLedger, UNEXPLAINED, verifyLedger } from "./classify.js";
import { batchDocument, forShop } from "./graphql.js";
import { diffFlat, flattenRecord, makeHasher, normaliseValue } from "./normalise.js";
import { platformRead } from "./platform.js";
export const LEFT_OUT = {
    gadgetUninstalled: "uninstalled on Gadget",
    gadgetUnreadable: "state unreadable on Gadget",
    platformMissing: "no row on the Platform",
    platformUninstalled: "uninstalled on the Platform",
    platformUnreadable: "state unreadable on the Platform",
};
export function installedOnBoth(ids, gadget, platform) {
    const installed = [];
    const leftOut = {};
    const out = (why) => (leftOut[why] = (leftOut[why] ?? 0) + 1);
    for (const id of ids) {
        const g = readInstallState(gadget.get(id)?.state);
        if (g !== "installed") {
            out(g === "uninstalled" ? LEFT_OUT.gadgetUninstalled : LEFT_OUT.gadgetUnreadable);
            continue;
        }
        const row = platform?.get(id);
        if (!row) {
            out(LEFT_OUT.platformMissing);
            continue;
        }
        const p = readInstallState(row.state);
        if (p !== "installed") {
            out(p === "uninstalled" ? LEFT_OUT.platformUninstalled : LEFT_OUT.platformUnreadable);
            continue;
        }
        installed.push(id);
    }
    return { installed, leftOut };
}
export class CompareStopped extends Error {
    name = "CompareStopped";
}
const emptyBuckets = () => Object.fromEntries(BUCKETS.map((b) => [b, 0]));
export function selectOf(meta) {
    const select = {};
    for (const [key, c] of Object.entries(meta.columns)) {
        if (c.file || c.gadgetType === "file")
            select[key] = { fileName: true, mimeType: true, byteSize: true };
        else if (c.gadgetType === "richText")
            select[key] = { markdown: true };
        else if (c.gadgetType === "roleList")
            select[key] = { key: true };
        else
            select[key] = true;
    }
    return select;
}
export function shopOfRow(meta, row) {
    const s = meta.scope;
    const v = s.scope === "root" ? row.id : s.scope === "shop" ? row[s.column] : undefined;
    const id = normaliseValue("belongsTo", v);
    return typeof id === "string" ? id : null;
}
export function sampleShops(ids, n) {
    const sorted = [...ids].sort(byId);
    if (n === "all" || n >= sorted.length)
        return sorted;
    if (n <= 0)
        return [];
    if (n === 1)
        return [sorted[0]];
    const picked = new Set();
    for (let i = 0; i < n; i++)
        picked.add(Math.round((i * (sorted.length - 1)) / (n - 1)));
    return [...picked].sort((a, b) => a - b).map((i) => sorted[i]);
}
function byId(a, b) {
    try {
        const x = BigInt(a);
        const y = BigInt(b);
        return x < y ? -1 : x > y ? 1 : 0;
    }
    catch {
        return a < b ? -1 : a > b ? 1 : 0;
    }
}
const NAME = /^\$?[A-Za-z_][A-Za-z0-9_]*$/;
export function knownNames(manifest, documents = []) {
    const out = new Set(["Query", "PageInfo", "IDFilter", "StringFilter", "FloatFilter", "IntFilter", "BooleanFilter", "DateTimeFilter", "DateFilter", "JSONFilter", "StateFilter", "SingleEnumFilter", "MultiEnumFilter", "SortOrder", "GadgetID", "DateTime", "JSON", "RecordState", "StoredFile", "String", "Int", "Float", "Boolean", "ID",
        "equals", "notEquals", "in", "notIn", "isSet", "lessThan", "lessThanOrEqual", "greaterThan", "greaterThanOrEqual", "before", "after", "startsWith", "inState", "matches", "AND", "OR", "NOT", "first", "last", "sort", "filter", "search", "id", "edges", "node", "cursor", "pageInfo", "Ascending", "Descending", "gadgetMeta"]);
    for (const [model, meta] of Object.entries(manifest.models)) {
        const T = model.charAt(0).toUpperCase() + model.slice(1);
        for (const n of [model, T, `${T}Filter`, `${T}Sort`, `${T}Connection`, `${T}Edge`, `${T}RelationshipFilter`, `${T}HasManyFilter`, `${T}BelongsToFilter`])
            out.add(n);
        for (const c of Object.keys(meta.columns))
            out.add(c);
        for (const r of meta.relations)
            out.add(r.field);
    }
    for (const d of documents)
        for (const m of d.matchAll(/\$?([A-Za-z_][A-Za-z0-9_]*)/g))
            out.add(m[1]);
    return out;
}
function isSchemaName(inner, known) {
    const parts = inner.split(/[.[\]]+/).filter(Boolean);
    return parts.some((p) => !/^\d+$/.test(p)) && parts.every((p) => /^\d+$/.test(p) || (NAME.test(p) && known.has(p.replace(/^\$/, ""))));
}
export function scrubMessage(text, known = new Set()) {
    const keep = (q) => (m, inner) => (isSchemaName(inner, known) ? m : `${q}…${q}`);
    return text
        .replace(/:\/\/[^\s/@]+@/g, "://<login>@")
        .replace(/"((?:[^"\\]|\\.)*)"/g, keep('"'))
        .replace(/'((?:[^'\\]|\\.)*)'/g, keep("'"))
        .replace(/\b\S+@\S+\.\S+\b/g, "<email>")
        .slice(0, 300);
}
export function shopFilterOf(meta, shop) {
    const s = meta.scope;
    if (s.scope === "root")
        return { id: { equals: shop } };
    if (s.scope !== "shop")
        return null;
    if (meta.columns[s.column] && meta.columns[s.column].filterable !== false)
        return { [s.column]: { equals: shop } };
    return { [s.field]: { id: { equals: shop } } };
}
function errorsOf(body, scrub, known) {
    return (body.errors ?? []).map((e) => ({ code: e.extensions?.code ?? "GRAPHQL", message: scrubMessage(scrub(e.message ?? ""), known), ...(e.path ? { path: e.path } : {}) }));
}
const GADGET_DENIED = "GGT_PERMISSION_DENIED";
const KIT_DENIED = "GGT_PERMISSION_DENIED";
const numOrNull = (v) => (typeof v === "number" ? v : null);
function failCase(r, code, reason) {
    r.status = "failed";
    r.code = code;
    r.reason = reason;
}
export async function runCompare(o) {
    const { manifest, source, platform } = o;
    const pageSize = o.pageSize ?? GADGET_MAX_PAGE;
    const say = o.onProgress ?? (() => { });
    const hash = o.hash ?? makeHasher();
    const results = [];
    const pending = [];
    const notes = [
        "The Gadget side reads as the API key, not as a Shop: Gadget's own tenancy filters are not exercised. The Platform's tenancy is checked against Gadget's rows split by Shop.",
        "Actions (GraphQL mutations on Gadget), HTTP routes (/health differs by design) and every admin call in the cases file's skip list are not compared.",
    ];
    const gadgetRows = new Map();
    const platformRows = new Map();
    const sameIds = new Map();
    const unusable = new Map();
    let current = null;
    let adminSample = null;
    let complete = true;
    let error;
    const begin = (r) => {
        results.push(r);
        current = r;
        return r;
    };
    const checkTime = () => {
        if (o.deadline !== undefined && Date.now() > o.deadline)
            throw new CompareStopped("stopped before the Platform login expires: run again for a fresh login");
    };
    const excluded = (meta, row) => {
        const shop = shopOfRow(meta, row);
        return shop !== null && o.excludeShops.has(shop);
    };
    const rowDiff = (model, select, g, p) => {
        if (!g && !p)
            return [];
        if (!g || !p)
            return [{ field: "(row)", gadget: g ? "present" : "absent", platform: p ? "present" : "absent" }];
        return diffFlat(flattenRecord(manifest, model, select, g), flattenRecord(manifest, model, select, p), hash);
    };
    const platformList = async (model, select, principal) => {
        const rows = new Map();
        const seen = new Set();
        let after = null;
        for (;;) {
            const answer = await platformRead(platform, { model, method: "findMany", options: { first: pageSize, ...(after ? { after } : {}), sort: { id: "Ascending" }, select } }, principal);
            if (!answer.ok)
                return { ok: false, code: answer.code };
            const page = answer.data;
            for (const r of page.records)
                rows.set(String(r.id), r);
            if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor)
                return { ok: true, rows };
            if (seen.has(page.pageInfo.endCursor))
                return { ok: false, code: "REPEATED_CURSOR" };
            seen.add(page.pageInfo.endCursor);
            after = page.pageInfo.endCursor;
        }
    };
    try {
        for (const model of o.models) {
            checkTime();
            const meta = manifest.models[model];
            const select = selectOf(meta);
            const result = begin({ case: `list:${model}`, kind: "list", model, status: "same", compared: 0, same: 0, buckets: emptyBuckets() });
            const g = new Map();
            const seen = new Set();
            let after = null;
            let pages = 0;
            let failed;
            for (;;) {
                const call = { model, method: "findMany", options: { first: pageSize, ...(after ? { after } : {}), sort: { id: "Ascending" }, select } };
                const doc = batchDocument([{ alias: "l", call }]);
                const body = await source.query(`list:${model}`, doc.query, doc.variables, 1);
                pages++;
                const conn = body.data?.l;
                const errs = errorsOf(body, (s) => source.scrub(s), knownNames(manifest, [doc.query]));
                if (!conn || errs.length) {
                    failed = errs[0] ?? { code: "NO_DATA", message: "Gadget answered no data" };
                    break;
                }
                for (const { node } of conn.edges)
                    g.set(String(node.id), node);
                if (!conn.pageInfo.hasNextPage || !conn.pageInfo.endCursor)
                    break;
                if (seen.has(conn.pageInfo.endCursor)) {
                    failed = { code: "REPEATED_CURSOR", message: "Gadget answered the same cursor twice" };
                    break;
                }
                seen.add(conn.pageInfo.endCursor);
                after = conn.pageInfo.endCursor;
            }
            if (failed) {
                if (failed.code === GADGET_DENIED) {
                    unusable.set(model, { code: failed.code, status: "skipped" });
                    Object.assign(result, { status: "skipped", code: failed.code, reason: `Gadget's key may not read ${model} (${failed.code})` });
                    say(`compare: ${model}: skipped, the key may not read it (${failed.code})`);
                }
                else {
                    unusable.set(model, { code: failed.code, status: "failed" });
                    failCase(result, failed.code, `Gadget answered an error for the list (${failed.code}): ${failed.message}`);
                    say(`compare: ${model}: FAILED, Gadget answered ${failed.code}`);
                }
                continue;
            }
            const p = await platformList(model, select, INTERNAL);
            if (!p.ok) {
                unusable.set(model, { code: p.code, status: "failed" });
                failCase(result, p.code, `the Platform failed the list (${p.code})`);
                say(`compare: ${model}: FAILED, the Platform answered ${p.code}`);
                continue;
            }
            for (const [id, r] of g)
                if (excluded(meta, r))
                    g.delete(id);
            for (const [id, r] of p.rows)
                if (excluded(meta, r))
                    p.rows.delete(id);
            gadgetRows.set(model, g);
            platformRows.set(model, p.rows);
            say(`compare: ${model}: Gadget ${g.size} rows in ${pages} pages, the Platform ${p.rows.size}`);
            const same = [];
            for (const id of [...new Set([...g.keys(), ...p.rows.keys()])].sort(byId)) {
                result.compared++;
                const fields = rowDiff(model, select, g.get(id), p.rows.get(id));
                if (fields.length)
                    pending.push({ result, model, id, fields });
                else {
                    result.same++;
                    same.push(id);
                }
            }
            sameIds.set(model, same);
        }
        for (const model of o.models) {
            checkTime();
            const meta = manifest.models[model];
            const result = begin({ case: `one:${model}`, kind: "one", model, status: "same", compared: 0, same: 0, buckets: emptyBuckets() });
            const bad = unusable.get(model);
            if (bad) {
                Object.assign(result, { status: bad.status, code: bad.code, reason: `the model's list was ${bad.status} (${bad.code})` });
                continue;
            }
            const g = gadgetRows.get(model);
            const p = platformRows.get(model);
            const sorted = [...g.keys()].sort(byId);
            const pick = new Set();
            if (sorted.length)
                for (const i of [0, sorted.length - 1, Math.floor(sorted.length / 3), Math.floor((2 * sorted.length) / 3)])
                    pick.add(sorted[i]);
            const known = new Set([...g.keys(), ...p.keys()]);
            let missing = [...known].reduce((m, id) => (/^\d+$/.test(id) && BigInt(id) > m ? BigInt(id) : m), 0n) + 1n;
            while (known.has(String(missing)))
                missing++;
            const ids = [...pick, String(missing)];
            const select = selectOf(meta);
            const items = ids.map((id, i) => ({ alias: `r${i}`, call: { model, method: "findOne", id, options: { select } } }));
            const doc = batchDocument(items);
            const body = await source.query(`one:${model}`, doc.query, doc.variables, items.length);
            const errors = errorsOf(body, (s) => source.scrub(s), knownNames(manifest, [doc.query]));
            if (!body.data) {
                const e = errors[0] ?? { code: "NO_DATA", message: "Gadget answered no data" };
                if (e.code === GADGET_DENIED)
                    Object.assign(result, { status: "skipped", code: e.code, reason: `Gadget's key may not read ${model} by id (${e.code})` });
                else
                    failCase(result, e.code, `Gadget answered an error for the reads (${e.code}): ${e.message}`);
                continue;
            }
            const stray = errors.find((e) => !(typeof e.path?.[0] === "string" && ids.some((_, i) => e.path[0] === `r${i}`)));
            if (stray) {
                failCase(result, stray.code, `Gadget answered an error for the reads (${stray.code}): ${stray.message}`);
                continue;
            }
            for (const [i, id] of ids.entries()) {
                const alias = `r${i}`;
                const err = errors.find((e) => e.path?.[0] === alias);
                const gv = body.data[alias] ?? null;
                if (err && !(err.code === "GGT_RECORD_NOT_FOUND" && gv === null)) {
                    if (err.code === GADGET_DENIED)
                        Object.assign(result, { status: "skipped", code: err.code, reason: `Gadget's key may not read ${model} by id (${err.code})` });
                    else
                        failCase(result, err.code, `Gadget answered an error for a read (${err.code}): ${err.message}`);
                    break;
                }
                const answer = await platformRead(platform, { model, method: "findOne", id, options: { select } }, INTERNAL);
                if (!answer.ok) {
                    failCase(result, answer.code, `the Platform failed a read (${answer.code})`);
                    break;
                }
                const pv = answer.data ?? null;
                if ((gv && excluded(meta, gv)) || (pv && excluded(meta, pv)))
                    continue;
                result.compared++;
                const fields = rowDiff(model, select, gv ?? undefined, pv ?? undefined);
                if (fields.length)
                    pending.push({ result, model, id, fields });
                else
                    result.same++;
            }
        }
        const shopRows = gadgetRows.get("shopifyShop");
        const allShops = shopRows ? [...shopRows.keys()].filter((id) => !o.excludeShops.has(id)).sort(byId) : [];
        if (!shopRows)
            notes.push("shopifyShop's list was not read, so no Shop-session case ran.");
        if (!platform.permissions)
            notes.push("No --permissions given: every Shop-session read is refused by the Kit (no grants), so the shop: and admin: cases are skipped.");
        const expected = platform.permissions ? new Grants(platform.permissions) : null;
        const readableGlobals = expected ? expected.readableGlobals(platform.compat.schema.models.values()) : new Set();
        for (const model of o.models) {
            checkTime();
            const meta = manifest.models[model];
            const result = begin({ case: `shop:${model}`, kind: "shop", model, status: "same", compared: 0, same: 0, buckets: emptyBuckets(), shops: 0 });
            const bad = unusable.get(model);
            if (bad) {
                Object.assign(result, { status: bad.status, code: bad.code, reason: `the model's list was ${bad.status} (${bad.code})` });
                continue;
            }
            if (!shopRows || !expected) {
                Object.assign(result, { status: "skipped", reason: !shopRows ? "no Shops read" : "no --permissions given" });
                continue;
            }
            if (meta.scope.scope === "via") {
                Object.assign(result, { status: "skipped", reason: "a via-scoped model: its rows carry no Shop column to split Gadget's by" });
                continue;
            }
            const granted = expected.canRead(model) && (meta.scope.scope !== "global" || readableGlobals.has(model));
            const select = selectOf(meta);
            const g = gadgetRows.get(model);
            const pAll = platformRows.get(model);
            let refusedAsExpected = 0;
            for (const shop of allShops) {
                checkTime();
                result.shops++;
                const mine = await platformList(model, select, { kind: "shop", shopId: shop });
                if (!granted) {
                    if (!mine.ok && mine.code === KIT_DENIED) {
                        refusedAsExpected++;
                        continue;
                    }
                    if (!mine.ok) {
                        failCase(result, mine.code, `the Platform failed a Shop session's read (${mine.code})`);
                        break;
                    }
                    result.compared++;
                    pending.push({ result, model, id: `shop ${shop}`, fields: [{ field: "(read without a grant)", gadget: "refused", platform: `answered ${mine.rows.size} rows` }], force: "read without a grant" });
                    continue;
                }
                if (!mine.ok) {
                    if (mine.code === KIT_DENIED) {
                        result.compared++;
                        pending.push({ result, model, id: `shop ${shop}`, fields: [{ field: "(refused with a grant)", gadget: "granted", platform: mine.code }], force: "refused with a grant" });
                        continue;
                    }
                    failCase(result, mine.code, `the Platform failed a Shop session's read (${mine.code})`);
                    break;
                }
                const want = new Map();
                for (const [id, r] of g)
                    if (meta.scope.scope === "global" || shopOfRow(meta, r) === shop)
                        want.set(id, r);
                for (const id of [...new Set([...want.keys(), ...mine.rows.keys()])].sort(byId)) {
                    result.compared++;
                    const got = mine.rows.get(id);
                    const owner = pAll.get(id) ? shopOfRow(meta, pAll.get(id)) : got ? shopOfRow(meta, got) : null;
                    if (got && meta.scope.scope !== "global" && owner !== shop) {
                        pending.push({ result, model, id, fields: [{ field: "(another Shop's row)", gadget: "absent", platform: "present" }], force: "another Shop's row in a Shop session" });
                        continue;
                    }
                    const fields = rowDiff(model, select, want.get(id), got);
                    const presence = fields.length === 1 && fields[0].field === "(row)" && g.has(id) && pAll.has(id);
                    if (fields.length)
                        pending.push({ result, model, id, fields, ...(presence ? { force: "missing from a Shop session, though both sides hold it" } : {}) });
                    else
                        result.same++;
                }
            }
            if (!granted && result.status !== "failed" && result.compared === 0)
                Object.assign(result, { status: "skipped", reason: `no read grant for a Shop's session: refused for ${refusedAsExpected} of ${result.shops} Shops, as it should be` });
        }
        if (o.cases) {
            const eligible = shopRows ? installedOnBoth(allShops, shopRows, platformRows.get("shopifyShop")) : { installed: [], leftOut: {} };
            const sample = sampleShops(eligible.installed, o.shops);
            if (shopRows) {
                adminSample = { candidates: allShops.length, installed: eligible.installed.length, sampled: sample.length, leftOut: eligible.leftOut };
                const why = Object.entries(eligible.leftOut).map(([w, n]) => `${n} ${w}`).join(", ");
                notes.push(`The admin cases sample Shops installed on both sides: ${eligible.installed.length} of ${allShops.length}${why ? `; left out: ${why}` : ""}.`);
            }
            const calls = o.cases.cases.map((c) => ({ c, call: readCallOf(c) }));
            const perCase = calls.map(({ c, call }) => {
                const r = { case: `admin:${c.site}`, kind: "admin", model: call.model, site: c.site, status: "same", compared: 0, same: 0, buckets: emptyBuckets(), shops: 0 };
                results.push(r);
                return r;
            });
            if (!expected || !shopRows) {
                for (const r of perCase)
                    Object.assign(r, { status: "skipped", reason: !shopRows ? "no Shops read" : "no --permissions given" });
            }
            else {
                say(`compare: admin reads: ${calls.length} cases for ${sample.length} Shops (of ${eligible.installed.length} installed on both sides)`);
                for (const shop of sample) {
                    checkTime();
                    const prepared = calls.map(({ call }, i) => {
                        const r = perCase[i];
                        if (r.status === "failed" || r.status === "skipped")
                            return { i, done: true };
                        const meta = manifest.models[call.model];
                        if (!meta)
                            return { i, skip: `the manifest has no model ${call.model}` };
                        const bad = unusable.get(call.model);
                        if (bad)
                            return { i, skip: `${call.model}'s list was ${bad.status} (${bad.code})`, status: bad.status, code: bad.code };
                        let id = call.id;
                        if (id === RECORD_OF_SHOP) {
                            const rows = [...(gadgetRows.get(call.model)?.values() ?? [])].filter((row) => meta.scope.scope === "global" || shopOfRow(meta, row) === shop);
                            id = rows.map((row) => String(row.id)).sort(byId)[0];
                            if (!id)
                                return { i, done: true };
                        }
                        const own = { ...call, ...(id !== undefined ? { id } : {}) };
                        return { i, own, gadget: forShop(own, shopFilterOf(meta, shop)) };
                    });
                    for (const x of prepared)
                        if ("skip" in x)
                            Object.assign(perCase[x.i], { status: x.status ?? "skipped", reason: x.skip, ...(x.code ? { code: x.code } : {}) });
                    const asked = prepared.filter((x) => "gadget" in x);
                    if (!asked.length)
                        continue;
                    const answers = await askAdmin(shop, asked);
                    for (const x of asked) {
                        const r = perCase[x.i];
                        current = r;
                        const { err, gv } = answers.get(`c${x.i}`);
                        if (err && !(err.code === "GGT_RECORD_NOT_FOUND" && gv == null)) {
                            if (err.code === GADGET_DENIED)
                                Object.assign(r, { status: "skipped", code: err.code, reason: `Gadget's key may not make this read (${err.code})` });
                            else
                                failCase(r, err.code, `Gadget answered an error for the read (${err.code}): ${err.message}`);
                            continue;
                        }
                        const answer = await platformRead(platform, x.own, { kind: "shop", shopId: shop });
                        r.shops++;
                        const byIdCall = x.own.method === "findOne" || x.own.method === "maybeFindOne";
                        const gList = byIdCall ? (gv == null ? [] : [gv]) : (gv?.edges ?? []).map((e) => e.node);
                        if (!answer.ok) {
                            if (answer.code === KIT_DENIED) {
                                r.compared++;
                                pending.push({ result: r, model: x.own.model, id: `shop ${shop}`, fields: [{ field: "(refused)", gadget: `answered ${gList.length} rows`, platform: answer.code }], force: "the Shop's session was refused a read the admin makes" });
                                continue;
                            }
                            failCase(r, answer.code, `the Platform failed the read (${answer.code})`);
                            continue;
                        }
                        const data = answer.data;
                        const pList = x.own.method === "findMany" ? (data.records ?? []) : data == null ? [] : [data];
                        comparePaired(r, x.own, gList, pList, shop);
                        if (x.own.method === "findMany") {
                            const gi = gv?.pageInfo ?? {};
                            const pi = data.pageInfo ?? {};
                            for (const k of ["hasNextPage", "hasPreviousPage"]) {
                                if (Boolean(gi[k]) !== Boolean(pi[k]))
                                    pending.push({ result: r, model: x.own.model, id: `shop ${shop}`, fields: [{ field: `(pageInfo.${k})`, gadget: hash(Boolean(gi[k])), platform: hash(Boolean(pi[k])) }], force: "pageInfo differs" });
                            }
                        }
                    }
                }
                for (const r of perCase)
                    if (r.status === "same" && r.shops === 0)
                        Object.assign(r, { status: "skipped", reason: sample.length ? "no sampled Shop had a row to read" : "no Shop is installed on both sides" });
            }
            for (const s of o.cases.skipped) {
                results.push({ case: `skip:${s.site}`, kind: "skip", model: null, site: s.site, status: "skipped", compared: 0, same: 0, buckets: emptyBuckets(), reason: `${s.call}: ${s.reason}` });
            }
        }
        else
            notes.push("No --cases file given: the App's admin reads were not compared.");
    }
    catch (e) {
        complete = false;
        error = scrubMessage(source.scrub(e.message ?? String(e)));
        if (current && current.status !== "failed")
            failCase(current, e.code ?? (e instanceof CompareStopped ? "STOPPED" : "ERROR"), `the run stopped here: ${error}`);
    }
    async function askAdmin(shop, asked) {
        const out = new Map();
        const send = async (items, bucket) => {
            const doc = batchDocument(items.map((x) => ({ alias: `c${x.i}`, call: x.gadget })));
            const body = await source.query(bucket, doc.query, doc.variables, items.length);
            const errors = errorsOf(body, (t) => source.scrub(t), knownNames(manifest, [doc.query]));
            const aliases = new Set(items.map((x) => `c${x.i}`));
            const stray = errors.find((e) => !(typeof e.path?.[0] === "string" && aliases.has(e.path[0])));
            return { body, errors, stray: stray ?? (!body.data ? (errors[0] ?? { code: "NO_DATA", message: "Gadget answered no data" }) : undefined) };
        };
        const whole = await send(asked, `admin:${shop}`);
        if (whole.stray && asked.length > 1) {
            say(`compare: admin reads for Shop ${shop}: Gadget refused the batch (${whole.stray.code}); asking each read alone`);
            for (const x of asked) {
                const one = await send([x], `admin:${shop}:c${x.i}`);
                const alias = `c${x.i}`;
                const err = one.errors.find((e) => e.path?.[0] === alias) ?? one.stray;
                out.set(alias, { ...(err ? { err: { ...err, message: `${err.message} (this case, sent alone)` } } : {}), gv: one.body.data?.[alias] });
            }
            return out;
        }
        for (const x of asked) {
            const alias = `c${x.i}`;
            const err = whole.errors.find((e) => e.path?.[0] === alias) ?? whole.stray;
            out.set(alias, { ...(err ? { err } : {}), gv: whole.body.data?.[alias] });
        }
        return out;
    }
    function comparePaired(r, call, gList, pList, shop) {
        const select = call.options.select;
        const hasIds = [...gList, ...pList].every((x) => x.id !== undefined && x.id !== null);
        const fullG = gadgetRows.get(call.model);
        const fullP = platformRows.get(call.model);
        if (!hasIds) {
            for (let k = 0; k < Math.max(gList.length, pList.length); k++) {
                r.compared++;
                const fields = rowDiff(call.model, select, gList[k], pList[k]);
                if (fields.length)
                    pending.push({ result: r, model: call.model, id: `shop ${shop} #${k}`, fields, force: "a read without ids, paired by position" });
                else
                    r.same++;
            }
            return;
        }
        const g = new Map(gList.map((x) => [String(x.id), x]));
        const p = new Map(pList.map((x) => [String(x.id), x]));
        for (const id of [...new Set([...g.keys(), ...p.keys()])].sort(byId)) {
            r.compared++;
            const fields = rowDiff(call.model, select, g.get(id), p.get(id));
            const presence = fields.length === 1 && fields[0].field === "(row)" && !!fullG?.has(id) && !!fullP?.has(id);
            if (fields.length)
                pending.push({ result: r, model: call.model, id, fields, ...(presence ? { force: "missing from the read, though both sides hold the row" } : {}) });
            else
                r.same++;
        }
        const gOrder = gList.map((x) => String(x.id)).filter((id) => p.has(id));
        const pOrder = pList.map((x) => String(x.id)).filter((id) => g.has(id));
        if (gOrder.join(",") !== pOrder.join(",")) {
            pending.push({ result: r, model: call.model, id: `shop ${shop}`, fields: [{ field: "(order)", gadget: hash(gOrder), platform: hash(pOrder) }], force: "the rows both sides returned come in another order" });
        }
    }
    const ledger = { available: false, models: {} };
    const perModel = new Map();
    let facts = new Map();
    try {
        const all = await loadLedger(platform.db, o.app);
        ledger.available = all.available;
        if (all.reason)
            ledger.reason = all.reason;
        const byModel = new Map();
        for (const x of pending)
            if (!x.force && /^\d+$/.test(x.id))
                (byModel.get(x.model) ?? byModel.set(x.model, new Set()).get(x.model)).add(x.id);
        for (const model of new Set([...o.models, ...byModel.keys()])) {
            let trusted = all.available;
            let reason = all.reason;
            let checked;
            if (trusted && !all.importedAt.has(model)) {
                trusted = false;
                reason = `kit.export_progress has no row for ${model}`;
            }
            if (trusted && byModel.has(model)) {
                const ids = sameIds.get(model) ?? [];
                const sample = ids.length <= 25 ? ids : Array.from({ length: 25 }, (_, i) => ids[Math.floor((i * (ids.length - 1)) / 24)]);
                const v = await verifyLedger(platform.db, manifest, o.app, model, sample);
                trusted = v.ok;
                checked = v.checked;
                if (!v.ok)
                    reason = v.reason;
            }
            perModel.set(model, { redactedShops: all.redactedShops, importedAt: all.importedAt.get(model) ?? null, available: trusted, rows: all.available, ...(reason ? { reason } : {}) });
            if (byModel.has(model) || !trusted)
                ledger.models[model] = { trusted, ...(reason ? { reason } : {}), ...(checked !== undefined ? { checked } : {}) };
        }
        if (all.available)
            for (const [model, ids] of byModel)
                facts.set(model, await rowLedger(platform.db, manifest, o.app, model, [...ids]));
    }
    catch (e) {
        facts = new Map();
        ledger.available = false;
        ledger.reason = `the ledger could not be read (${e.code ?? scrubMessage(e.message)})`;
        perModel.clear();
    }
    if (!ledger.available)
        notes.push(`WARNING: differences are not explained by the ledger: ${ledger.reason}.`);
    for (const [model, l] of Object.entries(ledger.models))
        if (!l.trusted && ledger.available)
            notes.push(`WARNING: ${model}'s differences are not explained: ${l.reason}.`);
    const details = [];
    for (const x of pending) {
        const meta = manifest.models[x.model];
        const g = gadgetRows.get(x.model)?.get(x.id);
        const p = platformRows.get(x.model)?.get(x.id);
        const f = facts.get(x.model)?.get(x.id);
        const updated = g ? normaliseValue("dateTime", g.updatedAt) : null;
        const l = perModel.get(x.model) ?? { redactedShops: new Set(), importedAt: null, available: false };
        const bucket = x.force || !/^\d+$/.test(x.id)
            ? "different"
            : classify({
                shopId: (g && shopOfRow(meta, g)) ?? (p && shopOfRow(meta, p)) ?? null,
                onPlatform: p !== undefined,
                onGadget: g !== undefined,
                gadgetUpdatedAt: typeof updated === "number" ? updated : null,
                ledger: f?.ledger ?? null,
                platformDigest: f?.platformDigest ?? null,
                conflict: f?.conflict ?? null,
                gadgetShopifyUpdatedAt: g ? numOrNull(normaliseValue("dateTime", g.shopifyUpdatedAt)) : null,
                platformShopifyUpdatedAt: p ? numOrNull(normaliseValue("dateTime", p.shopifyUpdatedAt)) : null,
            }, l);
        x.result.buckets[bucket]++;
        for (const d of x.fields)
            details.push({ case: x.result.case, model: x.model, id: x.id, field: d.field, reason: bucket, gadget: d.gadget, platform: d.platform });
    }
    const totals = { same: 0, explained: 0, different: 0, skipped: 0, failed: 0, rowsDifferent: 0, rowsExplained: 0 };
    for (const r of results) {
        const unexplained = [...UNEXPLAINED].reduce((n, b) => n + r.buckets[b], 0);
        const explained = BUCKETS.filter((b) => EXPLAINED.has(b)).reduce((n, b) => n + r.buckets[b], 0);
        if (r.status !== "failed" && r.status !== "skipped")
            r.status = unexplained ? "different" : explained ? "explained" : "same";
        else if (r.status === "skipped" && unexplained)
            r.status = "different";
        totals.rowsDifferent += unexplained;
        totals.rowsExplained += explained;
        totals[r.status]++;
    }
    return { complete, ...(error ? { error } : {}), cases: results, details, notes, ledger, totals, adminSample };
}
