import { LogController, type FastifyError, type FastifyReply, type FastifyRequest } from "fastify";
import { type Logger } from "pino";
/** Query keys whose values never reach a log line (compared lower-case). */
export declare const REDACTED_QUERY_KEYS: ReadonlySet<string>;
/** `url` with the value of every REDACTED_QUERY_KEYS parameter replaced by `[redacted]`. */
export declare function redactUrl(url: string | undefined): string;
/**
 * Free text (a library's log message) with the value of every
 * REDACTED_QUERY_KEYS parameter in any URL it quotes replaced, any bare
 * `id_token=`, `hmac=` or `signature=` value, and any `state: <nonce>` /
 * `stateFromCookie: <nonce>` it prints.
 */
export declare function redactQueryValues(text: string): string;
/**
 * redactQueryValues, plus every JWT, Shopify token or secret, Stripe secret or
 * restricted key, `whsec_` secret, URL userinfo password, Google access token
 * (`ya29.`) and GitHub token the text holds.
 */
export declare function redactText(text: string): string;
/** Quoted values as the texts to replace (each form of each value, longest first), each with its value's length for the label. */
export type QuotedValues = ReadonlyMap<string, number>;
/** The values an error's message quotes (see QUOTED_VALUES), with their escaped forms. Throws if reading the marker throws. */
export declare function quotedValuesOf(error: unknown): QuotedValues;
/** What logSafeMessage, and the Kit logger's `err`, say for an error any part of which cannot be read (a getter that throws). */
export declare const UNREADABLE_ERROR = "an error whose message could not be read";
/**
 * An error's text as a log line or a stored `last_error` may hold it: the
 * message (prefixed with the error's name when that is not plain `Error`,
 * unless `name: false`), any value it quotes replaced by the value's kind and
 * length, then redactText. A thrown non-Error is stringified. Capped at `max`
 * characters. Never throws: a `message`, `name`, `cause` or `errors` getter
 * that throws, at any depth of the chain, gives UNREADABLE_ERROR (jobs.ts and
 * webhooks/process.ts call this inside their catch, where a throw would be an
 * unhandled rejection and the failure would go unrecorded).
 */
export declare function logSafeMessage(error: unknown, { max, name }?: {
    max?: number;
    name?: boolean;
}): string;
/**
 * `text` as a log line holding it next to `err: error` would print it: every
 * value `error`'s cause / AggregateError chain quotes (QUOTED_VALUES) replaced
 * by its kind and length, then redactText. Never throws. The error reporter
 * (src/report) runs every string of an outgoing event through this.
 */
export declare function redactTextForError(text: string, error: unknown): string;
/** What a value whose `toJSON` or a property getter throws is logged as (pino's own stringify would print a placeholder too). */
export declare const UNSERIALIZABLE = "[unserializable: a getter or toJSON threw]";
/**
 * `value` with redactText applied to every string in it: strings, arrays, plain
 * objects, Errors (serialized) and anything with a `toJSON`, a plain object's
 * own included (a URL, whose href can carry `id_token`: what toJSON returns is
 * what pino would print, so that is what is redacted, and toJSON is called
 * here once rather than again by pino), to MAX_DEPTH. Never mutates its input.
 * Other objects (a Buffer, a Map, a FastifyRequest) are passed through as they
 * are.
 */
export declare function redactValue(value: unknown, depth?: number, quoted?: QuotedValues): unknown;
/** Fastify's default `req` serializer, with the URL redacted. */
export declare function serializeRequest(req: FastifyRequest): Record<string, unknown>;
/**
 * pino's `err` serializer with redactText over everything it emits: message and
 * stack (with their causes), each child of an AggregateError, and the error's
 * own enumerable properties (a `url`, a nested object). A thrown value that is
 * not an Error (a string, a plain object) is redacted the same way. A value the
 * error quotes (see QUOTED_VALUES) is replaced by its kind and length.
 */
export declare function serializeError(err: unknown): unknown;
/**
 * Make `root` and every logger derived from it redact (see above). Idempotent.
 * Returns `root`.
 */
export declare function redactLogger<L extends Logger>(root: L): L;
/**
 * Whether genericServerErrorHandler answers `error` with its generic 5xx (an
 * unexpected server fault: the error reporter reports it) rather than passing
 * it to Fastify's default handler (its own 4xx, or an exposed 5xx). Never throws:
 * an error whose status cannot be read is a fault, as the handler treats it.
 */
export declare function isServerFault(error: unknown): boolean;
/**
 * The root error handler. A thrown error that ends in a 5xx answers
 * `{ statusCode, error, message, requestId }` with the status's own phrase as
 * the message, and logs the error with its detail under the same request id.
 * That is:
 *   - an error carrying its own 5xx (`statusCode` or `status`: 500, 502, 503...);
 *   - an error with no status of its own (a pg error, a bug, a thrown string),
 *     which is unexpected whatever the route set with reply.code() before
 *     throwing: it answers that status if it was a 5xx, else 500.
 * An error carrying its own 4xx goes to Fastify's default handler unchanged
 * (validation 400s, an App's own 404 messages), and so does a 5xx error marked
 * `expose: true` (http-errors' flag, `createError(503, msg, { expose: true })`):
 * the App's deliberate choice to show that message.
 *
 * If handling the error throws (a `message` or `statusCode` getter that
 * throws, say), the answer is still the generic 500 with the request id:
 * Fastify's own fallback would answer with the new error's message instead.
 */
export declare function genericServerErrorHandler(error: FastifyError, request: FastifyRequest, reply: FastifyReply): unknown;
/** Fastify's log controller with the 404 line's URL redacted (the default writes the raw URL into the message). */
export declare class RedactingLogController extends LogController {
    routeNotFound(request: FastifyRequest, _reply?: FastifyReply, _metadata?: unknown): void;
}
