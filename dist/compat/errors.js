import { carryQuotedValues, DATABASE_TEXT, isDatabaseText, QUOTED_VALUES } from "./client/errors.js";
import { isFromDatabase, PoolAcquisitionError } from "../db/database.js";
export class KitApiError extends Error {
    status;
    body;
    constructor(status, body) {
        super(body.errors.map((e) => e.message).join("\n"));
        this.name = "KitApiError";
        this.status = status;
        this.body = body;
    }
}
function wire(message, statusCode, code) {
    return code ? { message, extensions: { statusCode, code, fromSandbox: false } } : { message, extensions: { fromSandbox: false } };
}
function graphql(status, message, code) {
    return new KitApiError(status, { errors: [wire(message, status, code)], kind: "graphql" });
}
const STRINGS_MAX_NODES = 200_000;
function stringsIn(value) {
    const out = [];
    const seen = new Set();
    const queue = [value];
    for (let i = 0; i < queue.length; i++) {
        const v = queue[i];
        if (typeof v === "string")
            out.push(v);
        else if (v && typeof v === "object" && !seen.has(v)) {
            seen.add(v);
            for (const child of Object.values(v)) {
                if (queue.length >= STRINGS_MAX_NODES)
                    break;
                queue.push(child);
            }
        }
    }
    return out;
}
function quoting(error, value, printed) {
    const values = [...new Set([...printed, ...stringsIn(value)])];
    if (values.length) {
        Object.defineProperty(error, QUOTED_VALUES, { value: values, configurable: true });
        carryQuotedValues(error, error.body);
    }
    return error;
}
const INSPECT_MAX_DEPTH = 2;
const INSPECT_MAX_ITEMS = 10;
export function inspect(value, printed) {
    return inspectValue(value, [], printed);
}
function inspectValue(value, seen, printed) {
    switch (typeof value) {
        case "string":
            printed?.push(value);
            return JSON.stringify(value);
        case "function":
            return value.name ? `[function ${value.name}]` : "[function]";
        case "object":
            return inspectObject(value, seen, printed);
        default:
            return String(value);
    }
}
function inspectObject(value, previouslySeen, printed) {
    if (value === null)
        return "null";
    if (previouslySeen.includes(value))
        return "[Circular]";
    const seen = [...previouslySeen, value];
    const toJSON = value.toJSON;
    if (typeof toJSON === "function") {
        const json = toJSON.call(value);
        if (json !== value) {
            if (typeof json !== "string")
                return inspectValue(json, seen, printed);
            printed?.push(json);
            return json;
        }
    }
    else if (Array.isArray(value)) {
        if (value.length === 0)
            return "[]";
        if (seen.length > INSPECT_MAX_DEPTH)
            return "[Array]";
        const items = value.slice(0, INSPECT_MAX_ITEMS).map((v) => inspectValue(v, seen, printed));
        const remaining = value.length - items.length;
        if (remaining === 1)
            items.push("... 1 more item");
        else if (remaining > 1)
            items.push(`... ${remaining} more items`);
        return `[${items.join(", ")}]`;
    }
    const entries = Object.entries(value);
    if (entries.length === 0)
        return "{}";
    if (seen.length > INSPECT_MAX_DEPTH)
        return `[${objectTag(value)}]`;
    return `{ ${entries.map(([k, v]) => `${k}: ${inspectValue(v, seen, printed)}`).join(", ")} }`;
}
function printable(value, seen = []) {
    try {
        return String(value);
    }
    catch {
        if (Array.isArray(value)) {
            if (seen.includes(value))
                return "";
            return value.map((item) => (item === null || item === undefined ? "" : printable(item, [...seen, value]))).join(",");
        }
        return Object.prototype.toString.call(value);
    }
}
function pushJoinedStrings(value, printed) {
    if (typeof value === "string")
        printed.push(value);
    if (!Array.isArray(value))
        return;
    const seen = new Set([value]);
    const stack = [value];
    for (let array = stack.pop(); array; array = stack.pop()) {
        for (const item of array) {
            if (typeof item === "string")
                printed.push(item);
            else if (Array.isArray(item) && !seen.has(item)) {
                seen.add(item);
                stack.push(item);
            }
        }
    }
}
export function stringifyQuoting(value, printed) {
    return String(JSON.stringify(value, (_key, v) => {
        if (typeof v === "string")
            printed.push(v);
        return v;
    }));
}
function objectTag(value) {
    const tag = Object.prototype.toString
        .call(value)
        .replace(/^\[object /, "")
        .replace(/]$/, "");
    if (tag === "Object" && typeof value.constructor === "function") {
        const name = value.constructor.name;
        if (typeof name === "string" && name !== "")
            return name;
    }
    return tag;
}
export const errors = {
    pageSizeTooBig: (n, cursor) => graphql(400, `GGT_INVALID_PAGE_SIZE: Page size of ${n} for pagination cursor ${cursor} is too big. Maximum page size is 250.`, "GGT_INVALID_PAGE_SIZE"),
    pageSizeNegative: (n, cursor) => graphql(400, `GGT_INVALID_PAGE_SIZE: Page size of ${n} for pagination cursor ${cursor} can't be negative.`, "GGT_INVALID_PAGE_SIZE"),
    invalidId: (value, variable = "id") => {
        const printed = [];
        const shown = inspect(value, printed);
        const text = printable(value);
        const message = `Variable "$${variable}" got invalid value ${shown}; Expected type "GadgetID". GGT_INVALID_ID: Couldn't convert $[[RichText::${text}]]$ to a Gadget ID, it must be a string containing only digits.`;
        pushJoinedStrings(value, printed);
        if (typeof value === "object" && value !== null && !Array.isArray(value))
            printed.push(text);
        return quoting(graphql(400, message), value, printed);
    },
    invalidVariable: (variable, value, field, type) => {
        const printed = [];
        return quoting(graphql(400, `Variable "$${variable}" got invalid value ${inspect(value, printed)}; Field "${field}" is not defined by type "${type}".`), value, printed);
    },
    invalidVariableValue: (variable, value, detail, detailPrints = []) => {
        const printed = [...detailPrints];
        return quoting(graphql(400, `Variable "$${variable}" got invalid value ${inspect(value, printed)}; ${detail}`), value, printed);
    },
    unknownSelectField: (field, typename) => graphql(400, `Cannot query field "${field}" on type "${typename}".`),
    unsupportedSearch: (model) => graphql(422, `GGT_UNSUPPORTED_SEARCH: Direct search on "${model}" is not available because search indexing is turned off for this model. To learn more visit https://docs.gadget.dev/guides/models/fields#configuring-field-indexing`, "GGT_UNSUPPORTED_SEARCH"),
    invalidCursor: (cursor) => {
        const printed = [];
        const text = printable(cursor);
        const message = `Invalid cursor ${JSON.stringify(text)}: pass a cursor returned by a previous page.`;
        pushJoinedStrings(cursor, printed);
        printed.push(text);
        return quoting(graphql(400, message), cursor, printed);
    },
    nonIntegerPageSize: (value) => {
        const printed = [];
        return quoting(graphql(400, `Int cannot represent non-integer value: ${stringifyQuoting(value, printed)}`), value, printed);
    },
    selectNotObject: (select) => graphql(400, `select must be an object, got ${Array.isArray(select) ? "an array" : `a ${typeof select}`}`),
    permissionDenied: (role, verb, model) => graphql(403, `GGT_PERMISSION_DENIED: The \`${role}\` role cannot ${verb} \`${model}\` records. To allow this, grant access in your app's permissions. To learn more: https://docs.gadget.dev/guides/access-control.`, "GGT_PERMISSION_DENIED"),
    shopFieldsProtected: (role, verb, fields) => graphql(403, `GGT_PERMISSION_DENIED: The \`${role}\` role cannot ${verb} \`shopifyShop\`${fields.length ? ` fields ${fields.map((f) => `\`${f}\``).join(", ")}` : " records"}. Shop identity and the fields Shopify owns (the model's \`shopify\` block) are written by the backend only, whatever the permissions file says.`, "GGT_PERMISSION_DENIED"),
    permissionDeniedGlobalAction: (role, action) => graphql(403, `GGT_PERMISSION_DENIED: The \`${role}\` role cannot run the \`${action}\` action. To allow this, grant access in your app's permissions. To learn more: https://docs.gadget.dev/guides/access-control.`, "GGT_PERMISSION_DENIED"),
    invalidApiKey: () => graphql(403, "GGT_INVALID_API_KEY: Invalid API key. Please ensure you're passing an API Key directly copied from the Gadget Editor, which is a string starting with `<gadget-api-key-prefix>`."),
    unknownModel: (model) => graphql(400, `Cannot query field "${model}" on type "Query".`),
    unknownAction: (model, action) => graphql(400, model ? `Cannot query field "${action}${typenameish(model)}" on type "Mutation".` : `Cannot query field "${action}" on type "Mutation".`),
    badRequest: (message) => graphql(400, message),
    recordNotFound: (model, id) => new KitApiError(404, {
        errors: [wire(`GGT_RECORD_NOT_FOUND: Record Not Found Error: ${model} with id ${id} not found`, 404, "GGT_RECORD_NOT_FOUND")],
        kind: "operation",
    }),
    invalidRecord: (model, validationErrors) => new KitApiError(422, {
        errors: [
            wire(`GGT_INVALID_RECORD: ${typenameish(model)} is invalid and can't be saved. ${validationErrors.map((e) => `${e.apiIdentifier} ${e.message}`).join(", ")}`, 422, "GGT_INVALID_RECORD"),
        ],
        kind: "invalidRecord",
        validationErrors,
        model,
    }),
    actionFailed: (message, code = "GGT_UNKNOWN", statusCode = 500) => new KitApiError(statusCode, { errors: [wire(code === "GGT_UNKNOWN" ? `GGT_UNKNOWN: ${message}` : message, statusCode, code)], kind: "operation" }),
    transactionTooLong: (ms, limitMs) => new KitApiError(500, {
        errors: [wire(`GGT_TRANSACTION_TIMEOUT: The action's transaction was still open after ${ms}ms; transactions must commit within ${duration(limitMs)}. Move slow work out of run() or set options.transactional to false.`, 500, "GGT_TRANSACTION_TIMEOUT")],
        kind: "operation",
    }),
    writeTooLong: (ms, limitMs) => new KitApiError(500, {
        errors: [wire(`GGT_TRANSACTION_TIMEOUT: The write was still running after ${ms}ms; writes outside an action's transaction must finish within ${duration(limitMs)}. Write fewer records per call.`, 500, "GGT_TRANSACTION_TIMEOUT")],
        kind: "operation",
    }),
    statementTooLong: (ms, limitMs) => new KitApiError(500, {
        errors: [wire(`GGT_TRANSACTION_TIMEOUT: The query was still running after ${ms}ms; a query outside an action's transaction must finish within ${duration(limitMs)}.`, 500, "GGT_TRANSACTION_TIMEOUT")],
        kind: "operation",
    }),
    readTooLong: (ms, limitMs) => new KitApiError(503, {
        errors: [wire(`GGT_READ_TIMEOUT: The read was still running after ${ms}ms; reads must finish within ${duration(limitMs)}. Narrow the filter, or ask for smaller pages.`, 503, "GGT_READ_TIMEOUT")],
        kind: "operation",
    }),
    actionTimeout: (ms) => new KitApiError(500, { errors: [wire(`GGT_ACTION_TIMEOUT: Action exceeded its timeout of ${ms}ms`, 500, "GGT_ACTION_TIMEOUT")], kind: "operation" }),
    databaseUnavailable: (reason) => new KitApiError(503, {
        errors: [wire(`GGT_SERVICE_UNAVAILABLE: The database connection was lost (${reason}); try again shortly.`, 503, "GGT_SERVICE_UNAVAILABLE")],
        kind: "operation",
    }),
    databaseFailed: () => new KitApiError(500, { errors: [wire("GGT_UNKNOWN: The database could not complete this request.", 500, "GGT_UNKNOWN")], kind: "operation" }),
    shopBusy: (detail) => new KitApiError(429, { errors: [wire(`GGT_TOO_MANY_REQUESTS: Too many requests at once: ${detail}`, 429, "GGT_TOO_MANY_REQUESTS")], kind: "operation" }),
};
function duration(ms) {
    return ms % 1000 === 0 ? `${ms / 1000}s` : `${ms}ms`;
}
function typenameish(model) {
    return model.charAt(0).toUpperCase() + model.slice(1);
}
const SOCKET_CODES = new Set(["ECONNRESET", "ECONNREFUSED", "EPIPE", "ETIMEDOUT", "EHOSTUNREACH", "ENETUNREACH"]);
const CLOSED_MESSAGES = [/^Connection terminated/, /^Client has encountered a connection error and is not queryable$/, /^Client was closed and is not queryable$/];
export function connectionLost(error) {
    if (!isFromDatabase(error))
        return undefined;
    const e = (error instanceof PoolAcquisitionError ? error.cause : error);
    const code = typeof e?.code === "string" ? e.code : "";
    if (/^(08[0-9A-Z]{3}|57P0[123])$/.test(code))
        return `SQLSTATE ${code}`;
    if (SOCKET_CODES.has(code))
        return code;
    if (!code && typeof e?.message === "string" && CLOSED_MESSAGES.some((m) => m.test(e.message)))
        return "connection closed";
    return undefined;
}
export function asBrowserError(error) {
    const e = asKitError(error);
    return isDatabaseText(e) ? errors.databaseFailed() : e;
}
export function asKitError(error) {
    if (error instanceof KitApiError)
        return error;
    const e = carryQuotedValues(error, toKitError(error));
    if (isFromDatabase(error) && e.status >= 500 && !connectionLost(error))
        Object.defineProperty(e, DATABASE_TEXT, { value: true, configurable: true });
    return e;
}
function toKitError(error) {
    const e = error;
    const message = typeof e?.message === "string" ? e.message : String(error);
    const lost = connectionLost(error);
    if (lost)
        return errors.databaseUnavailable(lost);
    if (Array.isArray(e?.validationErrors) && e.validationErrors.length) {
        return new KitApiError(422, {
            errors: [wire(message, 422, "GGT_INVALID_RECORD")],
            kind: "invalidRecord",
            validationErrors: e.validationErrors,
        });
    }
    const code = typeof e?.code === "string" && e.code.startsWith("GGT_") ? e.code : "GGT_UNKNOWN";
    const status = typeof e?.statusCode === "number" ? e.statusCode : code === "GGT_UNKNOWN" ? 500 : 400;
    return new KitApiError(status, { errors: [wire(message.startsWith(`${code}:`) ? message : `${code}: ${message}`, status, code)], kind: "operation" });
}
