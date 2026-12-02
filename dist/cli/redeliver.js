import fs from "node:fs";
import { createHmac } from "node:crypto";
import { parseMeta, SHOP_DOMAIN } from "../webhooks/headers.js";
const USAGE = `glow-kit gdpr redeliver --payload <raw.json> --id <Gadget-request-id>
  --topic <shop/redact|customers/redact> --shop <shop.myshopify.com> --api-version <version>
  (--https <https://App/_kit/webhooks/https> | --pubsub <projects/PROJECT/topics/TOPIC>)
  [--dry-run | --send]
Dry-run is the default: no credentials required, no requests sent. --send requires
SHOPIFY_API_SECRET; Pub/Sub also requires GOOGLE_OAUTH_ACCESS_TOKEN (publish permission).
Acceptance is not completion: wait for kit.gdpr_requests to reach done, then rerun export.`;
export async function redeliverCommand(args, deps = {}) {
    const d = {
        env: process.env, read: (file) => fs.readFileSync(file), fetch: globalThis.fetch,
        out: (text) => process.stdout.write(text), err: (text) => process.stderr.write(text), ...deps,
    };
    if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
        d.out(USAGE + "\n");
        return 0;
    }
    const values = new Map();
    const flags = new Set();
    const valued = new Set(["--payload", "--id", "--topic", "--shop", "--api-version", "--https", "--pubsub"]);
    const refuse = (reason) => { d.err(`gdpr redeliver: ${reason}\n${USAGE}\n`); return 2; };
    for (let i = 0; i < args.length; i++) {
        const flag = args[i];
        if (values.has(flag) || flags.has(flag))
            return refuse("duplicate option");
        if (["--send", "--dry-run"].includes(flag)) {
            flags.add(flag);
            continue;
        }
        if (!valued.has(flag) || !args[i + 1] || args[i + 1].startsWith("--"))
            return refuse("unknown option or missing value");
        values.set(flag, args[++i]);
    }
    if (flags.has("--send") && flags.has("--dry-run"))
        return refuse("choose --send or --dry-run");
    for (const key of ["--payload", "--id", "--topic", "--shop", "--api-version"]) {
        if (!values.get(key))
            return refuse(`missing ${key}`);
    }
    const id = values.get("--id");
    const topic = values.get("--topic");
    const shop = values.get("--shop");
    const version = values.get("--api-version");
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(id))
        return refuse("invalid Gadget request id");
    if (!["shop/redact", "customers/redact"].includes(topic))
        return refuse("only redaction topics are supported");
    if (!SHOP_DOMAIN.test(shop) || !/^[A-Za-z0-9_-]{1,32}$/.test(version))
        return refuse("invalid shop or API version");
    const https = values.get("--https"), pubsub = values.get("--pubsub");
    if (Boolean(https) === Boolean(pubsub))
        return refuse("choose exactly one HTTPS door or Pub/Sub topic");
    if (https) {
        try {
            const url = new URL(https);
            if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.pathname !== "/_kit/webhooks/https")
                return refuse("expected an HTTPS webhook door without credentials, query or fragment");
        }
        catch {
            return refuse("invalid HTTPS door");
        }
    }
    if (pubsub && !/^projects\/[a-z][a-z0-9-]{4,61}[a-z0-9]\/topics\/[A-Za-z][A-Za-z0-9._~+%-]{2,254}$/.test(pubsub))
        return refuse("invalid fully qualified Pub/Sub topic");
    let body;
    try {
        body = Buffer.from(d.read(values.get("--payload")));
        if (body.length === 0 || body.length > 1024 * 1024)
            return refuse("payload must be 1 byte to 1 MiB");
        const payload = JSON.parse(body.toString("utf8"));
        if (!payload || Array.isArray(payload) || payload.shop_domain !== shop)
            return refuse("payload shop_domain must match --shop");
    }
    catch {
        return refuse("cannot read a valid JSON payload");
    }
    const attributes = {
        "X-Shopify-Topic": topic, "X-Shopify-Shop-Domain": shop,
        "X-Shopify-Webhook-Id": `gadget-gdpr-${id}`, "X-Shopify-API-Version": version,
    };
    d.out(`${flags.has("--send") ? "send" : "dry-run"}: ${topic}, webhook gadget-gdpr-${id}, ${body.length} bytes, API ${version}, ${https ? "HTTPS" : "Pub/Sub"} ${https ?? pubsub}\n`);
    if (!flags.has("--send"))
        return 0;
    const secret = d.env.SHOPIFY_API_SECRET;
    if (!secret || (pubsub && !d.env.GOOGLE_OAUTH_ACCESS_TOKEN))
        return refuse("missing send credentials (environment only)");
    attributes["X-Shopify-Hmac-Sha256"] = createHmac("sha256", secret).update(body).digest("base64");
    if (!parseMeta({ topic, shopDomain: shop, webhookId: attributes["X-Shopify-Webhook-Id"], apiVersion: version }).ok)
        return refuse("invalid webhook metadata");
    try {
        const response = await d.fetch(https ?? `https://pubsub.googleapis.com/v1/${pubsub}:publish`, {
            method: "POST", redirect: "error", signal: AbortSignal.timeout(30_000),
            headers: https ? { ...attributes, "Content-Type": "application/json" } : {
                Authorization: `Bearer ${d.env.GOOGLE_OAUTH_ACCESS_TOKEN}`, "Content-Type": "application/json",
            },
            body: https ? body : JSON.stringify({ messages: [{ data: body.toString("base64"), attributes }] }),
        });
        await response.body?.cancel();
        if (!response.ok) {
            d.err(`gdpr redeliver: delivery rejected (HTTP ${response.status}); not marked done\n`);
            return 1;
        }
        d.out("Accepted for delivery; verify kit.gdpr_requests reaches done before cutover.\n");
        return 0;
    }
    catch {
        d.err("gdpr redeliver: delivery failed or acknowledgement unknown; verify the ledger before retrying with the same id\n");
        return 1;
    }
}
