# Changelog

Versions before 0.8.3 are described in their commit messages; this file starts at 0.8.3.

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
