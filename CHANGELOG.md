# Changelog

Versions before 0.8.3 are described in their commit messages; this file starts at 0.8.3.

## Unreleased

## 0.14.0 (2026-12-08)

A minor version: `connections.shopify.tokenStatus` is new API. Nothing is breaking. The nightly sync stops queuing
Shops it cannot call, and one Shop's browser jobs no longer hold up another's.

- **The nightly sync skips Shops it cannot call**. An installed Shop with no stored
  token set, or with a terminal one (`reauth_required`, `shop_unavailable`), is no longer queued for the nightly
  pass or a backfill, where every run failed. The pass counts them on its one summary line by reason
  (`unreachable`, `unreachableBy`), naming no Shop. `shops` in the result is still every installed Shop. An App that
  does not use the Kit's auth module has no token table, and nothing is skipped.
- **`connections.shopify.tokenStatus(shopId)`**: a Shop's stored token status, read only. It answers
  `"active"`, a terminal status (`"reauth_required"`, `"shop_unavailable"`), or `"no_token"` when nothing is stored.
  It never decrypts, refreshes or calls Shopify, so an App's mail guard can ask it for every Shop it fans out to,
  and not mail a Shop the App cannot reach. It throws for an id with no `shopifyShop`, and a Shop's own call reaches
  only its own Shop, as `forShopId` does. `ShopTokenStatus` is exported with it.
- **One Shop's background actions no longer delay every Shop's**. The browser's `enqueue` and
  `jobResult` now take the Shop's own share of the database pool, as every other `/_kit/rpc` op does, so a Shop
  whose share is in use waits (or gets the usual 429) without holding up another Shop. A waiting `jobResult` takes a
  connection only while it reads the job, not between reads. A Shop may have at most `SHOP_QUEUED_JOBS_MAX` (20)
  browser jobs waiting to run; one more `enqueue` is a 429 `GGT_TOO_MANY_REQUESTS` with `retry-after`, and nothing is
  written. Jobs the App enqueues from its own code are not counted.

## 0.13.0 (2026-12-07)

A minor version: `createAppTemplate`'s `kitPackage` option is new API. Nothing is breaking. Two hardening fixes
change what a browser sees on a bad cursor and on an unmapped database error, and the release workflow gains a
scan for the public mirror.

- **The App template can name the public package**. `createAppTemplate({ kitPackage })` takes
  this package's own name (the default, unchanged) or `@glowplatform/kit`. With the public name, the App depends on
  and imports `@glowplatform/kit`, its CI installs from npmjs with no registry sign-in, and a `kitTarball` must be
  npmjs's own tarball of this version. Any other name is refused.
- **Each release is scanned for the public mirror**. The publish workflow's new `mirror-scan`
  job exports and scans every version it publishes and gives the owner the push command in the run's summary. It
  pushes nothing: publishing each version publicly stays the owner's yes (`scripts/public-export/README.md`, "Each
  release").
- **An offset cursor must be a safe integer**. A `findMany` page cursor of the
  `arrayconnection:<n>` kind (a sort or a search) whose number is past `Number.MAX_SAFE_INTEGER` is now the same
  400 "Invalid cursor" as any other bad cursor, instead of a 500. A page's offset and limit are sent to Postgres as
  bound parameters. Cursors the Kit hands out are unchanged.
- **The browser no longer sees Postgres's own error text**. A database error the Kit does not map
  (it maps unique, foreign-key and not-null violations, and a lost connection) now reaches the browser as
  `GGT_UNKNOWN: The database could not complete this request.` with status 500: from a read or action on
  `/_kit/rpc`, from an action that lets its `api` call's database error escape, and from a background job the
  browser enqueued (`jobResult`). The full error is still logged and reported as before. The App's own server code
  (`api` in an action) still sees the full text.
- **minimatch 11.0.10**, in the lockfile and the App template's pin. The Kit was not affected by
  GHSA-3924-r96c-gp9w: it reaches minimatch only through `@fastify/static` and `glob`, once at start, with options
  it sets itself.

