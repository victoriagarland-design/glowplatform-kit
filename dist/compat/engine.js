import { INTERNAL, shopColumnOf, TenancyError } from "../tenancy/index.js";
import { Grants, SHOP_SESSION_ROLE } from "./permissions.js";
import { recordMeta } from "./client/records.js";
import { actionFrames } from "./context.js";
import { errors, KitApiError } from "./errors.js";
import { readFileParam, withReadableUrl } from "./files.js";
import { checkSelect, findFirst, findMany, findOne } from "./read.js";
import { linkId, parseId } from "./values.js";
import { columnValues, deleteRecordRow, deleteMany, deleteRow, insertRow, loadRecord, newRecord, saveRecord, updateRow, } from "./write.js";
export const DEFAULT_ACTION_TIMEOUT_MS = 180_000;
export const SHOP_ROLE = SHOP_SESSION_ROLE;
export class Engine {
    options;
    #api;
    grants;
    #readableGlobals;
    constructor(options) {
        this.options = options;
        this.grants = new Grants(options.permissions);
        const unenforceable = this.grants.unenforceable(options.schema.models.values());
        if (unenforceable.length) {
            throw new Error(`compat: the App's permissions grant ${SHOP_SESSION_ROLE} a filtered read on global model(s) ${unenforceable.join(", ")}. ` +
                "A global model has no Shop scope to stand in for the filter, so the Kit would read every Shop's rows. " +
                "Give the model a Shop scope in the port (port-schema) or remove the grant.");
        }
        this.#readableGlobals = this.grants.readableGlobals(options.schema.models.values());
    }
    attachApi(api) {
        this.#api = api;
    }
    api() {
        if (!this.#api)
            throw new Error("glow-kit compat: the backend api is not attached yet");
        return this.#api();
    }
    logger() {
        return this.options.logger;
    }
    model(name) {
        return this.options.schema.model(name);
    }
    ctx(principal) {
        return {
            schema: this.options.schema,
            runner: this.options.runner,
            principal,
            canRead: principal.kind === "shop" ? (model) => this.grants.canRead(model) : undefined,
            hooks: this.options.hooks ?? {},
            files: this.options.files,
            logger: this.options.logger,
            uploads: this.options.uploads,
        };
    }
    handle(request, caller) {
        if (caller.kind === "shop")
            return this.options.runner.forShop(caller.shopId, () => this.#dispatch(request, caller));
        return this.#dispatch(request, caller);
    }
    checkGlobalAction(action, caller) {
        if (caller.kind === "shop")
            this.#checkGrant({ op: "globalAction", action });
        if (!this.options.actions.global(action)?.run)
            throw errors.unknownAction(null, action);
    }
    async #dispatch(request, caller) {
        if ("internal" in request && request.internal && caller.kind !== "internal") {
            throw errors.permissionDenied(SHOP_ROLE, "use the internal api for", "internal");
        }
        const principal = caller.kind === "shop" ? { ...caller, readableGlobals: this.#readableGlobals } : caller;
        if (principal.kind === "shop")
            this.#checkGrant(request);
        switch (request.op) {
            case "findMany":
            case "findOne":
            case "findFirst": {
                const model = this.#model(request.model, principal, "read");
                const ctx = this.ctx(principal);
                const args = (request.args ?? {});
                const data = await this.options.runner.read(() => request.op === "findMany"
                    ? findMany(ctx, model, args)
                    : request.op === "findOne"
                        ? findOne(ctx, model, request.id, args)
                        : findFirst(ctx, model, args));
                return { data, hydrations: hydrationsOf(model) };
            }
            case "action": {
                if (request.model === "shopifySync" &&
                    (request.action === "run" || request.action === "abort") &&
                    (!this.options.schema.model("shopifySync") || !this.options.actions.model("shopifySync", request.action))) {
                    if (principal.kind === "shop" && !this.grants.canRunModelAction("shopifySync", request.action))
                        throw errors.permissionDenied(SHOP_ROLE, request.action, "shopifySync");
                    const params = { ...(request.params ?? {}), ...(request.id !== undefined && request.id !== null ? { id: request.id } : {}) };
                    return { data: await this.sync(request.action === "abort" ? "abort" : "run", params, undefined, principal), hydrations: {} };
                }
                const model = this.#model(request.model, principal, request.action);
                const data = request.internal
                    ? await this.options.runner.write(() => this.#internalWrite(model, request.action, request.id, request.params ?? {}, request.select))
                    : await this.runModelAction(model, request.action, request.id, request.params ?? {}, principal, request.select);
                return { data, hydrations: hydrationsOf(model) };
            }
            case "bulkAction": {
                const model = this.#model(request.model, principal, request.action);
                const out = [];
                for (const input of request.inputs) {
                    out.push(request.internal
                        ? await this.options.runner.write(() => this.#internalWrite(model, request.action, input.id, input.params ?? {}, undefined))
                        : await this.runModelAction(model, request.action, input.id, input.params ?? {}, principal, undefined));
                }
                return { data: out, hydrations: hydrationsOf(model) };
            }
            case "deleteMany": {
                const model = this.#model(request.model, principal, "delete");
                await deleteMany(this.ctx(principal), model, request.args ?? {});
                return { data: null };
            }
            case "globalAction":
                return { data: await this.runGlobalAction(request.action, request.params ?? {}, principal) };
            case "enqueue":
            case "jobResult":
                throw errors.badRequest(`rpc ${request.op} is answered by /_kit/rpc, not the engine`);
            case "directUploadToken": {
                const issue = this.options.uploads?.issueDirectUploadToken;
                if (!issue)
                    throw errors.badRequest("getDirectUploadToken: this App has no file store");
                return { data: await issue(principal) };
            }
        }
    }
    #model(name, principal, verb) {
        const model = this.options.schema.model(name);
        if (!model)
            throw errors.unknownModel(name);
        if (principal.kind === "shop" && model.scope.scope === "global" && !(verb === "read" && principal.readableGlobals?.has(name))) {
            throw errors.permissionDenied(SHOP_ROLE, verb, name);
        }
        return model;
    }
    #checkGrant(request) {
        const g = this.grants;
        switch (request.op) {
            case "findMany":
            case "findOne":
            case "findFirst":
                if (!this.options.schema.model(request.model))
                    return;
                if (!g.canRead(request.model))
                    throw errors.permissionDenied(SHOP_ROLE, "read", request.model);
                return;
            case "action":
            case "bulkAction":
                if (!this.options.schema.model(request.model))
                    return;
                if (!g.canRunModelAction(request.model, request.action))
                    throw errors.permissionDenied(SHOP_ROLE, request.action, request.model);
                return;
            case "deleteMany":
                if (!this.options.schema.model(request.model))
                    return;
                if (!g.canRunModelAction(request.model, "delete"))
                    throw errors.permissionDenied(SHOP_ROLE, "delete", request.model);
                return;
            case "globalAction":
                if (!g.canRunGlobalAction(request.action))
                    throw errors.permissionDeniedGlobalAction(SHOP_ROLE, request.action);
                return;
            case "enqueue":
                if (!g.canRunGlobalAction(request.action))
                    throw errors.permissionDeniedGlobalAction(SHOP_ROLE, request.action);
                return;
            case "jobResult":
            case "directUploadToken":
                return;
        }
    }
    async runModelAction(model, action, id, rawParams, principal, select) {
        if (principal.kind === "shop" && model.name === "shopifyShop" && (action === "install" || action === "reinstall" || action === "uninstall")) {
            throw errors.permissionDenied(SHOP_ROLE, action, model.name);
        }
        const mod = this.options.actions.model(model.name, action) ?? defaultAction(action);
        if (!mod)
            throw errors.unknownAction(model.name, action);
        const actionType = mod.options?.actionType ?? (action === "create" ? "create" : action === "delete" ? "delete" : "update");
        if (actionType !== "create" && (id === undefined || id === null))
            throw errors.badRequest(`${model.name}.${action} needs the id of the record to act on`);
        const recordId = actionType === "create" ? undefined : parseId(id);
        const params = normaliseParams(model, rawParams, recordId);
        await this.#readableFileParams(model, params, principal);
        const transactional = mod.options?.transactional ?? true;
        const ctx = this.ctx(principal);
        if (actionType !== "delete" && !mod.options?.returnType && select !== undefined && select !== null)
            checkSelect(ctx, model, select);
        const body = async () => {
            let record;
            if (recordId === undefined)
                record = newRecord(model);
            else {
                const found = await loadRecord(ctx, model, recordId);
                if (!found)
                    throw errors.recordNotFound(model.name, recordId);
                record = found;
            }
            const frame = { host: this, principal, model, actionType };
            const context = this.#context(frame, params, record, { type: "api" }, `${model.name}.${action}`);
            const returned = await actionFrames.run(frame, () => this.#withTimeout(mod, context, mod.options?.timeoutMS));
            let result = null;
            if (actionType !== "delete" && recordMeta(record).persisted && record.id !== undefined && record.id !== null) {
                const rid = String(record.id);
                if (principal.kind === "shop" && !(await findOne(ctx, model, rid, { select: { id: true } }))) {
                    throw errors.permissionDenied(SHOP_ROLE, action, model.name);
                }
                result = await findOne(ctx, model, rid, { select: select ?? undefined });
            }
            if (mod.options?.returnType)
                result = returned ?? null;
            if (mod.onSuccess) {
                const onSuccess = mod.onSuccess;
                await this.options.runner.afterCommit(() => actionFrames.run(frame, async () => void (await onSuccess(context))));
            }
            return result;
        };
        return transactional ? this.options.runner.transaction(body) : body();
    }
    async #readableFileParams(model, params, principal) {
        const fields = params[model.name];
        for (const c of model.columns.values()) {
            if (c.gadgetType !== "file" || fields[c.key] === undefined)
                continue;
            fields[c.key] = await withReadableUrl(fields[c.key], {
                principal, files: this.options.files, uploads: this.options.uploads, log: this.options.logger,
            });
        }
    }
    readFile(file, principal) {
        return readFileParam(file, { principal, files: this.options.files, uploads: this.options.uploads });
    }
    async runGlobalAction(action, params, principal) {
        const mod = this.options.actions.global(action);
        if (!mod?.run)
            throw errors.unknownAction(null, action);
        const body = async () => {
            const frame = { host: this, principal, model: null, actionType: "global" };
            const context = this.#context(frame, params, undefined, { type: "api" }, action);
            const returned = await actionFrames.run(frame, () => this.#withTimeout(mod, context, mod.options?.timeoutMS));
            if (mod.onSuccess) {
                const onSuccess = mod.onSuccess;
                await this.options.runner.afterCommit(() => actionFrames.run(frame, async () => void (await onSuccess(context))));
            }
            return returned === undefined ? null : returned;
        };
        return mod.options?.transactional === true ? this.options.runner.transaction(body) : body();
    }
    #context(frame, params, record, trigger, name) {
        const controller = new AbortController();
        const context = {
            params,
            ...(record ? { record } : {}),
            api: this.api(),
            logger: this.options.logger.child({ action: name }),
            connections: this.options.connections ? this.options.connections(frame.principal) : connectionsStub(frame.principal),
            currentAppUrl: this.options.currentAppUrl,
            config: this.options.env,
            trigger,
            scope: {},
            signal: controller.signal,
            ...(frame.model ? { model: { apiIdentifier: frame.model.name } } : {}),
            session: frame.principal.kind === "shop" ? { shopId: frame.principal.shopId } : undefined,
        };
        ABORT.set(context, controller);
        return context;
    }
    async #withTimeout(mod, context, timeoutMS) {
        if (!mod.run)
            return undefined;
        const ms = timeoutMS ?? DEFAULT_ACTION_TIMEOUT_MS;
        let timer;
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => {
                ABORT.get(context)?.abort(errors.actionTimeout(ms));
                reject(errors.actionTimeout(ms));
            }, ms);
        });
        try {
            return await Promise.race([Promise.resolve().then(() => mod.run(context)), timeout]);
        }
        finally {
            clearTimeout(timer);
        }
    }
    async #internalWrite(model, action, id, rawParams, select) {
        const ctx = this.ctx(INTERNAL);
        const params = normaliseParams(model, rawParams, undefined);
        const fields = (params[model.name] ?? {});
        const read = (rid) => findOne(ctx, model, rid, { select: select ?? undefined });
        switch (action) {
            case "create": {
                const given = fields.id ?? rawParams.id ?? id;
                if (given === undefined || given === null) {
                    const rid = await insertRow(ctx, model, await columnValues(ctx, model, fields));
                    return read(rid);
                }
                const callerId = parseId(given);
                const rid = await insertRow(ctx, model, await columnValues(ctx, model, { ...fields, id: callerId }, undefined, { id: callerId }), { callerId: true });
                return read(rid);
            }
            case "update": {
                const rid = parseId(id);
                if (!(await updateRow(ctx, model, rid, await columnValues(ctx, model, fields, undefined, { id: rid }))))
                    throw errors.recordNotFound(model.name, rid);
                return read(rid);
            }
            case "delete": {
                const rid = parseId(id);
                if (!(await deleteRow(ctx, model, rid)))
                    throw errors.recordNotFound(model.name, rid);
                return null;
            }
            default:
                throw errors.badRequest(`api.internal.${model.name}.${action} is not supported: the internal api has create, update and delete`);
        }
    }
    async save(record, principal) {
        await saveRecord(this.ctx(principal), this.#recordModel(record), record);
    }
    async deleteRecord(record, principal) {
        await deleteRecordRow(this.ctx(principal), this.#recordModel(record), record);
    }
    async sync(kind, params, record, principal) {
        if (!this.options.sync) {
            throw new KitApiError(501, {
                errors: [{ message: `GGT_NOT_IMPLEMENTED: Shopify sync (${kind}) is not available yet`, extensions: { statusCode: 501, code: "GGT_NOT_IMPLEMENTED", fromSandbox: false } }],
                kind: "operation",
            });
        }
        return this.options.sync(kind, params, record, principal);
    }
    #recordModel(record) {
        const name = recordMeta(record).model ?? actionFrames.getStore()?.model?.name;
        const model = name ? this.options.schema.model(name) : undefined;
        if (!model)
            throw new Error("glow-kit compat: save()/deleteRecord() was given a record that does not belong to a model (pass the action's `record`)");
        return model;
    }
}
const ABORT = new WeakMap();
function defaultAction(action) {
    if (action !== "create" && action !== "update" && action !== "delete")
        return undefined;
    return {
        options: { actionType: action },
        run: async ({ params, record }) => {
            const frame = actionFrames.getStore();
            if (action === "delete")
                return frame.host.deleteRecord(record, frame.principal);
            applyModelParams(frame.model, params, record, frame.principal, frame.actionType);
            await frame.host.save(record, frame.principal);
        },
    };
}
export function normaliseParams(model, raw, id) {
    const out = {};
    const wrapped = raw[model.name];
    const fields = wrapped && typeof wrapped === "object" && !Array.isArray(wrapped) ? { ...wrapped } : {};
    for (const [k, v] of Object.entries(raw)) {
        if (k === model.name)
            continue;
        if (k === "id")
            continue;
        if (!wrapped && model.fields.has(k))
            fields[k] = v;
        else
            out[k] = v;
    }
    out[model.name] = fields;
    if (id !== undefined)
        out.id = id;
    return out;
}
export function applyModelParams(model, params, record, principal, verb = "write") {
    const fields = (params[model.name] ?? {});
    const shopColumn = principal?.kind === "shop" && model.scope.scope === "shop" ? model.scope.column : null;
    const callerShop = principal?.kind === "shop" ? principal.shopId : null;
    const refuse = () => errors.permissionDenied(SHOP_ROLE, verb, model.name);
    const links = [];
    for (const [k, v] of Object.entries(fields)) {
        if (k === "id" && !model.externalId)
            continue;
        const ref = model.fields.get(k);
        if (!ref)
            continue;
        if (ref.kind === "belongsTo") {
            if (v === undefined)
                continue;
            const id = linkId(v, k);
            if (shopColumn !== null && ref.column.key === shopColumn && id !== callerShop)
                throw refuse();
            links.push([ref.column.key, id]);
        }
        else if (shopColumn !== null && k === shopColumn && v !== undefined && linkId(v, k) !== callerShop) {
            throw refuse();
        }
        record[k] = v;
    }
    for (const [key, id] of links)
        record[key] = id;
}
function hydrationsOf(model) {
    if (!model.dateTimeFields.length)
        return undefined;
    return Object.fromEntries(model.dateTimeFields.map((f) => [f, "DateTime"]));
}
export function connectionsStub(principal) {
    const pending = (what) => () => {
        throw new Error(`connections.shopify.${what} arrives with Shopify auth`);
    };
    let currentShopId = principal.kind === "shop" ? principal.shopId : undefined;
    return {
        shopify: {
            get currentShopId() {
                return currentShopId;
            },
            setCurrentShop(shopId) {
                if (principal.kind === "shop" && String(shopId) !== principal.shopId) {
                    throw new TenancyError(`connections.shopify.setCurrentShop(${shopId}) refused: this action runs for Shop ${principal.shopId}`);
                }
                currentShopId = String(shopId);
            },
            get current() {
                return currentShopId === undefined ? undefined : pending("current")();
            },
            forShopId: pending("forShopId"),
            forShopDomain: pending("forShopDomain"),
            get currentShop() {
                return pending("currentShop")();
            },
        },
    };
}
export function shopFieldOf(model) {
    const key = shopColumnOf(model.scope);
    if (!key)
        return null;
    if (key === "id")
        return { key, field: "id" };
    for (const ref of model.fields.values())
        if (ref.kind === "belongsTo" && ref.column.key === key)
            return { key, field: ref.name };
    return { key, field: key };
}
