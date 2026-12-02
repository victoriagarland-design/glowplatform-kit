import type { Schema } from "../compat/schema.js";
import { type AdmitFn } from "../webhooks/types.js";
import type { Queryable } from "../db/database.js";
import { type InstallState } from "./state.js";
/**
 * The admit gate for an App whose compat manifest has a shopifyShop model
 * with myshopifyDomain and state (undefined otherwise: everything is admitted).
 *
 * The compliance topics and app/uninstalled are always admitted. Any other
 * topic is dropped when the Shop's row reads uninstalled (either RecordState
 * form), or when the Shop has no row and a shop/redact for its domain is done:
 * the merchant took the App out, and a handler run then would write App rows
 * back, after #15's purge or under it. A Shop with no row and no done purge is
 * admitted (its install may still be recording it; an upsert retries), and a
 * reinstalled Shop (row back to installed) is admitted whatever its past.
 */
export declare function installStateAdmit(schema: Schema): AdmitFn | undefined;
/**
 * The run gate for a Shop's background job (kit#66): the Shop's install state
 * by its id, read as the job starts. A job runs only for a Shop whose row reads
 * exactly installed; uninstalled, unknown, or no row at all refuses it (fail
 * closed), as no session could make the call then either. Undefined when the
 * App's manifest has no shopifyShop with a state (nothing to read: no gate).
 */
export declare function shopJobGate(schema: Schema): ((db: Pick<Queryable, "query">, shopId: string) => Promise<InstallState | "none">) | undefined;
