import { pluralOf } from "../compat/client/facade.js";
import { FIELD_ARGS_KEY } from "../compat/client/wire.js";
import { CasesError } from "./cases.js";
const upperFirst = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const FIELD = /^[A-Za-z_][A-Za-z0-9_]*$/;
function literal(v) {
    if (typeof v === "number" && Number.isFinite(v))
        return String(v);
    if (typeof v === "string")
        return JSON.stringify(v);
    throw new CasesError(`a nested $args value must be a number or a string`);
}
export function selectionOf(select, typename) {
    if (!select || typeof select !== "object" || Array.isArray(select))
        throw new CasesError("select must be an object");
    const parts = [];
    for (const [k, v] of Object.entries(select)) {
        if (k === FIELD_ARGS_KEY || !v)
            continue;
        if (!FIELD.test(k))
            throw new CasesError(`${JSON.stringify(k)} is not a field name`);
        if (v === true) {
            parts.push(k);
            continue;
        }
        if (typeof v !== "object" || Array.isArray(v))
            throw new CasesError(`select.${k} must be true or an object`);
        const args = v[FIELD_ARGS_KEY];
        const argText = args && Object.keys(args).length ? `(${Object.entries(args).map(([a, av]) => `${a}: ${literal(av)}`).join(", ")})` : "";
        parts.push(`${k}${argText} { ${selectionOf(v, false)} }`);
    }
    if (typename)
        parts.push("__typename");
    return parts.join(" ");
}
export function buildRead(call, prefix = "") {
    const v = (name) => (prefix ? `${prefix}_${name}` : name);
    const o = call.options;
    const select = selectionOf(o.select, true);
    if (call.method === "findOne" || call.method === "maybeFindOne") {
        if (call.id === undefined)
            throw new CasesError(`${call.model}.${call.method} needs an id`);
        return { name: call.model, field: `${call.model}(id: $${v("id")}) { ${select} }`, varDefs: [`$${v("id")}: GadgetID!`], variables: { [v("id")]: call.id }, shape: "record" };
    }
    const first = call.method === "findMany" ? o : { ...o, first: 1, last: undefined };
    const plural = pluralOf(call.model);
    const type = upperFirst(call.model);
    const defs = [
        ["after", "String"],
        ["first", "Int"],
        ["before", "String"],
        ["last", "Int"],
    ];
    if (first.sort)
        defs.push(["sort", `[${type}Sort!]`]);
    if (first.filter)
        defs.push(["filter", `[${type}Filter!]`]);
    if (first.search)
        defs.push(["search", "String"]);
    const variables = {};
    for (const [name] of defs)
        if (first[name] !== undefined)
            variables[v(name)] = first[name];
    const args = defs.map(([name]) => `${name}: $${v(name)}`).join(", ");
    return {
        name: plural,
        field: `${plural}(${args}) { pageInfo { hasNextPage hasPreviousPage startCursor endCursor } edges { cursor node { ${select} } } }`,
        varDefs: defs.map(([name, t]) => `$${v(name)}: ${t}`),
        variables,
        shape: "connection",
    };
}
export function documentOf(call) {
    const b = buildRead(call);
    const query = `query ${b.name}(${b.varDefs.join(", ")}) { ${b.field} gadgetMeta { hydrations(modelName: ${JSON.stringify(call.model)}) } }`;
    return { query, variables: b.variables, operationName: b.name };
}
export function batchDocument(items, name = "compare") {
    const defs = [];
    const variables = {};
    const fields = [];
    const built = new Map();
    for (const { alias, call } of items) {
        if (!FIELD.test(alias))
            throw new CasesError(`bad alias ${JSON.stringify(alias)}`);
        const b = buildRead(call, alias);
        built.set(alias, b);
        defs.push(...b.varDefs);
        Object.assign(variables, b.variables);
        fields.push(`${alias}: ${b.field}`);
    }
    const query = `query ${name}${defs.length ? `(${defs.join(", ")})` : ""} { ${fields.join(" ")} }`;
    return { query, variables, built };
}
export function forShop(call, shopFilter) {
    if (!shopFilter || call.method === "findOne" || call.method === "maybeFindOne")
        return call;
    const own = call.options.filter;
    const filter = own === undefined ? shopFilter : Array.isArray(own) ? [...own, shopFilter] : [own, shopFilter];
    return { ...call, options: { ...call.options, filter } };
}
