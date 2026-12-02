import { developmentEndpoint } from "../codegen/introspect.js";
export const GADGET_MAX_PAGE = 250;
export const MAX_RETRY_WAIT_MS = 60_000;
export const REQUEST_TIMEOUT_MS = 60_000;
export const CREDITS_PER_REQUEST = 0.1;
export const CREDITS_PER_DB_READ = 0.05;
export const CREDITS_BASIS = "estimate: 0.1 credit per request + 0.05 per DB read, Gadget's documented pricing; not reconciled against Gadget's usage dashboard";
export function estimateCredits(requests, dbReads) {
    return Math.round((requests * CREDITS_PER_REQUEST + dbReads * CREDITS_PER_DB_READ) * 1000) / 1000;
}
export function isGadgetUrl(url) {
    try {
        const host = new URL(url).hostname.toLowerCase();
        return host === "gadget.app" || host === "gadget.dev" || host.endsWith(".gadget.app") || host.endsWith(".gadget.dev");
    }
    catch {
        return false;
    }
}
export function gadgetEndpoint(app, environment = "development") {
    if (!/^[a-z][a-z0-9-]*$/.test(environment))
        throw new GadgetSourceError(`bad environment name ${JSON.stringify(environment)}`);
    if (environment === "development")
        return developmentEndpoint(app);
    if (!/^[a-z][a-z0-9-]*$/.test(app))
        throw new GadgetSourceError(`bad app id ${JSON.stringify(app)}`);
    return environment === "production" ? `https://${app}.gadget.app/api/graphql` : `https://${app}--${environment}.gadget.app/api/graphql`;
}
export class GadgetSourceError extends Error {
    code;
    constructor(message, code) {
        super(message);
        this.code = code;
        this.name = "GadgetSourceError";
    }
}
const upperFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const MODEL_NAME = /^[a-z][A-Za-z0-9]*$/;
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
function assertModel(model) {
    if (!MODEL_NAME.test(model))
        throw new GadgetSourceError(`bad model name ${JSON.stringify(model)}`);
}
export function assertQueryDocument(query) {
    if (!/^\s*(query\b[^{]*)?\{/.test(query) || /\b(mutation|subscription)\b/i.test(query))
        throw new GadgetSourceError("the Gadget export source sends read-only queries only");
}
export class GadgetInternalSource {
    label;
    endpoint;
    #key;
    #fetch;
    #attempts;
    #backoffMs;
    #spacingMs;
    #sleep;
    #timeoutMs;
    #requests = {};
    #dbReads = 0;
    #gate;
    #queue = Promise.resolve();
    #plurals;
    #verified = false;
    #environment;
    #unsortable = new Set();
    constructor(opts) {
        if (!opts.key?.trim())
            throw new GadgetSourceError("no Gadget API key given");
        this.#environment = opts.environment ?? "development";
        this.endpoint = gadgetEndpoint(opts.app, this.#environment);
        this.label = `${opts.app} ${this.#environment} (Gadget Internal API)`;
        this.#key = opts.key.trim();
        this.#fetch = opts.fetch ?? fetch;
        this.#attempts = Math.max(1, opts.attempts ?? 6);
        this.#backoffMs = Math.max(0, opts.backoffMs ?? 500);
        this.#spacingMs = Math.max(0, opts.spacingMs ?? 0);
        this.#sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
        this.#timeoutMs = Math.max(1, opts.timeoutMs ?? REQUEST_TIMEOUT_MS);
    }
    requests() {
        return { ...this.#requests };
    }
    setRequestGate(gate) {
        this.#gate = gate;
    }
    dbReads() {
        return this.#dbReads;
    }
    #scrub(text) {
        return text.split(this.#key).join("<key>");
    }
    #gql(bucket, query, variables) {
        assertQueryDocument(query);
        const run = this.#queue.then(() => this.#send(bucket, query, variables));
        this.#queue = run.catch(() => { });
        return run;
    }
    async #send(bucket, query, variables) {
        for (let attempt = 1;; attempt++) {
            if (this.#spacingMs)
                await this.#sleep(this.#spacingMs);
            this.#gate?.();
            this.#requests[bucket] = (this.#requests[bucket] ?? 0) + 1;
            let res;
            let failure;
            try {
                res = await this.#fetch(this.endpoint, {
                    method: "POST",
                    redirect: "error",
                    signal: AbortSignal.timeout(this.#timeoutMs),
                    headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${this.#key}` },
                    body: JSON.stringify(variables ? { query, variables } : { query }),
                });
            }
            catch (error) {
                failure = error;
            }
            let body;
            let text = "";
            if (res) {
                text = await res.text().catch(() => "");
                try {
                    body = JSON.parse(text);
                }
                catch {
                    body = undefined;
                }
            }
            const rateLimited = res?.status === 429 || Boolean(body?.errors?.some((e) => e.extensions?.code === "GGT_RATE_LIMIT" || /GGT_RATE_LIMIT|rate limit/i.test(e.message)));
            const retryable = failure !== undefined || rateLimited || (res !== undefined && res.status >= 500 && !body?.data);
            if (retryable && attempt < this.#attempts) {
                const retryAfter = Number(res?.headers.get("retry-after"));
                const wait = Math.min(MAX_RETRY_WAIT_MS, Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.#backoffMs * 2 ** (attempt - 1));
                await this.#sleep(wait);
                continue;
            }
            if (failure !== undefined)
                throw new GadgetSourceError(`Gadget request failed: ${this.#scrub(String(failure.message ?? failure))}`);
            if (!body)
                throw new GadgetSourceError(`Gadget answered HTTP ${res.status} with no JSON: ${this.#scrub(text.slice(0, 200))}`);
            if (res.status === 401 || res.status === 403)
                throw new GadgetSourceError(`Gadget refused the key (HTTP ${res.status})`, "GGT_UNAUTHENTICATED");
            if (rateLimited)
                throw new GadgetSourceError("Gadget kept rate-limiting the export", "GGT_RATE_LIMIT");
            return body;
        }
    }
    #fail(what, body) {
        const first = body.errors?.[0];
        throw new GadgetSourceError(`${what}: ${this.#scrub((body.errors ?? []).map((e) => e.message).join("; ").slice(0, 400) || "no data")}`, first?.extensions?.code);
    }
    #meta() {
        return this.#verified ? "" : " gadgetMeta { environmentSlug }";
    }
    #checkMeta(data) {
        if (this.#verified)
            return;
        const slug = data?.gadgetMeta?.environmentSlug;
        if (slug !== this.#environment)
            throw new GadgetSourceError(`refusing to read: the endpoint reports environment ${JSON.stringify(slug)}, not ${JSON.stringify(this.#environment)}`);
        this.#verified = true;
    }
    async count(models) {
        models.forEach(assertModel);
        const aliases = models.map((m, i) => `m${i}: ${m}GellyView(query: "{ count(id) }")`).join(" ");
        const body = await this.#gql("_count", `query {${this.#meta()} ${aliases} }`);
        if (!body.data)
            this.#fail("count", body);
        this.#checkMeta(body.data);
        this.#dbReads += models.length;
        const out = {};
        models.forEach((m, i) => {
            const v = body.data[`m${i}`];
            const n = v ? Number(Object.values(v)[0]) : NaN;
            out[m] = Number.isFinite(n) ? n : null;
        });
        return out;
    }
    async query(bucket, query, variables, dbReads) {
        const body = await this.#gql(bucket, query, variables);
        if (!this.#verified)
            this.#checkMeta(body.data);
        if (body.data)
            this.#dbReads += Math.max(0, dbReads);
        return body;
    }
    timedQuery(bucket, query, variables, dbReads, timeoutMs) {
        assertQueryDocument(query);
        if (!this.#verified)
            throw new GadgetSourceError("timing needs a verified source: ask one query first");
        const run = this.#queue.then(async () => {
            this.#gate?.();
            this.#requests[bucket] = (this.#requests[bucket] ?? 0) + 1;
            const t0 = performance.now();
            try {
                const res = await this.#fetch(this.endpoint, {
                    method: "POST",
                    redirect: "error",
                    signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
                    headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${this.#key}` },
                    body: JSON.stringify(variables ? { query, variables } : { query }),
                });
                const text = await res.text();
                const ms = performance.now() - t0;
                if (res.status < 200 || res.status > 299)
                    return { ms, ok: false, code: `http_${res.status}` };
                let body;
                try {
                    body = JSON.parse(text);
                }
                catch {
                    return { ms, ok: false, code: "no_json" };
                }
                if (body.errors?.length)
                    return { ms, ok: false, code: `graphql_${String(body.errors[0]?.extensions?.code ?? "ERROR").replace(/[^A-Z0-9_]/gi, "").slice(0, 40)}` };
                if (!body.data)
                    return { ms, ok: false, code: "no_data" };
                this.#dbReads += Math.max(0, dbReads);
                return { ms, ok: true };
            }
            catch (error) {
                const name = error?.name;
                return { ms: performance.now() - t0, ok: false, code: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network" };
            }
        });
        this.#queue = run.catch(() => { });
        return run;
    }
    scrub(text) {
        return this.#scrub(text);
    }
    async listPage(model, opts) {
        assertModel(model);
        for (const id of opts.ids ?? [])
            if (!/^\d{1,20}$/.test(id))
                throw new GadgetSourceError(`bad record id ${JSON.stringify(id)}`);
        const where = opts.ids ? `, filter: [{ id: { in: [${opts.ids.map((i) => JSON.stringify(i)).join(", ")}] } }]` : "";
        if (!Number.isInteger(opts.first) || opts.first < 1 || opts.first > GADGET_MAX_PAGE)
            throw new GadgetSourceError(`page size must be 1..${GADGET_MAX_PAGE}`);
        for (const f of opts.select)
            if (!FIELD_NAME.test(f))
                throw new GadgetSourceError(`bad field name ${JSON.stringify(f)}`);
        const field = `list${upperFirst(model)}`;
        const sorted = !this.#unsortable.has(model);
        const query = `query ($first: Int!, $after: String, $select: [String!]) {${this.#meta()} internal { ${field}(first: $first, after: $after, select: $select${where}${sorted ? ", sort: [{ id: Ascending }]" : ""}) { edges { node } pageInfo { hasNextPage endCursor } } } }`;
        const body = await this.#gql(model, query, {
            first: opts.first,
            after: opts.after,
            select: opts.select,
        });
        if (sorted && !body.data?.internal?.[field] && body.errors?.some((e) => /Unknown argument "sort"/.test(e.message))) {
            this.#unsortable.add(model);
            return this.listPage(model, opts);
        }
        const conn = body.data?.internal?.[field];
        if (!conn || body.errors?.length)
            this.#fail(`${model}: list page`, body);
        this.#checkMeta(body.data);
        this.#dbReads++;
        return { rows: conn.edges.map((e) => e.node), endCursor: conn.pageInfo.endCursor, hasNextPage: conn.pageInfo.hasNextPage };
    }
    #pluralOf(model) {
        this.#plurals ??= this.#gql("_schema", `query { __type(name: "Query") { fields { name type { name ofType { name } } } } }`).then((body) => {
            if (!body.data?.__type)
                this.#fail("schema", body);
            const map = new Map();
            for (const f of body.data.__type.fields) {
                const typeName = f.type.name ?? f.type.ofType?.name ?? "";
                const m = /^(.+)Connection$/.exec(typeName);
                if (m)
                    map.set(m[1], f.name);
            }
            return map;
        });
        this.#plurals.catch(() => (this.#plurals = undefined));
        return this.#plurals.then((map) => {
            const plural = map.get(upperFirst(model));
            if (!plural)
                throw new GadgetSourceError(`the API has no list field for ${model}`);
            return plural;
        });
    }
    async fileUrls(model, fields, ids) {
        assertModel(model);
        for (const f of fields)
            if (!FIELD_NAME.test(f))
                throw new GadgetSourceError(`bad field name ${JSON.stringify(f)}`);
        const out = new Map();
        if (!ids.length || !fields.length)
            return out;
        const plural = await this.#pluralOf(model);
        const selection = fields.map((f) => `${f} { url fileName mimeType byteSize }`).join(" ");
        for (let i = 0; i < ids.length; i += GADGET_MAX_PAGE) {
            const chunk = ids.slice(i, i + GADGET_MAX_PAGE);
            const query = `query ($ids: [GadgetID!], $first: Int!) { ${plural}(first: $first, filter: [{ id: { in: $ids } }]) { edges { node { id ${selection} } } } }`;
            const body = await this.#gql(model, query, { ids: chunk, first: chunk.length });
            const conn = body.data?.[plural];
            if (!conn || body.errors?.length)
                this.#fail(`${model}: file URLs`, body);
            this.#dbReads++;
            for (const { node } of conn.edges) {
                const rec = {};
                for (const f of fields) {
                    const v = node[f];
                    rec[f] = v?.url ? { url: v.url, fileName: v.fileName ?? null, mimeType: v.mimeType ?? null, byteSize: v.byteSize ?? null } : null;
                }
                out.set(String(node.id), rec);
            }
        }
        return out;
    }
}
