import { iamDatabaseConfig, MetadataTokenSource, metadataServiceAccountEmail } from "./database.js";
import { GcsFileStore } from "./file-store.js";
import { cloudLogger, traceBindings } from "./logging.js";
import { GoogleIdTokenVerifier } from "./oidc.js";
export { iamDatabaseConfig, MetadataTokenSource, metadataServiceAccountEmail, serverCaFromEnv } from "./database.js";
export { GcsFileStore, GcsError, GCS_RANGE_HEADER, contentDisposition } from "./file-store.js";
export { FileChecksumError, DEFAULT_UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_GRANULE } from "./file-store.js";
export { cloudLogger, traceBindings } from "./logging.js";
export { GoogleIdTokenVerifier, GOOGLE_CERTS_URL } from "./oidc.js";
const oidc = new GoogleIdTokenVerifier();
const SERVICE_ENV = {
    tick: ["KIT_TICK_AUDIENCE", "KIT_TICK_SERVICE_ACCOUNT"],
    push: ["KIT_PUSH_AUDIENCE", "KIT_PUSH_SERVICE_ACCOUNT"],
};
export const gcpAdapter = {
    name: "gcp",
    requiredEnv: ["GLOW_RELEASE", "GOOGLE_CLOUD_PROJECT", "DB_SERVER_CA"],
    createLogger: (ctx) => cloudLogger(ctx),
    requestLogBindings: (headers, { env }) => traceBindings(headers, env.GOOGLE_CLOUD_PROJECT),
    databaseConfig: (ctx) => iamDatabaseConfig(ctx),
    serviceEnv: (caller) => SERVICE_ENV[caller] ?? [],
    async verifyServiceRequest(caller, headers, { env }) {
        const names = SERVICE_ENV[caller];
        if (!names)
            return { ok: false, reason: `gcp adapter: unknown internal caller ${JSON.stringify(caller)}` };
        const [audienceName, emailName] = names;
        const audience = env[audienceName]?.trim();
        const email = env[emailName]?.trim();
        if (!audience || !email)
            return { ok: false, reason: `${audienceName} and ${emailName} must be set to accept the ${caller === "tick" ? "tick" : "Pub/Sub push"}` };
        const authz = headers.authorization;
        const m = /^Bearer\s+(\S+)$/i.exec(typeof authz === "string" ? authz : "");
        if (!m)
            return { ok: false, reason: "missing bearer token" };
        const result = await oidc.verify(m[1], { audience, email });
        if (result.ok)
            return { ok: true, principal: `google:${result.email}` };
        return result.unavailable ? { ok: false, reason: result.reason, unavailable: true } : { ok: false, reason: result.reason };
    },
    createFileStore({ env }) {
        const signer = env.KIT_FILES_SIGNER?.trim();
        return new GcsFileStore({
            bucket: env.KIT_FILES_BUCKET ?? "",
            tokens: new MetadataTokenSource(env),
            signer: signer || (() => metadataServiceAccountEmail(env)),
            baseUrl: env.GLOW_APP_URL,
        });
    },
};
