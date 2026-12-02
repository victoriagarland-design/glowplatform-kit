import type { ExportDatabase } from "./types.js";
export declare const FILE_STATUSES: readonly ["pending", "done", "crc_mismatch", "conflict", "failed", "redacted", "row_gone", "unscoped"];
/** Statuses a file stays in: never swept, never copied again (a re-plan of a changed source starts it over). */
export declare const FILE_FINAL: readonly ["done", "redacted", "row_gone", "unscoped"];
export type FileStatus = (typeof FILE_STATUSES)[number];
export declare const CONFLICT_REASONS: readonly ["kit_changed", "kit_deleted", "id_collision", "other_shop"];
export type ConflictReason = (typeof CONFLICT_REASONS)[number];
export declare const EXPORT_SCHEMA_SQL: string;
export declare function ensureExportSchema(db: ExportDatabase): Promise<void>;
