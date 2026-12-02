import type { Queryable } from "../db/database.js";
/** Cancels the Shop's jobs that have not started (created, or waiting to retry). Returns how many. */
export declare function cancelShopJobs(db: Pick<Queryable, "query">, shopId: string, schema?: string): Promise<number>;
/** Deletes every one of the Shop's jobs, with its params and output. Returns how many. */
export declare function deleteShopJobs(db: Pick<Queryable, "query">, shopId: string, schema?: string): Promise<number>;
