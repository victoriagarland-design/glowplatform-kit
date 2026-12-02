import type { FastifyReply, FastifyRequest } from "fastify";
import type { KitModule } from "./types.js";
export declare const SHOPIFY_ADMIN_ORIGIN = "https://admin.shopify.com";
/**
 * Referrer-Policy on every HTML response (glow-platform#1427). Shopify loads an
 * embedded App with its session token in the query string (`id_token`, a
 * 60-second JWT, beside `hmac`, `session` and `shop`), and a page's own
 * requests send that whole URL back as `Referer` by default. Cloud Run's request
 * log records the header in front of the Kit, so every RPC call from the admin
 * logged a live token. `strict-origin` sends only `https://<host>/`, and nothing
 * over plain HTTP. Nothing in the Kit reads `Referer`.
 */
export declare const REFERRER_POLICY = "strict-origin";
/** The validated shop of a request's query string, or null (absent, malformed, or given twice with different values). */
export declare function shopFromQuery(url: string): string | null;
/** The header value for a shop (or for none). */
export declare function frameAncestors(shop: string | null): string;
/** Set the directive on one reply from the request's `shop`. */
export declare function setFrameAncestors(request: FastifyRequest, reply: FastifyReply): void;
/** True when any policy in a Content-Security-Policy value (or list of them) has a frame-ancestors directive. */
export declare function hasFrameAncestors(value: unknown): boolean;
/**
 * A root onSend hook: every text/html response gets frame-ancestors, and
 * REFERRER_POLICY unless the route set a Referrer-Policy of its own. That
 * covers the admin index, the OAuth exit-iframe page and an App's own HTML
 * routes. A response whose own policy already has a frame-ancestors directive
 * (stored files under /_files, which are sandboxed, or a route that sets one)
 * keeps it. One whose policy has none (say only `script-src`) gets ours as a
 * second Content-Security-Policy header: a browser enforces every policy it
 * is sent, so the two intersect and neither is weakened.
 */
export declare function frameAncestorsModule(): KitModule;
