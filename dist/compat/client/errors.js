export const QUOTED_VALUES = Symbol.for("glow-kit.quotedValues");
export const DATABASE_TEXT = Symbol.for("glow-kit.databaseText");
export function isDatabaseText(value) {
    return !!value && typeof value === "object" && value[DATABASE_TEXT] === true;
}
export function carryQuotedValues(from, to) {
    if (!to || typeof to !== "object")
        return to;
    const values = from && typeof from === "object" ? from[QUOTED_VALUES] : undefined;
    if (Array.isArray(values) && values.length) {
        Object.defineProperty(to, QUOTED_VALUES, { value: values, configurable: true });
    }
    if (isDatabaseText(from))
        Object.defineProperty(to, DATABASE_TEXT, { value: true, configurable: true });
    return to;
}
export class KitGraphQLError extends Error {
    name = "GraphQLError";
    extensions;
    path;
    constructor(wire, path) {
        super(wire.message);
        this.extensions = { ...wire.extensions };
        this.path = path;
    }
}
export class CombinedError extends Error {
    name = "CombinedError";
    graphQLErrors;
    networkError;
    response;
    constructor(input) {
        const graphQLErrors = (input.graphQLErrors ?? []).map((e) => new KitGraphQLError(e));
        const message = input.networkError
            ? `[Network] ${input.networkError.message}`
            : graphQLErrors.map((e) => `[GraphQL] ${e.message}`).join("\n");
        super(message);
        this.graphQLErrors = graphQLErrors;
        this.networkError = input.networkError;
        this.response = input.response;
    }
}
export class GadgetClientError extends Error {
    code;
    statusCode;
    causedByClient;
    constructor(message, code, statusCode, causedByClient) {
        super(message);
        this.code = code;
        this.statusCode = statusCode;
        this.causedByClient = causedByClient;
    }
}
export class GadgetNotFoundError extends GadgetClientError {
    name = "RecordNotFoundError";
    constructor(dataPath) {
        super(`Record Not Found Error: Gadget API returned no data at ${dataPath}`, "GGT_RECORD_NOT_FOUND", 404, false);
    }
}
export class GadgetOperationError extends GadgetClientError {
    name = "GadgetOperationError";
    constructor(message, code, statusCode = 400) {
        super(message, code, statusCode, false);
    }
}
export class InvalidRecordError extends GadgetClientError {
    name = "InvalidRecordError";
    validationErrors;
    modelApiIdentifier;
    record;
    constructor(message, validationErrors, modelApiIdentifier, record) {
        super(message, "GGT_INVALID_RECORD", 422, false);
        this.validationErrors = validationErrors;
        this.modelApiIdentifier = modelApiIdentifier;
        this.record = record;
    }
}
export function clientErrorOf(body) {
    const first = body.errors[0];
    if (body.kind === "invalidRecord" && first) {
        return carryQuotedValues(body, new InvalidRecordError(first.message, body.validationErrors ?? [], body.model));
    }
    if (body.kind === "operation" && first) {
        return carryQuotedValues(body, new GadgetOperationError(first.message, first.extensions.code ?? "GGT_UNKNOWN", first.extensions.statusCode ?? 400));
    }
    return carryQuotedValues(body, new CombinedError({ graphQLErrors: body.errors }));
}
