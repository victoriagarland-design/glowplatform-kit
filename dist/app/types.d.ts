import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest, RouteGenericInterface, RouteShorthandOptions } from "fastify";
import type { Logger } from "pino";
import type { Database, Queryable } from "../db/database.js";
import type { FileStore } from "../files/index.js";
import type { HealthCheck, HealthRegistry } from "../health/registry.js";
import type { Env, RequestHeaders, ServiceAuthResult, ServiceCaller } from "../host/types.js";
import type { Jobs } from "../jobs/jobs.js";
import type { JobsOptions } from "../jobs/types.js";
import type { CompatOptions } from "../compat/index.js";
import type { WebhooksOptions } from "../webhooks/types.js";
import type { SyncService } from "../sync/service.js";
import type { SyncOptions } from "../sync/types.js";
import type { GdprOptions } from "../gdpr/module.js";
import type { BillingOptions } from "../billing/plans.js";
import type { IntelExportOptions } from "../intel-export/index.js";
/**
 * The Gadget-shaped `api` (src/compat). An App without `compat` options gets a
 * placeholder whose models throw. The type is deliberately loose so ported
 * Gadget code compiles against it.
 */
export type KitApi = Record<string, any>;
/** Gadget's `connections` (connections.shopify arrives with auth, #9). */
export type KitConnections = Record<string, any>;
/** What a Gadget route handler receives, unchanged in shape. */
export interface RouteContext<G extends RouteGenericInterface = RouteGenericInterface> {
    request: FastifyRequest<G>;
    reply: FastifyReply<G>;
    api: KitApi;
    logger: FastifyBaseLogger;
    /** The process environment, as Gadget's `config`. */
    config: Env;
    connections: KitConnections;
    /** Gadget's `currentAppUrl`: GLOW_APP_URL with a trailing slash, or undefined when unset. */
    currentAppUrl: string | undefined;
}
/** Gadget's per-route `options` (Fastify route options, plus Gadget's `cors`). */
export type RouteOptions = RouteShorthandOptions & {
    cors?: CorsOptions;
};
export interface CorsOptions {
    /** true reflects the request's Origin; a string or list allows exactly those. */
    origin?: boolean | string | string[];
    methods?: string[];
    allowedHeaders?: string[];
    exposedHeaders?: string[];
    credentials?: boolean;
    maxAge?: number;
}
/** A Gadget route handler: `export default async ({ request, reply, api, logger }) => ...`. */
export type RouteHandler<G extends RouteGenericInterface = RouteGenericInterface> = ((ctx: RouteContext<G>) => unknown) & {
    options?: RouteOptions;
};
/** A route file's module, as `import()` returns it. */
export type RouteModule = {
    default: RouteHandler<any>;
} | RouteHandler<any>;
export interface AdminOptions {
    /** The built SPA (Vite's `dist`), relative to `root`. Must contain index.html. */
    dist: string;
    /** Element the admin renders into (default `#root`). */
    rootSelector?: string;
    /** How long the root must stay rendered before the mount marker is set (default 1000 ms). */
    settleMs?: number;
    /**
     * Who sets the mount marker. "auto" (default): the Kit's watcher, once the
     * root's children change after the HTML is parsed and stay for `settleMs`.
     * "explicit": only the App's markMounted() call (React Router 7 framework
     * mode, or any admin without a client-rendered root). In both modes the
     * marker is cleared when anything sets data-glow-mount-failed.
     */
    mountSignal?: "auto" | "explicit";
    /**
     * Serve the Shopify API key's meta tag and App Bridge's script in the page
     * (glow-kit#54), first in `<head>`, for a request from the Shopify admin
     * (its query has `shop` or `host`). Off by default: an App whose own
     * script loads App Bridge (fetching `/web-config`) would load it twice.
     * `true` reads the key from SHOPIFY_API_KEY; `{ apiKeyEnv }` names another
     * env. An empty key serves the page without App Bridge.
     */
    appBridge?: boolean | {
        apiKeyEnv?: string;
    };
    /**
     * `<link rel="modulepreload">` / `<link rel="stylesheet">` from Vite's
     * build manifest (`build.manifest: true`; glow-kit#54). By default (or
     * `true`) every entry chunk with its static imports and their CSS; a list
     * adds the chunks named, by manifest key, source path or chunk name (e.g.
     * `["main"]`), for a main chunk the entry loads with a dynamic import.
     * `false` turns it off. A build without a manifest is served as built.
     */
    preload?: boolean | readonly string[];
}
export interface AppOptions {
    /** The App id: lowercase letters, digits and dashes (it becomes `app=<id>` on every resource). */
    id: string;
    /** Directory relative paths resolve against (default: process.cwd()). Pass `import.meta.dirname`. */
    root?: string;
    /** Gadget-style routes folder (e.g. `api/routes`), relative to `root`. */
    routesDir?: string;
    /**
     * Routes as a map from their Gadget file path (relative to the routes folder,
     * e.g. `quotes/[id]/GET.ts`) to the module; for bundled Apps. Combines with `routesDir`.
     */
    routes?: Record<string, RouteModule>;
    admin?: AdminOptions;
    /** Env the App cannot work without. Missing names show in /health under env.missingRequired. */
    requiredEnv?: readonly string[];
    /** App-level health checks, shown under /health `checks`. */
    healthChecks?: Record<string, HealthCheck>;
    /** Extra Kit modules. Later Kit tickets add theirs here (jobs, webhooks, auth, files...). */
    modules?: readonly KitModule[];
    /** The Gadget-shaped api over the App's models and actions, and `POST /_kit/rpc` (#6). */
    compat?: CompatOptions;
    /** Background jobs: schedules (Gadget's scheduler triggers) and job handlers. See src/jobs. */
    jobs?: JobsOptions;
    /**
     * Shopify webhooks (#10): handlers by topic, and which doors to mount. The
     * handler keys are the App's subscriptions (#11 generates the TOML from them).
     * See src/webhooks.
     */
    webhooks?: WebhooksOptions;
    /**
     * Declared-model sync (#13): the Shopify models the Kit backfills, reconciles
     * nightly and sweeps for deletions, stored through the `webhooks` handlers.
     * Needs `webhooks` and `compat.shopifyAuth`. See src/sync.
     */
    sync?: SyncOptions;
    /**
     * Compliance webhooks (#15): the redaction map, the data-request export hook,
     * purge tuning. The three compliance topics are pre-wired for every App with
     * `webhooks`, with or without this. See src/gdpr.
     */
    gdpr?: GdprOptions;
    /**
     * The Shopify charges the App may create (#15). Every appSubscriptionCreate,
     * appPurchaseOneTimeCreate and usage record sent through the Kit's Admin
     * client is checked against them; anything else is refused. See src/billing.
     */
    billing?: BillingOptions;
    /**
     * The keyed GET /intel-export Glow Intel pulls (#45). Off unless declared here
     * and INTEL_API_KEY (or the deprecated GLOW_INTEL_API_KEY) is set (no key: the route answers 404). `{}` turns
     * it on with the Kit's own fields; `featureUsage` adds the App's numbers.
     * Needs `compat` with a shopifyShop model. See src/intel-export.
     */
    intelExport?: IntelExportOptions;
    /**
     * Seed a Dev Environment's database (glow-platform#726): the Platform runs
     * `glow-kit seed` after the App's migrations when it creates the environment
     * and on `glow env reset`. The hook runs once per database, in one
     * transaction with the Kit's record that it ran, so a failed seed leaves
     * nothing behind and the next run tries again. It never runs outside a Dev
     * Environment (GLOW_DEV_ENVIRONMENT), so it never sees production's data.
     */
    seed?: SeedHook;
}
/** What `defineApp({ seed })` gets: the App's database, as one transaction, and a logger. */
export interface SeedContext {
    /** The seed's transaction on the App's database: everything it writes commits together, or not at all. */
    readonly db: Queryable;
    readonly logger: Logger;
    /** The Dev Environment's id (GLOW_DEV_ENVIRONMENT). */
    readonly devEnvironment: string;
}
export type SeedHook = (ctx: SeedContext) => void | Promise<void>;
export interface AppDefinition extends Readonly<Omit<AppOptions, "root">> {
    readonly kind: "glow-kit-app";
    readonly root: string;
}
/** What a Kit module gets when the server starts. */
export interface KitContext {
    readonly app: AppDefinition;
    readonly release: string;
    readonly env: Env;
    readonly fastify: FastifyInstance;
    readonly logger: Logger;
    readonly db: Database;
    readonly health: HealthRegistry;
    readonly api: KitApi;
    /** A backend (unscoped) `connections` for one route request: compat's, or {} without compat. */
    connections(): KitConnections;
    /** Background jobs: `jobs.enqueue(...)` is the seam behind `api.enqueue` (#8). */
    readonly jobs: Jobs;
    /** Authenticate an internal caller through the Host adapter (local: shared secret; gcp: Google OIDC). */
    verifyServiceRequest(caller: ServiceCaller, headers: RequestHeaders): Promise<ServiceAuthResult>;
    /** The App's file store, created on first use by the Host adapter. */
    files(): FileStore;
    /** Run when the server closes, in reverse order of registration. */
    onClose(fn: () => Promise<void> | void): void;
    /**
     * Run as soon as the server starts closing (Fastify preClose), before it waits
     * for its connections: end what would hold close() open, such as upgraded
     * sockets (a WebSocket tunnel) that the HTTP server waits for. Each hook runs
     * on its own: one that throws is logged and does not skip the others.
     * Register it while the App builds (a module's register), not after start.
     */
    onShutdown(fn: () => Promise<void> | void): void;
    /** Declared-model sync (#13), when the App declares `sync`: `kit.sync.queueReconciliation(shop)`. */
    readonly sync?: SyncService | undefined;
}
/**
 * A Kit module: health, admin and routes are the built-in ones; later tickets
 * add jobs, webhooks, auth, compat, files. Modules never import an adapter;
 * everything Host-specific reaches them through KitContext.
 */
export interface KitModule {
    readonly name: string;
    readonly requiredEnv?: readonly string[];
    register(kit: KitContext): void | Promise<void>;
}
