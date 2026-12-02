import { type BillingOptions } from "./plans.js";
/** The charge mutations checked against the declaration. */
export declare const CHARGE_MUTATIONS: readonly string[];
/** A mutation with a name like this is a billing write: refused unless checked (CHARGE_MUTATIONS) or allowed below. */
export declare const BILLING_MUTATION: RegExp;
/** Billing mutations let through without a declaration, and why. Each one can only end or lower a charge. */
export declare const ALLOWED_BILLING_MUTATIONS: Readonly<Record<string, string>>;
export declare class BillingRefusedError extends Error {
    readonly mutation: string;
    readonly reason: string;
    readonly code = "billing_refused";
    constructor(mutation: string, reason: string);
}
export interface GuardContext {
    billing: BillingOptions | undefined;
    /** GLOW_ENV is production. Everywhere else a charge must be sent with `test: true`. */
    production: boolean;
}
/** Throws BillingRefusedError when the request carries a billing write the App did not declare. */
export declare function checkAdminRequest(query: unknown, variables: unknown, ctx: GuardContext): void;
/** A JSON object as JSON.parse makes it: no array, no class instance. */
export declare function isPlainObject(v: unknown): v is Record<string, unknown>;
export declare function checkCharge(mutation: string, args: Record<string, unknown>, ctx: GuardContext): void;
