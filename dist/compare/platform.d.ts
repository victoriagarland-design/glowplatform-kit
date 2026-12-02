import { spawn as nodeSpawn } from "node:child_process";
import type { Manifest } from "../codegen/types.js";
import type { RpcRequest } from "../compat/client/wire.js";
import { type Compat } from "../compat/index.js";
import type { GadgetPermissions } from "../compat/permissions.js";
import { type Database } from "../db/database.js";
import type { HostAdapter } from "../host/types.js";
import { type Principal } from "../tenancy/index.js";
import type { ReadCall } from "./cases.js";
/** compare must stop (exit 3): the login is not read-only, or is read-write by its own account. */
export declare class LoginRefused extends Error {
    name: string;
}
export interface PlatformLogin {
    url: string;
    /** When the login stops working (epoch ms), when known. */
    expiresAt?: number;
    /** The glow child's pid, when there is one. */
    pid?: number;
    /** How it was obtained, for the report. */
    source: string;
    /** Drop the login (stop the glow child); a no-op for COMPARE_DATABASE_URL. */
    close(): Promise<void>;
}
/** What `glow db shell --print --json` prints, held to its shape. */
export interface ShellAnswer {
    host: string;
    port: number;
    database: string;
    user: string;
    password: string;
    sslmode?: string;
    group?: string;
    expiresAt?: string;
}
/**
 * The connection URL for a shell answer. glow says `sslmode: "require"`: libpq's
 * meaning (encrypt, do not verify the certificate, which names the database
 * server and not the 127.0.0.1 tunnel), which node-postgres spells `no-verify`
 * (its own `require` verifies the host name and would refuse the tunnel).
 */
export declare function urlOfShellAnswer(a: ShellAnswer): string;
export interface GlowLoginOptions {
    /** glow's CLI: a .js/.mjs file (run with this node) or an executable. */
    glow: string;
    /** The Platform App id (`ka7qqoz2`). */
    app: string;
    env?: NodeJS.ProcessEnv;
    spawn?: typeof nodeSpawn;
    /** How long to wait for glow's answer. Default 90 s. */
    timeoutMs?: number;
    /** How long close() waits after SIGTERM before SIGKILL. Default 20 s. */
    killAfterMs?: number;
}
/** compare's own environment for glow, without anything that carries a Gadget key, the Shopify App's credentials (--timing mints with them) or a database login. */
export declare function glowEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv;
/** Run `glow db shell <app> --print --json` and hold it open; close() stops it, which drops the login. */
export declare function loginFromGlow(opts: GlowLoginOptions): Promise<PlatformLogin>;
/** A line of glow's stderr, with any password (a URL's, or after "password") taken out. */
export declare function scrubLine(s: string): string;
/** COMPARE_DATABASE_URL as a login: any startup `options` in it are dropped, so the login is checked as it was issued. */
export declare function loginFromUrl(url: string): PlatformLogin;
/** The URL without `options` (startup parameters a URL could use to make a login look read-only). */
export declare function withoutOptions(url: string): string;
/** The URL with `-c default_transaction_read_only=on` added to its startup options. */
export declare function withReadOnlyOption(url: string): string;
/**
 * Refuse a login that is not read-only by itself: a plain connection, nothing
 * set, must read transaction_read_only = on. Throws LoginRefused (exit 3).
 */
export declare function assertReadOnlyLogin(url: string): Promise<void>;
export interface Platform {
    db: Database;
    compat: Compat;
    manifest: Manifest;
    /** Grants a Shop's session has (the App's permissions), or null when none were given. */
    permissions: GadgetPermissions | null;
    close(): Promise<void>;
}
/** createDatabase + createCompat over the read-only login, with no actions, connections, files, jobs or server. */
/**
 * `host` is the adapter whose pool login the database takes: the CLI passes
 * the local adapter (the URL carries the whole login), as a composition root
 * may; core modules load no adapter themselves.
 */
export declare function openPlatform(opts: {
    url: string;
    manifest: Manifest;
    permissions?: GadgetPermissions | null;
    appId: string;
    host: HostAdapter;
}): Promise<Platform>;
export type PlatformAnswer = {
    ok: true;
    data: unknown;
} | {
    ok: false;
    code: string;
    status: number;
};
/**
 * One read as `principal`, through the Kit's own client over the in-process
 * transport (what the browser's hook runs through /_kit/rpc): the answer is
 * the wire's `data`, before the client wraps it in records.
 */
export declare function platformRead(platform: Platform, call: ReadCall, principal?: Principal): Promise<PlatformAnswer>;
/**
 * The `/_kit/rpc` request the browser's client sends for one read (compare
 * --timing sends it over HTTP): built by the Kit's own client, so the body is
 * exactly the hook's.
 */
export declare function rpcRequestOf(call: ReadCall): Promise<RpcRequest>;
