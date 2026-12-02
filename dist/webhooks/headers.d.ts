import type { Env } from "../host/types.js";
export type CanonicalField = "topic" | "shopDomain" | "webhookId" | "eventId" | "apiVersion" | "triggeredAt" | "hmac";
/** Header or attribute name → canonical field, or undefined for anything else. */
export declare function canonicalName(name: string): CanonicalField | undefined;
/** Pick Shopify's fields out of headers or attributes. The first value wins for a repeated name. */
export declare function canonicalFields(source: Readonly<Record<string, unknown>>): Partial<Record<CanonicalField, string>>;
export declare const SHOP_DOMAIN: RegExp;
/** A topic as Shopify spells it in the header: `products/update`. */
export declare function isTopic(topic: unknown): topic is string;
export type ParsedMeta = {
    ok: true;
    webhookId: string;
    eventId: string | null;
    topic: string;
    shopDomain: string;
    apiVersion: string | null;
    triggeredAt: Date | null;
} | {
    ok: false;
    reason: string;
};
/** Validate the fields every webhook needs. Reasons are for the log only; doors answer fixed strings. */
export declare function parseMeta(f: Partial<Record<CanonicalField, string>>): ParsedMeta;
/**
 * Where a topic's payload names its own Shop (glow-platform#58). Shopify's HMAC
 * signs only the body, so X-Shopify-Shop-Domain can be swapped on a captured
 * delivery; where the signed body names the Shop, the two must agree. Surveyed
 * over the 41 topics the Apps subscribe to (Shopify's sample payloads plus the
 * golden recordings): only these five carry a Shop domain. `app_subscriptions/
 * update` carries `admin_graphql_api_shop_id`, a Shop gid the door has nothing
 * to compare with; the rest carry no Shop field (`shop_money` is a currency).
 */
export declare const PAYLOAD_SHOP_FIELD: Readonly<Record<string, string>>;
/**
 * The Shop domain a delivery's signed body names, lower-cased, or undefined
 * when its topic names none (or the body does not parse, or leaves the field
 * out: the store then answers 400, or there is nothing to compare).
 */
export declare function payloadShop(topic: string, body: Buffer): string | undefined;
/**
 * The app secrets a webhook HMAC may be signed with: SHOPIFY_API_SECRET, then
 * SHOPIFY_API_SECRET_PREVIOUS (comma-separated for more than one) while a
 * rotation overlaps. Blank entries are ignored.
 */
export declare function webhookSecrets(env: Env): string[];
/** Constant-time check of a base64 X-Shopify-Hmac-Sha256 over `body` against every secret. */
export declare function verifyHmac(body: Buffer, presented: string | undefined, secrets: readonly string[]): boolean;
/** Shopify's signature for `body` (tests and the reconcile path's synthetic deliveries do not need it). */
export declare function signWebhook(body: Buffer | string, secret: string): string;
