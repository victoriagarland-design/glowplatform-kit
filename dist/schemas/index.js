import { AUTH_SCHEMA_SQL } from "../auth/store.js";
import { EXPORT_SCHEMA_SQL } from "../export/schema.js";
import { FILES_SCHEMA_SQL } from "../files/pending-deletes.js";
import { GDPR_SCHEMA_SQL } from "../gdpr/schema.js";
import { HANDOVER_SCHEMA_SQL } from "../handover/schema.js";
import { SYNC_SCHEMA_SQL } from "../sync/schema.js";
import { WEBHOOKS_SCHEMA_SQL } from "../webhooks/schema.js";
export { KIT_SCHEMA_LOCK } from "../db/kit-schema.js";
export const KIT_SCHEMAS = Object.freeze([
    Object.freeze({ name: "AUTH_SCHEMA_SQL", sql: AUTH_SCHEMA_SQL }),
    Object.freeze({ name: "WEBHOOKS_SCHEMA_SQL", sql: WEBHOOKS_SCHEMA_SQL }),
    Object.freeze({ name: "GDPR_SCHEMA_SQL", sql: GDPR_SCHEMA_SQL }),
    Object.freeze({ name: "SYNC_SCHEMA_SQL", sql: SYNC_SCHEMA_SQL }),
    Object.freeze({ name: "EXPORT_SCHEMA_SQL", sql: EXPORT_SCHEMA_SQL }),
    Object.freeze({ name: "HANDOVER_SCHEMA_SQL", sql: HANDOVER_SCHEMA_SQL }),
    Object.freeze({ name: "FILES_SCHEMA_SQL", sql: FILES_SCHEMA_SQL }),
]);