## 0.12.0 (2026-12-05)

A minor version: `INTEL_API_KEY`, `intelKey(env)` and `INTEL_KEY_ENV_OLD` are new API. Nothing is breaking:
an App with only `GLOW_INTEL_API_KEY` set behaves as on 0.11.0, apart from one deprecation warning at start.

- **intel-export reads `INTEL_API_KEY`**. `GLOW_` is the Platform's prefix,
  and an App's own secret may not use it, so the key moves to `INTEL_API_KEY`. When that is unset or blank the
  Kit still reads `GLOW_INTEL_API_KEY`, as before, and logs a deprecation warning at start. A set
  `INTEL_API_KEY` wins, and the 32-character minimum applies to whichever name is used. `intelKey(env)` and
  `INTEL_KEY_ENV_OLD` are new exports, and `INTEL_KEY_ENV` now names `INTEL_API_KEY`. Nothing changes for an
  App with only the old name set. A later minor removes the fallback.
- **shop/redact logs one line per file page**: `gdpr: shop/redact file page`, with `filePage`
  holding the page number, the files listed, kept and deleted, and whole milliseconds for each stage (`connectMs`,
  `lockWaitMs`, `listMs`, `checkMs`, `deleteMs`, `saveMs`, `commitMs`) and the two hold times: `lockHeldMs` (the
  Shop row's `for share`, granted to commit, which is the longest a reinstall waits behind the page) and
  `connectionHeldMs` (BEGIN to commit, one of the pool's connections). Counts and durations only: no key, no prefix.
  It is how a real bucket's page is measured. Nothing else changes.
- **The App template ships its own CI**. `createAppTemplate` now emits
  `.github/workflows/ci.yml` for both kinds: it runs on push to `main` and `dev` and on pull requests, then
  `npm install`, `npm run typecheck` and `npm run build`. Without it the release driver fails an App's first
  release as "No CI". In the private build the workflow signs in to Google with Workload Identity Federation
  (repository variables `GLOW_WIF_PROVIDER` and `GLOW_KIT_READER_SA`, no stored token) to install the Kit
  from `npm-all`, the virtual repository beside the one the Kit is published to: the
  Platform's release build allows the Kit only from there, and the App's reader account reads only there.
- **The App template can ship its `package-lock.json`**. `createAppTemplate` takes an
  optional `kitTarball: { resolved, integrity }`, this Kit version's tarball as the caller's own lockfile pins
  it. Given it, the template emits `package-lock.json` with the Kit there and every other package from the
  Kit's own lockfile (its runtime dependencies plus the template's `typescript`, `@types/node` and `esbuild`,
  all from registry.npmjs.org), and its CI installs with `npm ci`. A created App's first release then passes
  the release's source check without a hand-committed lockfile. The Kit can't pin its own tarball, since the
  template ships inside it, so the caller supplies that one entry. Without `kitTarball` the template is as
  before: no lockfile, and CI runs `npm install`. `npm run template-lock` regenerates the lock base
  (`src/template/lock-base.ts`) after a dependency change, and a test fails until it does.

## 0.11.0 (2026-12-04)

A minor version: `defineApp({ seed })`, `glow-kit seed` and `createAppTemplate({ kind: "plain" })` are
new API. Nothing is breaking: an App that sets none of them, and runs without `GLOW_DEV_ENVIRONMENT`,
behaves as on 0.10.0.

- **`createAppTemplate({ kind: "plain" })`**: the template for an App without Shopify.
  A bare `defineApp` with no Shopify modules, webhooks, toml, env or App Bridge, an example route, and a README
  on what the Kit does and does not give such an App. Without `kind` the output is the Shopify template's, byte for byte. A
  bare `defineApp` was confirmed to boot on the `gcp` adapter with only the Platform's env and
  `DATABASE_URL`: it needed no Kit change.
- **`defineApp({ seed })` and `glow-kit seed`**: a Dev Environment's sample data.
  The Platform runs the hook after migrations on create and on `glow env reset`, in one transaction, only
  where `GLOW_DEV_ENVIRONMENT` is set. See the README, "Seeding a Dev Environment".
- **A Dev Environment takes webhooks over HTTPS**. With `GLOW_DEV_ENVIRONMENT` set, only
  the HTTPS door is mounted (verified with the environment's own secret, as before), the Pub/Sub topic check
  is skipped, and shop-level subscriptions go to `SHOPIFY_APP_URL`. Nothing changes where it is unset.
- The public export's README is rewritten for developers, and its LICENSE names Victoria Garland Creative
  Inc. as the holder.
- Release tooling only: a pushed `v*.*.*` tag publishes the Kit to Artifact Registry, with the owner's tag
  ruleset as the approval. This version is the first one that route can publish.

## 0.10.0 (2026-12-02)

A minor version, not a patch: it has a breaking change (below), and before 1.0 a breaking change
takes a minor bump, as 0.9.0 did. No export or option changes shape.

- **A bundled App passes the Platform's mount check**. `glow-kit build` bundles with
  esbuild `keepNames`, which made the inline mount watcher call `__name`, a helper the page does not
  have. The watcher threw, and the Platform's mount check failed with `page errors: __name is not
  defined`, so a release started from the bundle (Kit ≥ 0.8.4) never got traffic. The serialised
  watcher now carries its own no-op `__name`. An App started from source is unchanged.
- **`/health` `failedJobs` no longer makes the database log an error** for an App with no jobs schema. It counted failed jobs first and learnt the table was missing from the
  refusal, so every uncached `/health` logged `relation "pgboss.job" does not exist` on the server and
  an error line in the App: about 2,000 a day from platform-api. It now asks `to_regclass` first and
  returns the same `ok: null`, `jobs schema not migrated`, with no failing query. A role without
  USAGE on the schema still gets `jobs schema not readable`.
- **`/health` reports `shopDomainIndex`** for an App with `compat` and a `shopifyShop` model that has
  `myshopifyDomain` (item 2). It is `ok` when the Shop table has a unique,
  non-partial index on `lower(<domain column>)`, and 503 `missing` when it does not.
- **compat, closer to Gadget**: a timed-out statement is cancelled with a
  protocol CancelRequest for its own backend, never by pid alone; `api.internal` writes
  and a bare `Runner.query` outside a transaction are bounded like a read; a bounded
  read sends its bounds with `BEGIN`, three round trips instead of four; only the Kit's own
  bound is reported as "too long"; and a lost database connection is
  `GGT_SERVICE_UNAVAILABLE` (503), not pg's raw message, for errors the database layer raised. Docs: bulk actions commit
  per input outside a transaction, and triggers are not enforced.
- **export** refuses before writing anything when two Shops share a domain once lower-cased, and
  that check runs under the source's request gate, retries included.
- **redaction**: an own `toString` key gets Gadget's error, and `quotedValuesOf` is memoised.
- Tests only: webhook and GDPR contention tests wait for what they assert, and each test process gets its own compat work folder, so seam files run in parallel.

**Breaking in 0.10.0 (compat Apps only):** `/health` can turn from 200 to 503. An App with `compat`
and a `shopifyShop` model whose Shop table has no unique, non-partial index on `lower(<domain
column>)` now fails `/health` with `shopDomainIndex: missing`, and with it a Platform
release's mount check, so the release gets no traffic. **Before upgrading**, check that no two rows
share a domain once lower-cased, then add the index; `port-schema` emits it as
`<table>_myshopify_domain_lower_key` (any name counts).

## 0.9.0 (2026-12-01)

A minor version, not a patch: it has a breaking change (below), and before 1.0 a breaking change
takes a minor bump, as 0.8.0 did for `GLOW_INTEL_API_KEY`.

- On the gcp adapter, `glow-kit start` and `worker` wait for outbound connectivity before the port
  opens. A new Cloud Run instance on Direct VPC egress drops its first outbound connections for
  seconds; the Kit now tries short TCP connects to `KIT_EGRESS_CHECK` (default `shopify.com:443`)
  until one answers, so Cloud Run's startup probe holds traffic and a merchant's first request is
  not the one that pays. Bounded by `KIT_EGRESS_WAIT_MS` (default 60 s, at most 90 s), after which
  the App starts anyway with a warning; the wait is logged either way. Other adapters and
  `glow run` are unchanged.
- `glow-kit webhooks toml --check --platform-id <id>` exits 1 when the committed
  `shopify.app.toml`'s `pubsub://` subscriptions, or the declared `delivery.<env>.pubsubTopic`,
  are not `<id>-shopify-<suffix>`, naming each topic: a file copied from another App now fails the
  drift check instead of the deploy. Without the flag `--check` is unchanged. Four new exports from
  `@glowplatform/kit/webhooks` do the same checks in code: `isPlatformAppId(id)`,
  `isPlatformAppTopic(topic, id)` (`<id>-shopify-<suffix>`, the whole name), `configPubsubTopics(source)`
  (the `pubsub://` topics a `shopify.app.toml` names) and `foreignConfigTopics(source, platformId)`
  (those that are not the App's own).
- The public export ships the owner's audited package (`@glowplatform/kit`, a short public
  README, the Platform's two project ids as `DEFAULT_PUBSUB_PROJECTS`), and a mirror command builds,
  scans (gitleaks required) and commits each version once to the public mirror, pushing main and
  its tag atomically only with `--push`. Nothing is published by this release itself.
- Pub/Sub door: a push whose message has no string `data`, or whose `attributes` is not a map, is
  acked and quarantined as `envelope bad` instead of a `400` that ran up to 100 redeliveries into
  the dead-letter topic. A push that is not an envelope at all is still a `400`. Tests cover the
  quarantine trim and a failed flush, `waitForNoLockWaiters` throws at its deadline, and a test
  pins the table privileges the Kit's SQL needs.

**Breaking in 0.9.0:**

- `QuarantineReason` has a sixth member, `"envelope bad"`. An exhaustive `switch` over it (a
  `never` default) stops compiling until it handles the new reason.
- `forgedToday` counts `envelope bad`, so it can rise on an App whose secret is right.

The README's Breaking notes now also state two requirements that this release did not add:
`webhooks.apiVersion` (a process that mounts a door without it refuses to start) and the Pub/Sub
door's `SHOPIFY_API_SECRET`. An App that upgrades should check both before it deploys.

## 0.8.4 (2026-11-30)

- A built bundle survives a container image. Image layers keep file mtimes to whole seconds, so
  `glow-kit start` refused every bundle in an image as stale (`package-lock.json changed since
  \`glow-kit build\``) and started from source. It now also accepts a current mtime equal to the
  recorded one cut to whole seconds; the size check is unchanged.
- Stored files that several rows name are reference-counted: a file another row still names is
  never deleted. A new table, `kit.file_refs`, is in `KIT_SCHEMAS`, so the Platform migrator
  creates it. A write that names a file which no longer exists is refused (`GGT_INVALID_RECORD`).
  `glow-kit files sweep [--apply] [--min-age-hours <n>]` finds orphaned files, and with
  `--apply` deletes them.
- The export instructions state that `DATABASE_URL` must use the App's `a_<id>_owner` role on a
  Platform App, since an export applies idempotent DDL.
- Tests keep nine reviewer regression probes for cross-Shop file claims, deleteMany rollback and
  relation key precedence.
- A new `./template` subpath exports `createAppTemplate`, which returns a deterministic file tree
  for a standalone Kit App (a minimal admin, build and start scripts, and local and Dev App
  instructions) with the App's name and its Platform-minted webhook topics filled in. It only
  returns files; it provisions nothing.

## 0.8.3 (2026-11-30)

- `@glowplatform/kit/mount` exports `markReactVersion(version)`. It sets
  `<html data-glow-react="<version>">`, so a release's mount check can confirm that the page
  loaded one React version. Call it once at startup with `React.version` from `react` itself.
