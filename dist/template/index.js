import { readFileSync } from "node:fs";
import { resolveWebhooks } from "../webhooks/declare.js";
import { KIT_PACKAGE, KIT_REGISTRY } from "../kit-package.js";
const kit = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8"));
const json = (value) => JSON.stringify(value, null, 2) + "\n";
export function createAppTemplate(options) {
    const { appId, displayName, webhookTopic, devWebhookTopic } = options;
    if (!/^[a-z][a-z0-9-]{1,39}$/.test(appId))
        throw new Error("appId must be 2–40 lowercase letters, digits or hyphens, starting with a letter");
    if (typeof displayName !== "string" || !displayName.trim())
        throw new Error("displayName must not be blank");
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
    const installNote = KIT_REGISTRY ? ` after\nconfiguring access to the private ${KIT_PACKAGE.split("/")[0]} npm registry` : "";
    return Object.freeze({
        "package.json": json({
            name: appId, version: "0.0.0", private: true, type: "module",
            engines: { node: ">=24 <27" },
            scripts: { typecheck: "tsc --noEmit", build: "node scripts/build-web.mjs && glow-kit build app.ts", start: "glow-kit start app.ts" },
            dependencies: { [KIT_PACKAGE]: kit.version },
            devDependencies: { "@types/node": kit.devDependencies["@types/node"], typescript: kit.devDependencies.typescript, esbuild: kit.dependencies.esbuild },
        }),
        "app.ts": `import { defineApp } from "${KIT_PACKAGE}/app";
import { shopifyAuth } from "${KIT_PACKAGE}/auth";

export default defineApp({
  id: ${JSON.stringify(appId)},
  root: import.meta.dirname,
  modules: [shopifyAuth({ scopes: [] })],
  admin: { dist: "web/dist", appBridge: true, mountSignal: "explicit" },
  webhooks: ${JSON.stringify(webhooks, null, 2)},
});
`,
        "web/index.html": '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Glow App</title></head><body><main id="app"></main><script type="module" src="/main.js"></script></body></html>\n',
        "web/main.ts": `import { markMounted } from "${KIT_PACKAGE}/mount";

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
        "shopify.web.toml": `name = ${JSON.stringify(displayName)}
roles = ["frontend", "backend"]

[commands]
dev = "npm run build && npm start"
`,
        ".vscode/extensions.json": json({ recommendations: ["dbaeumer.vscode-eslint", "esbenp.prettier-vscode"] }),
        ".gitignore": "node_modules/\n.env\n.env.*\n!.env.example\n.glow-kit/\nweb/dist/\n",
        ".env.example": "# Supply local-only values in your shell (this file is not loaded automatically).\nDATABASE_URL=\nSHOPIFY_API_KEY=\nSHOPIFY_API_SECRET=\nKIT_TOKEN_KEYS=\nSHOPIFY_APP_URL=\nGLOW_ADAPTER=local\nGLOW_ENV=preview\n",
        "README.md": `# App development

This is a minimal Shopify App built with Glow Kit. Its display name is a string
in web/main.ts; its production and Dev App webhook topics are explicit in app.ts.
The Platform supplies these topics when creating the two Apps. Do not replace
one environment's topic with the other's or guess a topic name.

## Local development (v1.3)

Use Node 24, PostgreSQL 18 and the Shopify CLI. Install with npm install${installNote}. Commit
the resulting package-lock.json. Run npm run typecheck and npm run build.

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
