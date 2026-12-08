# @glowplatform/kit

The Glow Kit is the runtime a Shopify App runs on once it lives on Glow Platform. It gives an App a server, Shopify auth, webhooks, background jobs and an `api` object shaped like the one Gadget gives you, so code you already know how to write keeps working.

```
npm install @glowplatform/kit
```

Node.js `>=22 <27` is required (that is the `engines` range in `package.json`). The package is ESM only, and it ships its own TypeScript types.

> **Is this for you?** The Kit is built for Apps hosted on Glow Platform. It is published on npm so those Apps can install it without registry credentials. It is not a general-purpose framework, and its interfaces follow what the Platform needs. If you are not on the Platform, you will probably be happier with something else. If you are, read on.

## Why it exists

Glow Platform hosts Shopify Apps, and it was built for Apps that are leaving Gadget. Gadget gives an App a lot for free: a server, a database, Shopify auth, webhooks, a scheduler, and a generated `api` client that every file in the App calls. Leave Gadget and all of that has to come from somewhere.

The Kit is where it comes from. An App becomes a plain Node program. You run it with `glow-kit start`. The Kit loads your `defineApp(...)` module, mounts your routes, serves your built admin, answers health checks, takes Shopify webhooks, runs your jobs and listens on `PORT`. The `api` object keeps Gadget's call shape (`findMany`, `findFirst`, `create`, `enqueue` and friends), so an App's routes and actions port with few changes. We kept that shape on purpose, because it is a good one and people already know it.

Anything cloud-specific sits behind one seam, the host adapter. There are two: `local` (a directory for files, a Postgres you point at) and `gcp` (Google Cloud: Cloud Run, Cloud Storage, Pub/Sub). Only `glow-kit start` picks one, and App code never imports an adapter, so the same App runs on your laptop and on the Platform.

## Quick start

You need Node and a Postgres. Make a folder with two files.

```ts
// app.ts
import { defineApp } from "@glowplatform/kit/app";

export default defineApp({
  id: "candle-club",
  root: import.meta.dirname,
  routesDir: "api/routes",
});
```

```ts
// api/routes/GET-hello.ts
import type { RouteHandler } from "@glowplatform/kit/app";

const route: RouteHandler<{ Querystring: { name?: string } }> = async ({ request, logger }) => {
  logger.info({ name: request.query.name }, "hello");
  return { hello: request.query.name ?? "world" };
};

export default route;
```

Install the Kit, then start the App. From Node 22.18 on, Node strips the types as it loads a `.ts` file, so these two run as they are. On an earlier Node 22, or for an App ported with TSX, extensionless relative imports or bare `gadget-server` imports, install `tsx` and start with `NODE_OPTIONS=--import=tsx`.

```sh
npm init -y && npm pkg set type=module
npm install @glowplatform/kit
DATABASE_URL=postgres://localhost:5432/candle_club PORT=3000 npx glow-kit start app.ts
```

```sh
curl 'localhost:3000/hello?name=Ada'
# {"hello":"Ada"}

curl localhost:3000/livez
# {"ok":true,"app":"candle-club","release":"dev"}
```

`GET /health` answers too, and it will tell you the one thing left to do: the jobs schema is not installed yet. Run `npx glow-kit migrate-jobs app.ts` once and the `failedJobs` check turns green. (With no argument, `glow-kit` looks for `app.js`, `app.mjs`, `app.ts` and `dist/app.js`, in that order.)

Everything below hangs off the same `defineApp` call.

## What is in the box

### App and routes

Route files keep Gadget's names, so an App's `api/routes/` folder ports unchanged.

| File | Route |
|---|---|
| `GET-hello.ts` | `GET /hello` |
| `POST-contact.ts` | `POST /contact` |
| `quotes/[id]/GET.ts` or `quotes/GET-[id].ts` | `GET /quotes/:id` |
| `files/GET-[...].ts` | `GET /files/*` |
| `ANY-proxy.ts` | every method on `/proxy` |
| `quotes/+scope.ts` | a Fastify plugin applied to `quotes/` and below |

A handler gets `{ request, reply, api, logger, config, connections }`. `config` is the process environment and `logger` is a logger for that request. Return a value to send it, or use `reply`. A file whose name is not a route is a startup error, so a typo can never drop a route silently.

