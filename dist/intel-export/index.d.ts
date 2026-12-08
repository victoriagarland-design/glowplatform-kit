import type { KitApi, KitContext, KitModule } from "../app/types.js";
/** The env var holding the key Glow Intel sends. One per App (Glow Intel keeps one key per App). */
export declare const INTEL_KEY_ENV = "INTEL_API_KEY";
/**
 * The name the key had before glow-kit#295, read only when INTEL_API_KEY is unset or blank. `GLOW_` is the
 * Platform's prefix: an App's own secret may not use it (glow-platform#2001), so the Apps move to INTEL_API_KEY
 * and a later minor drops this fallback.
 */
export declare const INTEL_KEY_ENV_OLD = "GLOW_INTEL_API_KEY";
/** The configured key, trimmed, and the name it came from: INTEL_API_KEY when it is set, else the old name. */
export declare function intelKey(env: Record<string, string | undefined>): {
    key: string | undefined;
    name: string;
};
/** The header Glow Intel sends the key in. */
export declare const INTEL_KEY_HEADER = "x-glow-intel-key";
/** The path Glow Intel is configured with (`<APP>_INTEL_URL`). */
export declare const INTEL_EXPORT_PATH = "/intel-export";
/** Shops read per query, and what a batch's `featureUsage` callback receives at most. */
export declare const INTEL_PAGE_SIZE = 250;
/** Minimum configured secret length; short secrets leave the route disabled. */
export declare const INTEL_KEY_MIN_LENGTH = 32;
/** One Shop as Glow Intel parses it (intelglow src/lib/appKeys.ts IntelShopRecord) plus `installed`. */
export interface IntelShopRecord {
    myshopifyDomain: string;
    shopName: string | null;
    email: string | null;
    country: string | null;
    currency: string | null;
    shopifyPlanName: string | null;
    ianaTimezone: string | null;
    /** ISO 8601. */
    shopifyCreatedAt: string | null;
    /** ISO 8601. Null when the App has no such field on shopifyShop, or it is unset. */
    onboardingCompletedAt: string | null;
    /** Null when the App has no such field on shopifyShop. */
    marketingEmailOptIn: boolean | null;
    /** The App's own numbers for this Shop (from `featureUsage`); {} when it supplies none. */
    featureUsage: Record<string, unknown>;
    /** Whether the Shop reads as installed (fail closed: unreadable is false). Uninstalled Shops are still listed. */
    installed: boolean;
}
export interface IntelExportPayload {
    app: string;
    /** ISO 8601. */
    generatedAt: string;
    shops: IntelShopRecord[];
}
/** One Shop the Kit read, as `featureUsage` gets it. */
export interface IntelShop {
    /** The shopifyShop row id, as a string (the key `featureUsage` answers by). */
    id: string;
    myshopifyDomain: string;
    installed: boolean;
}
export interface IntelFeatureUsageContext {
    /** The Shops of this batch (at most INTEL_PAGE_SIZE), uninstalled ones included. */
    shops: readonly IntelShop[];
    /** The backend api (unscoped): count the App's own models for these Shops. */
    api: KitApi;
    /** The request's `?since=` if the caller sent one (Glow Intel does not today). */
    since: string | undefined;
    logger: KitContext["logger"];
}
export interface IntelExportOptions {
    /** Prepare once per authenticated request and return a batch callback. Mutually exclusive with featureUsage. */
    prepareFeatureUsage?: (ctx: Omit<IntelFeatureUsageContext, "shops">) => IntelExportOptions["featureUsage"] | Promise<IntelExportOptions["featureUsage"]>;
    /** The `app` the reply names (default: the App's id). */
    app?: string;
    /**
     * The App's feature-usage numbers, one call per batch of Shops: answer a Map
     * or an object from Shop id (`IntelShop.id`) to that Shop's numbers. A Shop
     * left out gets {}. Glow Intel stores each Shop's object as it is, so keep
     * the keys stable. A throw fails the export (500), never a partial reply.
     */
    featureUsage?: (ctx: IntelFeatureUsageContext) => Map<string, Record<string, unknown>> | Record<string, Record<string, unknown>> | Promise<Map<string, Record<string, unknown>> | Record<string, Record<string, unknown>>>;
}
export declare function validateIntelExport(options: IntelExportOptions): void;
/** Constant-time key check: both sides are hashed first, so the length of the key is not leaked either. */
export declare function intelKeyMatches(provided: unknown, expected: string): boolean;
export declare function intelExportModule(options: IntelExportOptions): KitModule;
