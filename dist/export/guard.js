import { Kind, parse } from "graphql";
export class RefusedError extends Error {
    name = "RefusedError";
}
export function gadgetOrigin(app, environment = "development") {
    if (!/^[a-z0-9-]+$/.test(app))
        throw new RefusedError(`refused: ${JSON.stringify(app)} is not an App slug`);
    if (!/^[a-z][a-z0-9-]*$/.test(environment))
        throw new RefusedError(`refused: ${JSON.stringify(environment)} is not an environment name`);
    return environment === "production" ? `https://${app}.gadget.app` : `https://${app}--${environment}.gadget.app`;
}
export function developmentOrigin(app) {
    return gadgetOrigin(app, "development");
}
export function assertReadOnlyDocument(query, operationName) {
    if (typeof query !== "string")
        throw new RefusedError("refused: GraphQL document is not a string");
    let doc;
    try {
        doc = parse(query);
    }
    catch (e) {
        throw new RefusedError(`refused: GraphQL document does not parse (${e.message.split("\n")[0]})`);
    }
    const ops = [];
    for (const def of doc.definitions) {
        if (def.kind === Kind.OPERATION_DEFINITION)
            ops.push(def);
        else if (def.kind !== Kind.FRAGMENT_DEFINITION)
            throw new RefusedError(`refused: ${def.kind} in a document sent to Gadget`);
    }
    if (ops.length === 0)
        throw new RefusedError("refused: GraphQL document has no operation");
    for (const op of ops) {
        if (op.operation !== "query")
            throw new RefusedError(`refused: only queries may be sent to Gadget, found a ${op.operation}`);
    }
    if (operationName !== undefined && operationName !== null) {
        if (typeof operationName !== "string" || !ops.some((op) => op.name?.value === operationName)) {
            throw new RefusedError(`refused: operationName ${JSON.stringify(operationName)} does not name a query in the document`);
        }
    }
}
export function assertReadOnlyRequest(url, init, origin) {
    const u = new URL(url);
    if (u.origin !== origin)
        throw new RefusedError(`refused: ${u.origin} is not ${origin}`);
    if (u.pathname !== "/api/graphql")
        throw new RefusedError(`refused: path ${u.pathname} is not /api/graphql`);
    if ((init.method ?? "GET").toUpperCase() !== "POST")
        throw new RefusedError("refused: only POST /api/graphql");
    if (typeof init.body !== "string")
        throw new RefusedError("refused: request body is not a JSON string");
    let body;
    try {
        body = JSON.parse(init.body);
    }
    catch {
        throw new RefusedError("refused: request body is not JSON");
    }
    const ops = Array.isArray(body) ? body : [body];
    if (ops.length === 0)
        throw new RefusedError("refused: empty batch");
    for (const op of ops) {
        if (!op || typeof op !== "object")
            throw new RefusedError("refused: request body is not a GraphQL request");
        const { query, operationName } = op;
        assertReadOnlyDocument(query, operationName);
    }
}
export function makeGuardedFetch(origin, doFetch = fetch) {
    return async function guardedFetch(url, init = {}) {
        assertReadOnlyRequest(url, init, origin);
        return doFetch(url, { ...init, redirect: "error" });
    };
}
const READER = /^(?:find|maybeFind)(?:Many|First|One|By[A-Z]\w*)$/;
export function assertReaderMethod(method) {
    if (typeof method !== "string" || !READER.test(method))
        throw new RefusedError(`refused: ${JSON.stringify(method)} is not a find*/maybeFind* reader`);
}
