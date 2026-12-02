import { upperFirstName } from "./snapshot.js";
const REF = "kind name ofType { kind name ofType { kind name ofType { kind name ofType { kind name } } } }";
export function unwrap(ref) {
    let list = false;
    let nonNull = false;
    let cur = ref;
    let depth = 0;
    while (cur && (cur.kind === "NON_NULL" || cur.kind === "LIST")) {
        if (cur.kind === "LIST")
            list = true;
        else if (depth === 0)
            nonNull = true;
        cur = cur.ofType;
        depth++;
    }
    if (!cur?.name)
        throw new Error("unreadable GraphQL type reference");
    const kind = cur.kind === "SCALAR" && /Enum$/.test(cur.name) ? "ENUM" : cur.kind === "SCALAR" || cur.kind === "ENUM" || cur.kind === "OBJECT" ? cur.kind : "OTHER";
    return { type: cur.name, kind, ...(list ? { list: true } : {}), ...(nonNull ? { nonNull: true } : {}) };
}
async function gql(endpoint, key, query, fetchImpl) {
    if (!/^\s*\{[\s\S]*\}\s*$/.test(query) || /\b(mutation|subscription)\b/i.test(query))
        throw new Error("introspection sends read-only queries only");
    const res = await fetchImpl(endpoint, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key}` }, body: JSON.stringify({ query }) });
    if (!res.ok)
        throw new Error(`introspection failed: HTTP ${res.status}`);
    const body = (await res.json());
    if (body.errors?.length)
        throw new Error(`introspection failed: ${body.errors.map((e) => e.message).join("; ").slice(0, 300)}`);
    return body.data;
}
export function developmentEndpoint(app) {
    if (!/^[a-z][a-z0-9-]*$/.test(app))
        throw new Error(`bad app id ${JSON.stringify(app)}`);
    return `https://${app}--development.gadget.app/api/graphql`;
}
export async function introspectApp(opts) {
    const fetchImpl = opts.fetchImpl ?? fetch;
    const endpoint = developmentEndpoint(opts.app);
    const models = {};
    const query = `{ ${opts.models.map((m, i) => `q${i}: __type(name: ${JSON.stringify(upperFirstName(m))}) { name fields { name type { ${REF} } } }`).join(" ")} }`;
    const data = await gql(endpoint, opts.key, query, fetchImpl);
    opts.models.forEach((m, i) => {
        const t = data[`q${i}`];
        if (!t)
            throw new Error(`the development environment has no model ${m}`);
        models[m] = Object.fromEntries(t.fields.filter((f) => f.name !== "_all").map((f) => [f.name, unwrap(f.type)]));
    });
    const sorted = Object.fromEntries(Object.entries(models).sort(([a], [b]) => a.localeCompare(b)).map(([m, f]) => [m, f]));
    const inputTypes = {};
    if (opts.includeInputs) {
        const roots = new Set(opts.models.map(upperFirstName));
        for (const fields of Object.values(models)) {
            for (const field of Object.values(fields)) {
                const connection = /^(.+)Connection$/.exec(field.type);
                if (connection)
                    roots.add(connection[1]);
            }
        }
        const pending = [...roots].flatMap((name) => [`${name}Filter`, `${name}Sort`]);
        const visited = new Set(["String", "Int", "Float", "Boolean", "ID"]);
        const reference = (ref) => {
            if (ref.kind === "NON_NULL")
                return `${reference(ref.ofType)}!`;
            if (ref.kind === "LIST")
                return `[${reference(ref.ofType)}]`;
            if (!ref.name)
                throw new Error("unreadable input type reference");
            pending.push(ref.name);
            return ref.name;
        };
        while (pending.length) {
            const name = pending.shift();
            if (visited.has(name))
                continue;
            visited.add(name);
            if (visited.size > 2048)
                throw new Error("input introspection exceeds 2048 types");
            const answer = await gql(endpoint, opts.key, `{ input: __type(name: ${JSON.stringify(name)}) { kind inputFields { name type { ${REF} } } enumValues { name } } }`, fetchImpl);
            const t = answer.input;
            if (!t)
                throw new Error(`the development environment has no input type ${name}`);
            if (t.kind === "INPUT_OBJECT")
                inputTypes[name] = { kind: "INPUT_OBJECT", fields: Object.fromEntries((t.inputFields ?? []).map((f) => [f.name, reference(f.type)])) };
            else if (t.kind === "ENUM")
                inputTypes[name] = { kind: "ENUM", values: (t.enumValues ?? []).map((v) => v.name) };
            else if (t.kind === "SCALAR")
                inputTypes[name] = { kind: "SCALAR" };
            else
                throw new Error(`unexpected input dependency ${name}: ${t.kind}`);
        }
    }
    return { ...(opts.includeInputs ? { inputTypes } : {}), app: opts.app, environment: "development", introspectedAt: (opts.now ?? new Date()).toISOString().slice(0, 10), models: sorted };
}
export function fillFromDonor(snapshot, donor, declared) {
    const filled = {};
    for (const [model, fields] of Object.entries(declared)) {
        const have = snapshot.models[model];
        const from = donor.models[model];
        if (!have || !from)
            continue;
        for (const f of fields) {
            if (have[f] || !from[f])
                continue;
            have[f] = structuredClone(from[f]);
            (filled[model] ??= []).push(f);
        }
    }
    if (Object.keys(filled).length)
        snapshot.filledFrom = { app: donor.app, introspectedAt: donor.introspectedAt, fields: filled };
}