```ts
// api/routes/POST-contact.ts
import type { RouteHandler } from "@glowplatform/kit/app";

const route: RouteHandler<{ Body: { message?: string } }> = async ({ request, reply }) => {
  return reply.code(201).send({ received: request.body?.message ?? null });
};

// Gadget's per-route CORS options work as they did there.
route.options = {
  cors: { origin: true, methods: ["POST"], allowedHeaders: ["Content-Type"], maxAge: 600 },
};

export default route;
```

`/health`, `/livez`, `/_kit/*` and `/_files/*` are the Kit's. An App route on one of those paths is a startup error. A thrown error that ends in a 5xx answers with the status's own wording and the request id, not the error's message, and the real error goes to the log.

The Kit also serves your built admin: assets under `/assets/*` with a long cache, and `index.html` for any HTML request that is not a file, so client-side routes work. It marks the page as mounted once your admin renders (call `markMounted()` from `@glowplatform/kit/mount` if you want to say so yourself), which is how a release can tell a blank iframe from a working one.

### Shopify auth

`shopifyAuth()` owns everything about a Shop's Shopify credentials. It verifies App Bridge session tokens, keeps each Shop's offline token set encrypted in the App's own database, refreshes it under a per-Shop lock, and runs the OAuth install flow as a fallback.

```ts
// app.ts
import { defineApp } from "@glowplatform/kit/app";
import { shopifyAuth } from "@glowplatform/kit/auth";

export const auth = shopifyAuth({ scopes: ["read_products", "write_products"] });

export default defineApp({
  id: "candle-club",
  root: import.meta.dirname,
  modules: [auth],
  routesDir: "api/routes",
});
```

```ts
// api/routes/GET-shop-name.ts
import type { RouteHandler } from "@glowplatform/kit/app";
import { auth } from "../../app.ts";

const route: RouteHandler = async ({ request }) => {
  // Valid session token required; the Kit exchanges it for an offline token if needed.
  return request.shopifyGraphql!("{ shop { name } }");
};
route.options = { preHandler: auth.requireSessionToken };

export default route;
```

`auth.requireSessionToken` is a Fastify `preHandler`. It refuses a missing, forged, expired or foreign token with a `401` and the retry header App Bridge looks for, and on success sets `request.shopifySession` (`{ shop, userId, sessionId, claims }`). The module also mounts `GET /_kit/auth/install?shop=` and `GET /_kit/auth/callback`; pass `oauth: false` to leave them out. For background work, `auth.service.graphql(shop, query, variables?)` makes one Admin GraphQL call for any installed Shop, and `auth.service.getAccessToken(shop)` returns a working token.

The module needs four environment variables: `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL` and `KIT_TOKEN_KEYS`. A missing one shows up in `/health` under `env.missingRequired`. `KIT_TOKEN_KEYS` is a keyring of `kid:base64(32 bytes)` entries, and the first key encrypts. `generateKeyEntry` makes one, and this prints nothing to your shell history if you pipe it straight into your secret store:

```sh
node -e 'import("@glowplatform/kit/auth").then(m => process.stdout.write(m.generateKeyEntry("k1")))'
```

A Shop whose refresh token was refused is stored as `reauth_required`, and a frozen or closed store as `shop_unavailable`. Both stop calling Shopify until a new token set arrives, instead of retrying forever.

### Webhooks

Shopify webhooks land in an inbox table in the App's own database, are counted per Shop per UTC day, and are handled by your functions as Kit jobs. You declare handlers by topic.

```ts
// app.ts
export default defineApp({
  id: "candle-club",
  modules: [auth],
  compat: { manifest, permissions, shopifyAuth: auth }, // upsert writes through compat (see "The api object")
  webhooks: {
    apiVersion: "2026-10", // required: the doors accept only this version
    handlers: {
      "products/update": {
        ordered: "shop", // one Shop's events run one at a time, in order
        handler: async ({ payload, shop, upsert, logger }) => {
          logger.info({ shop: shop.domain }, "product changed");
          await upsert("shopifyProduct", {
            id: String(payload.id),
            title: payload.title,
            shopifyUpdatedAt: payload.updated_at, // required: a stale event never overwrites a newer one
          });
        },
      },
    },
  },
});
```

There are two doors, `POST /_kit/webhooks/pubsub` and `POST /_kit/webhooks/https`, and both check Shopify's HMAC against `SHOPIFY_API_SECRET`. On the Pub/Sub door, a delivery that fails a check is acknowledged and quarantined rather than rejected, so a bad sender cannot make Pub/Sub retry for days. The HTTPS door answers a bad HMAC with a `401`, since only Shopify sends there and it always signs. `app/uninstalled` and the three compliance topics (`customers/data_request`, `customers/redact`, `shop/redact`) are the Kit's own and are always subscribed.

