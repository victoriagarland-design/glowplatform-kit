import type { Database } from "../db/database.js";
export declare const JOBS_SCHEMA = "pgboss";
/** The Kit's own tables in the jobs schema. Idempotent. */
export declare function kitTablesSql(schema?: string): string;
export interface MigrateJobsResult {
    schema: string;
    role: string;
    createdSchema: boolean;
    /** pg-boss's schema version after migrating. */
    version: number | null;
}
export declare class MigrateJobsRoleError extends Error {
}
export declare function migrateJobs(db: Database, opts?: {
    schema?: string;
}): Promise<MigrateJobsResult>;
