import { INTERNAL } from "../tenancy/index.js";
import { createClient, ACTION_REF } from "./client/facade.js";
import { overTheWire } from "./client/wire.js";
import { carryQuotedValues } from "./client/errors.js";
import { asKitError } from "./errors.js";
export function inProcessTransport(engine, principal = INTERNAL) {
    return {
        async send(request) {
            try {
                const encoded = overTheWire(request);
                if (encoded.op === "deleteMany" && request.op === "deleteMany" && request.args && Object.hasOwn(request.args, "filter")) {
                    encoded.args = { ...encoded.args, filter: request.args.filter };
                }
                const body = await engine.handle(encoded, principal);
                return { ok: true, status: 200, body: overTheWire(body) };
            }
            catch (error) {
                const e = asKitError(error);
                return { ok: false, status: e.status, body: carryQuotedValues(e, overTheWire(e.body)) };
            }
        },
    };
}
export function createBackendApi(engine, options = {}) {
    const transport = inProcessTransport(engine);
    const internal = createClient(transport, { internal: true });
    const enqueue = async (action, params, opts) => {
        const ref = action?.[ACTION_REF];
        if (!ref)
            throw new Error("api.enqueue() takes an action from api, e.g. api.enqueue(api.purgeShopData, { requestId })");
        if (!options.enqueue)
            throw new Error("api.enqueue() arrives with background jobs");
        const p = { ...(params ?? {}) };
        const id = ref.kind === "model" && p.id !== undefined ? String(p.id) : undefined;
        if (id !== undefined)
            delete p.id;
        return options.enqueue({ ...ref, ...(id !== undefined ? { id } : {}) }, p, opts ?? {});
    };
    const getDirectUploadToken = async () => {
        if (!options.issueDirectUploadToken)
            throw new Error("api.getDirectUploadToken() needs a file store (the App's host adapter gives one)");
        return options.issueDirectUploadToken(INTERNAL);
    };
    return createClient(transport, { extra: { internal, enqueue, getDirectUploadToken, $args: Symbol.for("gadget/fieldArgs") } });
}
