import type { Queryable } from "../db/database.js";
import type { HealthCheck } from "../health/registry.js";
import type { Schema } from "./schema.js";
/** The check, or undefined when the manifest has no shopifyShop with a myshopifyDomain (nothing to protect). */
export declare function shopDomainIndexCheck(schema: Schema, pool: Queryable): HealthCheck | undefined;
