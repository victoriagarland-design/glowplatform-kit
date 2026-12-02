import pg from "pg";
import type { KitApi } from "../app/types.js";
import type { AppDefinition } from "../app/types.js";
import type { Env } from "../host/types.js";
import { type RunningApp } from "../runtime/start.js";
export { grantAll } from "./grants.js";
/** Seed a test Shop through the backend Internal API, without install actions or OAuth. */
export declare function seedShopifyShop(api: KitApi, fields: {
    id: string;
    myshopifyDomain: string;
    [field: string]: unknown;
}): Promise<Record<string, any>>;
export declare const DEFAULT_TEST_ADMIN_URL = "postgres://postgres@127.0.0.1:5418/postgres";
export declare const MIN_POSTGRES_MAJOR = 18;
export declare function testAdminUrl(env?: Env): string;
export interface TestDatabase {
    name: string;
    /** Connection string for the App (same credentials as the admin URL). */
    url: string;
    /** e.g. "18.1" */
    serverVersion: string;
    /** The role the tests connect as (`current_user` on the admin URL), so an assertion never assumes `postgres`. */
    role: string;
    /** Refuse new connections to this database and terminate the open ones. */
    block(): Promise<void>;
    /** Accept connections again. */
    unblock(): Promise<void>;
    /** Run SQL as the admin, inside this database. */
    sql<R extends pg.QueryResultRow = pg.QueryResultRow>(text: string, params?: unknown[]): Promise<R[]>;
    drop(): Promise<void>;
}
/** Create a fresh, empty database for one suite on the test cluster. */
/**
 * Refuse a test server the seam tests would misread. Postgres 18+ (MIN_POSTGRES_MAJOR), and UTF8: a database
 * made from a SQL_ASCII template1 (`initdb` under `LC_ALL=C` without `-E UTF8`) compares bytes, not
 * characters, so the GDPR redaction's Unicode separators stop matching and dozens of tests fail for a reason
 * that has nothing to do with the code (seen 2026-11-28). Initialize a local server with
 * `initdb -E UTF8 --locale=en_US.UTF-8` (and start it with `LC_ALL=en_US.UTF-8` on macOS).
 */
export declare function checkTestServer(server: {
    version: string;
    encoding: string;
}, where: string): void;
export declare function createTestDatabase(opts?: {
    adminUrl?: string;
    prefix?: string;
}): Promise<TestDatabase>;
/** A Postgres URL on a local port where nothing listens: a stopped database server. */
export declare function stoppedDatabaseUrl(): Promise<string>;
export interface TestApp extends RunningApp {
    /** fetch() against the App's base URL. */
    fetch(path: string, init?: RequestInit): Promise<Response>;
    /** GET a path and parse JSON. */
    get<T = any>(path: string, init?: RequestInit): Promise<{
        status: number;
        headers: Headers;
        body: T;
    }>;
}
export interface StartTestAppOptions {
    /** The App definition, or the path of its module. */
    app: AppDefinition | string;
    /** A database from createTestDatabase(), or a bare connection string. */
    database?: TestDatabase | string;
    /** Extra env. The App gets only this env (plus DATABASE_URL, GLOW_RELEASE, and HEALTH_CACHE_MS=0 unless given), not the test runner's. */
    env?: Record<string, string>;
    /** Default `local`. */
    adapter?: string;
}
export declare function startTestApp(opts: StartTestAppOptions): Promise<TestApp>;