`glow-kit webhooks toml` generates the subscriptions section of `shopify.app.toml` from your `webhooks` declaration, `--write` rewrites the file, and `--check` fails when the committed file has drifted. A handler can be replayed from the inbox with `glow-kit webhooks replay <id>`. For the compliance topics, you say which of your models hold customer data in `defineApp({ gdpr: { redaction } })` and the Kit does the deleting; the types live in `@glowplatform/kit/gdpr`.

### Background jobs

Jobs run on [pg-boss](https://github.com/timgit/pg-boss) in the App's own database, so there is no queue service to run. `api.enqueue` keeps Gadget's call shape, and `jobs.schedules` replaces Gadget's scheduler triggers.

```ts
// app.ts
import { defineApp } from "@glowplatform/kit/app";
import { fromGadgetScheduler } from "@glowplatform/kit/jobs";

export default defineApp({
  id: "candle-club",
  jobs: {
    schedules: [
      ...fromGadgetScheduler("sendRestockEmails", ["0 * * * *"]),
      ...fromGadgetScheduler("syncCatalog", [{ every: "day", at: "14:15 UTC" }]),
    ],
  },
});
```

```ts
// anywhere that has the api, unchanged from Gadget
await api.enqueue(api.sendRestockEmails, { candleId }, { queue: { name: "email", maxConcurrency: 1 } });
```

An enqueue made inside a transactional action is written in that transaction, so the job commits or rolls back with the rows around it. Jobs run at least once, so write them to be safe to run twice. A job that runs out of retries is listed by `glow-kit jobs failed` and given another go with `glow-kit jobs retry`.

`JOBS_MODE` decides where jobs run: `inprocess` (the default, in the web process), `worker` (a separate `glow-kit worker` process with no HTTP server), `tick` (jobs run inside a periodic `POST /_kit/jobs/tick`, for an App that scales to zero) and `none` (enqueue only, for a web process whose jobs run in a worker). Before a release serves traffic, run `glow-kit migrate-jobs app.ts` as the database's schema owner.

### The api object

`api` is Gadget's shape over the App's own Postgres. Routes, actions and jobs get the backend `api`, and the browser gets the same calls through one endpoint, `POST /_kit/rpc`.

```ts
// api/routes/GET-candles.ts
import type { RouteHandler } from "@glowplatform/kit/app";

const route: RouteHandler = async ({ api }) => {
  // The backend api is unscoped, as on Gadget: filter by Shop yourself when it matters.
  return api.candle.findMany({
    first: 20,
    filter: { stock: { greaterThan: 0 } },
    sort: { createdAt: "Descending" },
    select: { id: true, name: true, stock: true },
  });
};
export default route;
```

You turn it on by passing `compat` to `defineApp`: the manifest that `glow-kit port-schema` writes from your Gadget models, plus the permissions file you already have.

```ts
export default defineApp({
  id: "candle-club",
  modules: [auth],
  compat: { manifest, permissions, actionsDir: "api", shopifyAuth: auth },
});
```

What works: `findMany`, `findOne`, `findFirst` (and the `maybe` variants), `create`, `update`, `delete`, bulk actions, global actions from `api/actions/`, model actions from `api/models/<model>/actions/`, filters, sorts, selects, cursor pagination, `api.enqueue`, and `api.internal`. Each model action runs in one transaction. Action files import `applyParams`, `save`, `deleteRecord` and the rest from `gadget-server` as before, and the Kit's `tsconfig.compat.json` maps that import to `@glowplatform/kit/compat/gadget-server`.

Who sees which rows follows Gadget, a little stricter in places. A browser call to `/_kit/rpc` needs a valid session token, is scoped to that token's Shop, and is checked against your permissions file. The backend `api` in routes and actions runs unscoped, like Gadget's system-admin role, and `api.internal` exists only on the backend: the browser client has no such member, and `/_kit/rpc` refuses any request that asks for it.

In the browser, build the client with `createBrowserApi()` from `@glowplatform/kit/compat/client`, and use Gadget's React hooks (`useFindMany`, `useFindOne`, `useFindFirst`, `useAction`) from `@glowplatform/kit/react`. React and `react-hook-form` are optional peer dependencies, so a backend-only App installs neither.

This is a compatible `api`, not an identical one, and a few corners differ. Check the docs for the list before you rely on an edge.

### Files

Every App gets one file store through `kit.files()`: a directory with the `local` adapter, the App's own Cloud Storage bucket with `gcp`. Both pass the same contract tests.

```ts
// A module that hands a signed-in Shop a short-lived link to one of its own files
import type { KitModule } from "@glowplatform/kit/app";
import type { ShopifyAuthModule } from "@glowplatform/kit/auth";

export function labels(auth: ShopifyAuthModule): KitModule {
  return {
    name: "labels",
    register(kit) {
      // The session token check runs first, so only the embedded admin of an installed Shop gets here.
      kit.fastify.get("/labels/:id", { preHandler: auth.requireSessionToken }, async (request, reply) => {
        const { id } = request.params as { id: string };
        if (!/^[a-z0-9-]+$/i.test(id)) return reply.code(404).send({ error: "not found" });
        // The Shop comes from the verified token, never from the request, so one Shop can't ask for another's file.
        const key = `labels/${request.shopifySession!.shop}/${id}.pdf`;
        const files = kit.files();
        if (!(await files.exists(key))) return reply.code(404).send({ error: "not found" });
        const { url } = await files.getSignedUrl(key, { action: "read", fileName: `label-${id}.pdf` });
        return { url };
      });
    },
  };
}
```

Add it after auth in `app.ts`: `modules: [auth, labels(auth)]`. A signed link works for anyone who holds it until it expires, so only hand one out behind a check like this.

The store has `put`, `get`, `getStream`, `stat`, `exists`, `delete`, `list`, `deletePrefix`, `copy`, `getSignedUrl` and `publicUrl`. Download links last five minutes, exports an hour, uploads fifteen. File fields on your models work through the `api` as they did on Gadget, including `api.getDirectUploadToken()` for browser uploads. Files that several rows name are reference counted, and `glow-kit files sweep` finds the orphans (it is a dry run until you add `--apply`).

### Health

`GET /livez` never touches the database, so it keeps answering while Postgres is down. That is the probe for "is the process alive".

`GET /health` is the readiness picture: the database, the missing environment, and a check per module (webhook inbox lag, dead letters, schedule freshness, failed jobs). It answers `503` when the database ping or any check fails. It is public, so a failed ping says only `database unreachable`; the cause goes to the log.

```ts
// app.ts: add a check of your own
export default defineApp({
  id: "candle-club",
  healthChecks: {
    wickSupplier: async () => {
      const res = await fetch("https://supplier.example.com/ping", { signal: AbortSignal.timeout(2000) });
      return { ok: res.ok, status: res.status };
    },
  },
});
```

A check that throws or takes more than three seconds counts as failed. `ok: null` means "not configured" and does not fail anything.

### And the rest

Billing: declare every Shopify charge your App may create in `defineApp({ billing })`, and the Kit refuses any other charge before the request leaves the process. Sync: `defineApp({ sync })` backfills and reconciles models you declare. Error reporting: set `SENTRY_DSN` and install `@sentry/node`, and backend faults are reported with Shop and route tags and scrubbed of tokens; with neither, nothing changes. Logs redact Shopify, Stripe and similar tokens, JWTs and sensitive query values at every level.

## Import paths

These are the entries in the package's `exports`. Import from these and not from `dist/`.

| Import | What it is |
|---|---|
| `@glowplatform/kit` | The App-facing surface. It re-exports what `/app` does. |
| `@glowplatform/kit/app` | `defineApp`, the route and module types, `RouteHandler`. |
| `@glowplatform/kit/auth` | `shopifyAuth()`: session tokens, the encrypted token store, refresh, OAuth, `generateKeyEntry`. |
| `@glowplatform/kit/webhooks` | Webhook ingestion, handler types, the Shopify config generator, replay. |
| `@glowplatform/kit/gdpr` | The compliance topics' redaction maps and install-state reader. |
| `@glowplatform/kit/jobs` | Background jobs on pg-boss: `fromGadgetScheduler`, `migrateJobs`, the job types. |
| `@glowplatform/kit/compat` | The Gadget-shaped `api` over Postgres, plus `POST /_kit/rpc`. |
| `@glowplatform/kit/compat/client` | Browser-safe `createBrowserApi()` and the client error classes. |
| `@glowplatform/kit/compat/gadget-server` | What action files import from `gadget-server`: `applyParams`, `save`, `deleteRecord` and the context types. |
| `@glowplatform/kit/tenancy` | Who is asking and which rows that lets them see: `Principal`, `scopeCondition`, `requireShopId`. |
| `@glowplatform/kit/react` | Gadget's React hooks over `/_kit/rpc`. Optional peers: `react`, `react-dom`, `react-hook-form`. |
| `@glowplatform/kit/files` | The `FileStore` interface and its types. |
| `@glowplatform/kit/health` | The health registry, payload types and mount-marker helpers. |
| `@glowplatform/kit/mount` | Browser-safe `markMounted()` and friends for your admin bundle. |
| `@glowplatform/kit/compress` | A build plugin that writes `.br` and `.gz` siblings of your admin assets. |
| `@glowplatform/kit/billing` | Declared Shopify charges and the guard that refuses any other. |
| `@glowplatform/kit/sync` | Declared-model sync: backfill, nightly reconciliation, the deletion sweep. |
| `@glowplatform/kit/report` | Report a handled error to Sentry with the Kit's tags and scrubbing. |
| `@glowplatform/kit/intel-export` | Types and constants for the optional key-protected export route. |
| `@glowplatform/kit/portability` | `checkPortability()`, the check behind `glow-kit check-portability`. |
| `@glowplatform/kit/codegen` | Turn Gadget models into a Drizzle schema and manifest (`glow-kit port-schema`). |
| `@glowplatform/kit/export` | Move an App's rows and files off Gadget (`glow-kit export`). |
| `@glowplatform/kit/handover` | Move Shopify token sets off Gadget (`glow-kit handover-tokens`). |
| `@glowplatform/kit/schemas` | Every table the Kit keeps in its `kit` schema, as one list to migrate. |
| `@glowplatform/kit/template` | `createAppTemplate()`, the file tree for a new standalone App. |
| `@glowplatform/kit/testing` | A test harness that starts a real App on an ephemeral port against a fresh database on Postgres 18 or newer. |
| `@glowplatform/kit/runtime` | What a bundle from `glow-kit build` imports. You will not write this yourself. |
| `@glowplatform/kit/tsconfig.compat.json` | A tsconfig preset that maps `gadget-server` imports for TypeScript and the bundler. |
| `@glowplatform/kit/package.json` | The package manifest. |

## The `glow-kit` command

The package installs one binary, `glow-kit`. Commands that take `[app-module]` find your App module as described in the quick start.

| Command | What it does |
|---|---|
| `glow-kit start [app-module]` | Run the App: web server, routes, admin, health, webhooks, and jobs in `inprocess` mode. |
| `glow-kit worker [app-module]` | Run the App's jobs with no HTTP server. |
| `glow-kit build [app-module] [--out <dir>]` | Bundle the server into `<dir>/server.mjs` (default `.glow-kit/`). `start` and `worker` use a fresh bundle and fall back to source when it is stale. |
| `glow-kit migrate-jobs [app-module]` | Install or upgrade the jobs schema. Run it as the schema owner, before a release serves traffic. |
| `glow-kit jobs failed` | List jobs that ran out of retries. |
| `glow-kit jobs retry (--id <id> \| --queue <name>)` | Give failed jobs another attempt. `--dry-run` lists them and changes nothing. |
| `glow-kit webhooks replay <id>` | Put one webhook inbox row back through its handler. |
| `glow-kit webhooks replay --app <id> --code <code> --since <time>` | Bulk replay of dead rows that failed with a given SQLSTATE or reason. Use `--dry-run` first. |
| `glow-kit webhooks toml --env <production\|dev\|preview> [--write\|--check]` | Generate, rewrite or check the webhook subscriptions in your Shopify config file. |
| `glow-kit gdpr stray-files [app-module]` | Read-only list of files stored outside their row's Shop prefix. |
| `glow-kit gdpr redeliver --payload <file> ...` | Re-send a compliance webhook through a door. A dry run unless you pass `--send`. |
| `glow-kit files sweep [--apply]` | Find stored files no row names. A dry run unless you pass `--apply`. |
| `glow-kit check-portability [dir]` | Fail if App code breaks the portability rules. Good for CI. |
| `glow-kit port-schema <models-dir> --app <id> --types <snapshot.json> --out <dir>` | Convert Gadget models into a Drizzle schema, manifest and report. |
| `glow-kit introspect-types <models-dir> --app <id> --out <file>` | Snapshot field types from the App's Gadget development environment (read-only). |
| `glow-kit check-types <models-dir> --app <id> --types <snapshot.json>` | Diff the emitted columns against that snapshot. |
| `glow-kit export --app <gadget-app> --manifest <manifest.ts>` | Copy rows and files out of Gadget's development environment into the App's tables and file store. Counts first, and resumable. |
| `glow-kit compare --app <gadget-app> --manifest <manifest.ts>` | Put the same reads to Gadget and to the Platform and diff the answers, with values never shown. |
| `glow-kit handover-tokens --app <gadget-app>` | Import each Shop's Shopify token set from Gadget, encrypted, refresh it twice (which retires Gadget's copy) and verify it. |

