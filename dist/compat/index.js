import { refuseAll, shopFromVerifiedSession } from "../tenancy/index.js";
import { loadActions } from "./actions.js";
import { createBackendApi } from "./api.js";
import { setDefaultHost } from "./context.js";
import { connectionsStub, Engine } from "./engine.js";
import { Schema } from "./schema.js";
import { shopSlotsFor } from "./shop-slots.js";
import { shopifyConnections, shopLookup } from "./shopify.js";
import { Runner } from "./tx.js";
import { defaultFileUrl, defaultUploadHooks } from "./files.js";
export function currentAppUrlOf(env) {
    const raw = env.GLOW_APP_URL?.trim();
    if (!raw)
        return undefined;
    return raw.endsWith("/") ? raw : `${raw}/`;
}
export async function createCompat(options, deps) {
    const schema = new Schema(options.manifest);
    const runner = new Runner(deps.db, options.maxTransactionMs, (error) => deps.logger.error({ err: error }, "an onSuccess or rollback hook failed (the transaction outcome stands)"), shopSlotsFor(options.shopConcurrency, deps.env), deps.logger);
    const auth = options.shopifyAuth;
    const shops = schema.model("shopifyShop")?.columns.has("myshopifyDomain") ? shopLookup(schema, runner) : undefined;
    if (auth && !shops)
        throw new Error("compat: shopifyAuth needs the shopifyShop model with its myshopifyDomain field in the manifest");
    const connections = options.connections ?? (auth && shops ? shopifyConnections({ service: () => auth.service, lookup: shops, env: deps.env, ...(options.syncModels ? { syncModels: options.syncModels } : {}) }) : undefined);
    const resolveShop = options.resolveShop ?? (auth && shops ? shopFromVerifiedSession((domain) => shops.idOf(domain)) : refuseAll);
    const rpcPreHandler = options.rpcPreHandler ?? auth?.requireSessionToken;
    const actions = await loadActions(deps.root, options.actionsDir === null ? undefined : (options.actionsDir ?? "api"), options.actions);
    const uploads = options.uploads ?? (deps.files ? defaultUploadHooks(deps.files, options.directUploadMaxBytes) : undefined);
    const engine = new Engine({
        schema,
        runner,
        actions,
        logger: deps.logger,
        env: deps.env,
        currentAppUrl: currentAppUrlOf(deps.env),
        hooks: { fileUrl: options.fileUrl ?? (deps.files ? defaultFileUrl(deps.files, deps.logger) : undefined) },
        files: deps.files,
        uploads,
        connections,
        sync: options.sync,
        permissions: options.permissions,
    });
    const api = createBackendApi(engine, { enqueue: options.enqueue, issueDirectUploadToken: uploads?.issueDirectUploadToken });
    engine.attachApi(() => api);
    setDefaultHost(engine);
    const connectionsFor = (principal) => (connections ? connections(principal) : connectionsStub(principal));
    return { api, engine, runner, schema, actions, resolveShop, rpcPreHandler, shops, connectionsFor };
}
export { mountRpc } from "./rpc.js";
export { shopifyConnections, shopLookup, ShopifyGraphqlError } from "./shopify.js";
export { JOB_POLL_MS, parseEnqueue, SHOP_QUEUED_JOBS_MAX } from "./rpc.js";
export { Engine, connectionsStub, normaliseParams, SHOP_ROLE, DEFAULT_ACTION_TIMEOUT_MS } from "./engine.js";
export { createBackendApi, inProcessTransport } from "./api.js";
export { Runner, MAX_TRANSACTION_MS } from "./tx.js";
export { ShopSlots, defaultShopSlots, SHOP_QUEUE_DEFAULT } from "./shop-slots.js";
export { Schema } from "./schema.js";
export { loadActions, actionSet } from "./actions.js";
export { KitApiError, errors } from "./errors.js";
export { Grants, SHOP_SESSION_ROLE } from "./permissions.js";
export { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from "./read.js";
export { DEFAULT_DIRECT_UPLOAD_MAX_BYTES } from "./files.js";
