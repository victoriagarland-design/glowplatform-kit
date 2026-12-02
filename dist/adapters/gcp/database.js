export const METADATA_HOST = "metadata.google.internal";
export const TOKEN_REFRESH_MARGIN_MS = 5 * 60_000;
export const METADATA_TIMEOUT_MS = 3_000;
const URL_PARAMS_REFUSED = ["sslmode", "ssl", "sslcert", "sslkey", "sslrootcert", "sslcompat", "sslnegotiation", "password"];
function metadataBase(env) {
    return `http://${env.GCE_METADATA_HOST?.trim() || METADATA_HOST}/computeMetadata/v1/instance/service-accounts/default`;
}
async function metadataGet(env, path, fetchFn) {
    let res;
    try {
        res = await fetchFn(`${metadataBase(env)}/${path}`, {
            headers: { "Metadata-Flavor": "Google" },
            signal: AbortSignal.timeout(METADATA_TIMEOUT_MS),
        });
    }
    catch (error) {
        throw new Error(`gcp adapter: metadata server unreachable (${error.message})`, { cause: error });
    }
    if (!res.ok)
        throw new Error(`gcp adapter: metadata server answered ${res.status} for ${path}`);
    return res;
}
export async function metadataServiceAccountEmail(env, deps = {}) {
    const res = await metadataGet(env, "email", deps.fetch ?? fetch);
    const email = (await res.text()).trim();
    if (!email.includes("@"))
        throw new Error("gcp adapter: metadata server returned no service account email");
    return email;
}
export class MetadataTokenSource {
    #cached;
    #inFlight;
    #env;
    #fetch;
    #now;
    constructor(env, deps = {}) {
        this.#env = env;
        this.#fetch = deps.fetch ?? fetch;
        this.#now = deps.now ?? Date.now;
    }
    token() {
        const cached = this.#cached;
        if (cached && cached.expiresAt - TOKEN_REFRESH_MARGIN_MS > this.#now())
            return Promise.resolve(cached.token);
        return (this.#inFlight ??= this.#fetchToken().finally(() => (this.#inFlight = undefined)));
    }
    async #fetchToken() {
        const res = await metadataGet(this.#env, "token", this.#fetch);
        const body = (await res.json());
        if (!body.access_token || typeof body.expires_in !== "number") {
            throw new Error("gcp adapter: metadata server returned no access token");
        }
        this.#cached = { token: body.access_token, expiresAt: this.#now() + body.expires_in * 1000 };
        return body.access_token;
    }
}
export function serverCaFromEnv(env) {
    const raw = env.DB_SERVER_CA?.trim();
    if (!raw)
        throw new Error("DB_SERVER_CA is not set (the Cloud SQL instance's server CA, PEM or base64 PEM)");
    const pem = raw.startsWith("-----BEGIN") ? raw : Buffer.from(raw, "base64").toString("utf8").trim();
    if (!/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----$/.test(pem)) {
        throw new Error("DB_SERVER_CA is not a PEM certificate (or base64 of one)");
    }
    return pem;
}
function checkUrl(env) {
    const raw = env.DATABASE_URL?.trim();
    if (!raw)
        throw new Error("DATABASE_URL is not set");
    let url;
    try {
        url = new URL(raw);
    }
    catch {
        throw new Error("gcp adapter: DATABASE_URL must be a postgres:// URL");
    }
    if (url.password)
        throw new Error("gcp adapter: DATABASE_URL must not contain a password (the login is an IAM token)");
    const refused = URL_PARAMS_REFUSED.filter((p) => url.searchParams.has(p));
    if (refused.length) {
        throw new Error(`gcp adapter: DATABASE_URL must not set ${refused.join(", ")}: the adapter owns TLS (verify-ca against DB_SERVER_CA) and the password`);
    }
    return url.username ? decodeURIComponent(url.username) : null;
}
export async function iamDatabaseConfig(ctx, deps = {}, tokens = new MetadataTokenSource(ctx.env, deps)) {
    const urlUser = checkUrl(ctx.env);
    const ca = serverCaFromEnv(ctx.env);
    let user;
    if (!urlUser) {
        const email = (await (await metadataGet(ctx.env, "email", deps.fetch ?? fetch)).text()).trim();
        user = email.replace(/\.gserviceaccount\.com$/, "");
    }
    return {
        ...(user ? { user } : {}),
        password: () => tokens.token(),
        ssl: { ca, rejectUnauthorized: true, checkServerIdentity: () => undefined },
    };
}