Run `glow-kit --help` for every flag. Commands that read from Gadget take the key in `GADGET_API_KEY`; `export`, `compare` and `handover-tokens` also take it on stdin with `--key-stdin`.

## Moving from Gadget

The short version is that most of your App stays as it is.

1. **Keep your source.** Routes, actions, models and the admin come over as they are. Extend `@glowplatform/kit/tsconfig.compat.json` in your `tsconfig.json` so `gadget-server` imports resolve to the Kit.
2. **Port the schema.** `glow-kit introspect-types` takes a snapshot of your field types from your Gadget development environment, and `glow-kit port-schema` turns your models into a Drizzle schema and a manifest. `glow-kit check-types` tells you when they drift apart.
3. **Wire `compat`.** Pass the manifest and your permissions file to `defineApp`, with `shopifyAuth` as in the example above.
4. **Move the data.** `glow-kit export` copies rows and files, counts first, refuses past its limits, and can be re-run.
5. **Compare.** `glow-kit compare` reads the same things from both sides and shows you where the answers differ, field by field.
6. **Hand over the tokens.** `glow-kit handover-tokens` imports each Shop's Shopify token set, so merchants do not have to approve anything again. It refreshes each set twice, and that retires Gadget's copy, so run it when you are ready to move.
7. **Check portability.** `glow-kit check-portability` in CI keeps App code from reaching for a database setting or cloud library that only works in one place.

