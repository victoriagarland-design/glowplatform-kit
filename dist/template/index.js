import { readFileSync } from "node:fs";
import { resolveWebhooks } from "../webhooks/declare.js";
import { kitRef } from "../kit-package.js";
import { appDevDependencies, appLockfile, checkKitTarball } from "./lock.js";
const kit = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const json = (value) => JSON.stringify(value, null, 2) + "\n";
export function createAppTemplate(options) {
    const kind = options.kind ?? "shopify";
    if (kind !== "shopify" && kind !== "plain")
        throw new Error(`kind must be "shopify" or "plain", not ${JSON.stringify(kind)}`);
    const { appId, displayName } = options;
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(appId))
        throw new Error("appId must be 2–40 lowercase letters, digits or hyphens, starting with a letter");
    if (typeof displayName !== "string" || !displayName.trim())
        throw new Error("displayName must not be blank");
    const k = kitRef(options.kitPackage);
    const kitTarball = options.kitTarball === undefined ? undefined : checkKitTarball(options.kitTarball, kit.version, k);
    if (kind === "plain") {
        if ("webhookTopic" in options || "devWebhookTopic" in options)
            throw new Error("a plain App has no webhook topics: the Kit's webhook doors are Shopify's");
        return plainTemplate(appId, displayName, kitTarball, k);
    }
    const { webhookTopic, devWebhookTopic } = options;
    if (webhookTopic === devWebhookTopic)
        throw new Error("production and Dev App topics must be distinct");
    const webhooks = {
        apiVersion: "2026-10",
        delivery: {
            production: { pubsubTopic: webhookTopic },
            dev: { pubsubTopic: devWebhookTopic },
        },
    };
    resolveWebhooks(webhooks, { appId });
    const common = commonFiles(appId, displayName, kitTarball, k);
    return Object.freeze({
        "package.json": common["package.json"],
        ...lockFile(common),
        "app.ts": `import { defineApp } from "${k.name}/app";
import { shopifyAuth } from "${k.name}/auth";

export default defineApp({
  id: ${JSON.stringify(appId)},
  root: import.meta.dirname,
  modules: [shopifyAuth({ scopes: [] })],
  admin: { dist: "web/dist", appBridge: true, mountSignal: "explicit" },
  webhooks: ${JSON.stringify(webhooks, null, 2)},
});
`,
        "web/index.html": common["web/index.html"],
        "web/main.ts": common["web/main.ts"],
        "scripts/build-web.mjs": common["scripts/build-web.mjs"],
        "tsconfig.json": common["tsconfig.json"],
        "shopify.web.toml": `name = ${JSON.stringify(displayName)}
roles = ["frontend", "backend"]

[commands]
dev = "npm run build && npm start"
`,
        ".vscode/extensions.json": common[".vscode/extensions.json"],
        ".gitignore": common[".gitignore"],
        ".github/workflows/ci.yml": common[".github/workflows/ci.yml"],
        ".env.example": "# Supply local-only values in your shell (this file is not loaded automatically).\nDATABASE_URL=\nSHOPIFY_API_KEY=\nSHOPIFY_API_SECRET=\nKIT_TOKEN_KEYS=\nSHOPIFY_APP_URL=\nGLOW_ADAPTER=local\nGLOW_ENV=preview\n",
        "README.md": `# App development

This is a minimal Shopify App built with Glow Kit. Its display name is a string
in web/main.ts; its production and Dev App webhook topics are explicit in app.ts.
The Platform supplies these topics when creating the two Apps. Do not replace
one environment's topic with the other's or guess a topic name.

## Local development (v1.3)

Use Node 24, PostgreSQL 18 and the Shopify CLI. ${installLine(kitTarball, k)}

App creation must supply the Dev App's Shopify record/configuration and a Dev
Shop. Use that record, never the production Shopify record. Provisioning those
resources is outside this template. With its shopify.app.dev.toml present, run
shopify app dev --config dev. Shopify CLI reads shopify.web.toml and starts the
Kit's local mode through npm run build && npm start.

Before starting, supply DATABASE_URL for a local database, SHOPIFY_API_KEY and
SHOPIFY_API_SECRET for that Dev Shopify record, KIT_TOKEN_KEYS for local token
encryption, SHOPIFY_APP_URL for the tunnel URL, GLOW_ADAPTER=local, and GLOW_ENV=preview. The preview environment uses the HTTPS
webhook door through the local tunnel; the Dev App release uses its Pub/Sub topic. See
.env.example for the variable names; Kit does not automatically load it.
Before the first start, initialize the jobs schema in that local database with
npx glow-kit migrate-jobs app.ts. Repeat this command after Kit upgrades.
Generate a fresh local key with generateKeyEntry from glow-kit/auth rather than
sharing a production key. Keep secrets in your shell, never in this repository.
The Platform's glow dev wrapper can supply the tunnel and environment once a
Dev slot has been provisioned; this template does not create a Dev slot.

The initial page shows the display name and explicitly reports its mount to the
Kit. Add your UI and request only the Shopify scopes it needs (initially none).
Kit supplies Shopify auth, uninstall handling and compliance webhook plumbing;
add the data models and GDPR handlers your App needs before storing Shop data.

## Release to the Dev App

Push a branch to this App's GitHub repository and use the Platform's Dev App
release flow for that branch. The Dev App has its own Shopify record and topic.
This template supplies no release workflow, provisioning, billing or Partner
Link. Do not deploy or change production Shopify configuration for local work.
`,
    });
}
function ciWorkflow(lockfile, k) {
    const scope = k.name.split("/")[0];
    const head = `name: CI

on:
  push:
    branches: [main, dev]
  pull_request:

permissions:
  contents: read${k.registry ? "\n  id-token: write" : ""}

concurrency:
  group: ci-\${{ github.ref }}
  cancel-in-progress: true

jobs:
  ci:
    name: CI
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
      - uses: actions/setup-node@v5
        with:
          node-version: 24
`;
    const auth = k.registry
        ? `      # The private ${scope} registry needs a short-lived read token from Google sign-in.
      - name: Registry sign-in is configured
        env:
          WIF_PROVIDER: \${{ vars.GLOW_WIF_PROVIDER }}
          READER_SA: \${{ vars.GLOW_KIT_READER_SA }}
        run: |
          if [ -z "$WIF_PROVIDER" ] || [ -z "$READER_SA" ]; then
            echo "::error::Set the repository variables GLOW_WIF_PROVIDER and GLOW_KIT_READER_SA so CI can install ${k.name}"
            exit 1
          fi
      - id: auth
        uses: google-github-actions/auth@7c6bc770dae815cd3e89ee6cdf493a5fab2cc093 # v3.0.0
        with:
          workload_identity_provider: \${{ vars.GLOW_WIF_PROVIDER }}
          service_account: \${{ vars.GLOW_KIT_READER_SA }}
          token_format: access_token
          access_token_lifetime: 600s
      - name: Point npm at the private registry
        env:
          NPM_TOKEN: \${{ steps.auth.outputs.access_token }}
        run: |
          {
            echo "${scope}:registry=${k.registry}"
            echo "${k.registry.replace(/^https?:/, "")}:_authToken=$NPM_TOKEN"
          } > "$RUNNER_TEMP/npmrc"
          echo "NPM_CONFIG_USERCONFIG=$RUNNER_TEMP/npmrc" >> "$GITHUB_ENV"
`
        : "";
    return `${head}${auth}      - run: ${lockfile ? "npm ci" : "npm install"}
      - run: npm run typecheck
      - run: npm run build
`;
}
const installNote = (k) => (k.registry ? ` after\nconfiguring access to the private ${k.name.split("/")[0]} npm registry` : "");
const installLine = (kitTarball, k) => kitTarball
    ? `Install with npm ci${installNote(k)}: package-lock.json pins every package. After changing dependencies with
npm install, commit the updated package-lock.json. Run npm run typecheck and npm run build.`
    : `Install with npm install${installNote(k)}. Commit
the resulting package-lock.json. Run npm run typecheck and npm run build.`;
const lockFile = (common) => (common["package-lock.json"] === undefined ? {} : { "package-lock.json": common["package-lock.json"] });
function commonFiles(appId, displayName, kitTarball, k) {
    const pkg = {
        name: appId, version: "0.0.0", private: true, type: "module",
        engines: { node: ">=24 <27" },
        scripts: { typecheck: "tsc --noEmit", build: "node scripts/build-web.mjs && glow-kit build app.ts", start: "glow-kit start app.ts" },
        dependencies: { [k.name]: kit.version },
        devDependencies: appDevDependencies(kit),
    };
    return {
        "package.json": json(pkg),
        "package-lock.json": kitTarball ? appLockfile({ appId, packageJson: pkg, kitPackage: k.name, kitVersion: kit.version, kitTarball }) : undefined,
        "web/index.html": '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Glow App</title></head><body><main id="app"></main><script type="module" src="/main.js"></script></body></html>\n',
        "web/main.ts": `import { markMounted } from "${k.name}/mount";

const root = document.getElementById("app");
if (!root) throw new Error("App root is missing");
const heading = document.createElement("h1");
heading.textContent = ${JSON.stringify(displayName)};
root.append(heading);
markMounted();
`,
        "scripts/build-web.mjs": `import { build } from "esbuild";
import { mkdir, copyFile } from "node:fs/promises";

await mkdir("web/dist", { recursive: true });
await build({ entryPoints: ["web/main.ts"], outfile: "web/dist/main.js", bundle: true, platform: "browser", format: "esm", target: "es2022" });
await copyFile("web/index.html", "web/dist/index.html");
`,
        "tsconfig.json": json({ compilerOptions: { target: "ES2023", module: "NodeNext", moduleResolution: "NodeNext", strict: true, noEmit: true, skipLibCheck: true, lib: ["ES2023", "DOM"], types: ["node"] }, include: ["app.ts", "web/**/*.ts"] }),
        ".vscode/extensions.json": json({ recommendations: ["dbaeumer.vscode-eslint", "esbenp.prettier-vscode"] }),
        ".gitignore": "node_modules/\n.env\n.env.*\n!.env.example\n.glow-kit/\nweb/dist/\n",
        ".github/workflows/ci.yml": ciWorkflow(kitTarball !== undefined, k),
    };
}
function plainTemplate(appId, displayName, kitTarball, k) {
    const common = commonFiles(appId, displayName, kitTarball, k);
    return Object.freeze({
        "package.json": common["package.json"],
        ...lockFile(common),
        "app.ts": `import { defineApp } from "${k.name}/app";

export default defineApp({
  id: ${JSON.stringify(appId)},
  root: import.meta.dirname,
  routesDir: "api/routes",
  admin: { dist: "web/dist", mountSignal: "explicit" },
});
`,
        "api/routes/GET-hello.ts": `// GET /hello: an example route. Add yours in api/routes, one file per route (README, "Your routes").
import type { RouteHandler } from "${k.name}/app";

const route: RouteHandler = async ({ reply }) => reply.send({ hello: "world" });

export default route;
`,
        "web/index.html": common["web/index.html"],
        "web/main.ts": common["web/main.ts"],
        "scripts/build-web.mjs": common["scripts/build-web.mjs"],
        "tsconfig.json": json({ ...JSON.parse(common["tsconfig.json"]), include: ["app.ts", "api/**/*.ts", "web/**/*.ts"] }),
        ".vscode/extensions.json": common[".vscode/extensions.json"],
        ".gitignore": common[".gitignore"],
        ".github/workflows/ci.yml": common[".github/workflows/ci.yml"],
        ".env.example": "# Supply local-only values in your shell (this file is not loaded automatically).\nDATABASE_URL=\nGLOW_ADAPTER=local\nGLOW_ENV=preview\n",
        "README.md": `# App development

This is a minimal App built with Glow Kit, without Shopify. Its display name is
a string in web/main.ts. It was created as an App without Shopify and stays one:
an App's kind is fixed when it is created.

## What the Kit gives you here, and what it does not

The Kit runs the App: its routes, the page in web/, the database, jobs, logs,
and /livez and /health. Everything Shopify-shaped is left out, so you write your
own routes, users and auth. Nothing in this App knows who a request comes from
until your own code checks it.

Take inbound webhooks (from Stripe, GitHub or anyone else) on routes your App
mounts in api/routes, and verify each sender's signature yourself in that route.
The Kit's own webhook doors are for Shopify only and are not mounted here.

The browser RPC (/_kit/rpc) and the Gadget-shaped hooks (the compat layer's
models, actions and React hooks) are not available, because they resolve a
Shop and this App has none. Call your own routes with fetch instead.

## Your routes

Each file in api/routes is one route, named for its method and path:
GET-hello.ts serves GET /hello. Paths under /_kit/ and /_files/, and /health
and /livez, belong to the Kit.

## Local development

Use Node 24 and PostgreSQL 18. ${installLine(kitTarball, k)}

Before starting, supply DATABASE_URL for a local database, GLOW_ADAPTER=local and
GLOW_ENV=preview. See .env.example for the variable names; Kit does not
automatically load it. Before the first start, initialize the jobs schema in
that local database with npx glow-kit migrate-jobs app.ts. Repeat this command
after Kit upgrades. Then run npm start and open the URL it logs. Keep secrets in
your shell, never in this repository.

The initial page shows the display name and explicitly reports its mount to the
Kit. It is served to anyone who can reach the App: add your own auth before it
shows anything private.

## Release to the Dev App

Push a branch to this App's GitHub repository and use the Platform's Dev App
release flow for that branch. This template supplies no release workflow,
provisioning or billing.
`,
    });
}
