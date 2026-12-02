export type BillingInterval = "EVERY_30_DAYS" | "ANNUAL";
export declare const BILLING_INTERVALS: readonly BillingInterval[];
export interface Money {
    /** A decimal amount, as a number or a string ("6.97"). */
    amount: number | string;
    /** ISO 4217 code, as Shopify takes it ("USD", "CAD"). */
    currencyCode: string;
}
export interface BillingPlan {
    /** The subscription's `name`: exactly what appSubscriptionCreate sends. */
    name: string;
    /** The recurring price. Omit for a usage-only plan. */
    price?: Money;
    /** The recurring interval (default EVERY_30_DAYS, Shopify's default too). */
    interval?: BillingInterval;
    /** Free trial days (default 0: a mutation must then send no trialDays, or 0). */
    trialDays?: number;
    /** A usage line item: its capped amount and terms, and optionally the largest single usage record. */
    usage?: {
        cappedAmount: Money;
        terms: string;
        maxRecordAmount?: number | string;
    };
}
export interface OneTimeCharge {
    /** appPurchaseOneTimeCreate's `name`. */
    name: string;
    price: Money;
}
export interface BillingOptions {
    plans?: readonly BillingPlan[];
    oneTime?: readonly OneTimeCharge[];
}
/** A decimal amount as a number, or NaN when it is not one. */
export declare function amountOf(v: unknown): number;
/** Throws on a malformed declaration (defineApp calls it). */
export declare function validateBilling(billing: BillingOptions): void;