The Gadget side of `export`, `compare` and `introspect-types` is read-only. `export` and `introspect-types` only ever read the development environment; `compare` reads it by default, and reads another only when you name it twice (`--gadget-env` and `--confirm-env`).

## The environment

Everything is plain environment variables. The ones you will meet first:

| Variable | Meaning |
|---|---|
| `DATABASE_URL` | The App's one Postgres connection string. Required. |
| `PORT` | Port to listen on. Default `3000`. |
| `GLOW_ADAPTER` | `local` (default) or `gcp`. |
| `GLOW_ENV` | `production`, `dev` or `preview`. Picks which webhook door this environment uses. |
| `GLOW_RELEASE` | Release id, normally the git SHA. Shown in `/livez` and `/health`. Default `dev`. |
| `GLOW_APP_URL` | The App's public base URL. |
| `LOG_LEVEL` | pino log level. Default `info`. |
| `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET` | The Shopify app's client id and secret, used by auth and by webhook verification. |
| `SHOPIFY_APP_URL` | The App's public URL. The OAuth redirect is `<it>/_kit/auth/callback`. |
| `KIT_TOKEN_KEYS` | The keyring that encrypts stored Shopify tokens. |
| `JOBS_MODE` | `inprocess` (default), `worker`, `tick` or `none`. |
| `SENTRY_DSN` | Turns on error reporting, with `@sentry/node` installed. |

Your App can also list its own variables in `requiredEnv`, and `/health` reports any that are unset. The docs have the full table, including the settings the `gcp` adapter reads. On the Platform, most of these are set for you.

A word on running locally with the Shopify CLI: it sets `HOST` to the App's public URL, which the Kit ignores when it contains `://`. Set `GLOW_BIND_HOST` if you want to say which interface to bind.

## Versioning and the changelog

The Kit uses semver, with the usual caveat that it is still below 1.0. Before 1.0, a breaking change takes a minor version (`0.8` to `0.9`). Pin a minor version in your `package.json` if you want upgrades to be a decision. The current version is in `package.json`, and [`CHANGELOG.md`](./CHANGELOG.md) lists what changed in each release, with a **Breaking** section whenever there is one. Read it before you upgrade.

Releases are published to npm with provenance, from a public mirror with one commit per version, so the version you install matches a tree you can read.

## Docs

The full developer docs are at <https://docs.glowplatform.app>. They are on the way, and this README is the short version until they land.

## Support

Issues and pull requests are not open on this repository. Report problems through Glow support.

## License

MIT. See `LICENSE`.
