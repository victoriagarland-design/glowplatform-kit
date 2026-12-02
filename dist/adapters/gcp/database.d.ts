import type { PoolConfig } from "pg";
import type { Env, HostContext } from "../../host/types.js";
export declare const METADATA_HOST = "metadata.google.internal";
/** A cached token is replaced this long before it expires. */
export declare const TOKEN_REFRESH_MARGIN_MS: number;
export declare const METADATA_TIMEOUT_MS = 3000;
export interface MetadataDeps {
    fetch?: typeof fetch;
    now?: () => number;
}
/** The email of the instance's service account (the runtime account), from the metadata server. */
export declare function metadataServiceAccountEmail(env: Env, deps?: MetadataDeps): Promise<string>;
/** Access tokens for the instance's service account, cached and shared by every connection. */
export declare class MetadataTokenSource {
    #private;
    constructor(env: Env, deps?: MetadataDeps);
    token(): Promise<string>;
}
/** DB_SERVER_CA as PEM: the PEM itself, or the PEM base64-encoded (one line, easier in env files). */
export declare function serverCaFromEnv(env: Env): string;
/** The pool options the gcp adapter adds: the IAM token as the password, verify-ca TLS, and the user if the URL has none. */
export declare function iamDatabaseConfig(ctx: HostContext, deps?: MetadataDeps, tokens?: MetadataTokenSource): Promise<Partial<PoolConfig>>;
