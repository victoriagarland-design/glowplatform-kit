import type { FastifyInstance, RouteOptions } from "fastify";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { KitModule } from "../app/types.js";
export declare const FILES_PREFIX = "/_files/";
export declare const LOCAL_FILES_PATH = "/_files/local/";
export declare const IMMUTABLE = "public, max-age=31536000, immutable";
export declare const NO_STORE = "private, no-store";
/** Route config a `/_files/` route sets to be cacheable by shared caches. */
export interface FilesRouteConfig {
    files?: {
        cache?: "public";
    };
}
/** True when a request path (raw, as on the wire) is under /_files, once decoded as the router decodes it. */
export declare function isFilesPath(rawUrl: string | undefined): boolean;
/**
 * Wrap `res.writeHead` so a response under /_files/ leaves with the cache
 * rule's Cache-Control, whatever set the headers before. Idempotent.
 */
export declare function guardFilesResponse(req: IncomingMessage, res: ServerResponse): void;
/**
 * Register a route under /_files/. The only way to: any other route there is
 * refused at boot. Its responses obey the cache rule like every /_files/
 * response; set `config: { files: { cache: "public" } }` only for content
 * that is public and identical for every caller (never per-Shop: the CDN
 * caches a public response whatever Authorization or Cookie it came with).
 */
export declare function filesRoute(fastify: FastifyInstance, route: RouteOptions): void;
/** The Cache-Control a `/_files/` response leaves with. */
export declare function filesCacheControl(status: number, declaredPublic: boolean, current: string | undefined): string;
/** Tested against servableType's output (lower case, one type, at most a charset). */
export declare const INLINE_TYPES: RegExp;
/** The headers a stored file is served with: its type parsed strictly, then disposition and CSP from that. */
export declare function fileServingHeaders(contentType: string, opts?: {
    inline?: boolean;
}): {
    type: string;
    inline: boolean;
    csp: string | undefined;
};
export declare function filesModule(): KitModule;
