import type { HostAdapter } from "../../host/types.js";
export { iamDatabaseConfig, MetadataTokenSource, metadataServiceAccountEmail, serverCaFromEnv } from "./database.js";
export { GcsFileStore, GcsError, GCS_RANGE_HEADER, contentDisposition } from "./file-store.js";
export { FileChecksumError, DEFAULT_UPLOAD_CHUNK_BYTES, UPLOAD_CHUNK_GRANULE } from "./file-store.js";
export type { GcsFileStoreOptions, AccessTokenSource } from "./file-store.js";
export { cloudLogger, traceBindings } from "./logging.js";
export { GoogleIdTokenVerifier, GOOGLE_CERTS_URL } from "./oidc.js";
export declare const gcpAdapter: HostAdapter;
