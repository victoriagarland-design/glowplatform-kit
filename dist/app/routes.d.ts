import type { FastifyInstance, HTTPMethods } from "fastify";
import type { AppDefinition, KitModule, RouteHandler } from "./types.js";
/** Paths the Kit owns; an App route on one of them is a startup error. */
export declare const RESERVED_PATHS: string[];
export declare const RESERVED_PREFIXES: string[];
export interface ParsedRouteFile {
    kind: "route";
    /** Folder relative to the routes root, posix, "" for the root. */
    dir: string;
    methods: HTTPMethods[];
    url: string;
}
export type ParsedFile = ParsedRouteFile | {
    kind: "scope";
    dir: string;
} | {
    kind: "ignore";
};
/** Parse a route file's path (relative to the routes folder) into method(s) and URL. */
export declare function parseRouteFile(relPath: string): ParsedFile;
export declare function isReservedPath(url: string): boolean;
interface LoadedRoute extends ParsedRouteFile {
    file: string;
    handler: RouteHandler<any>;
}
type ScopePlugin = (server: FastifyInstance) => unknown;
/**
 * Every file under the routes folder `root`, sorted: `rel` is the posix key,
 * `file` the absolute path. The loader parses each key before importing it
 * (a test is skipped, a stray file is an error); `glow-kit build` imports the
 * same list statically, skipping what the parse skips.
 */
export declare function routeFiles(root: string): Promise<Array<{
    rel: string;
    file: string;
}>>;
export declare function loadRoutes(app: AppDefinition): Promise<{
    routes: LoadedRoute[];
    scopes: Map<string, ScopePlugin>;
}>;
/** The built-in routes module: mounts the App's Gadget-style routes. */
export declare function routesModule(): KitModule;
export {};
