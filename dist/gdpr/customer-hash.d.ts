export interface CustomerHashKey {
    /** Names the secret the key came from (not the secret): 16 hex characters. */
    kid: string;
    key: Buffer;
}
/** What a customers/redact request keeps instead of the email and phone. */
export interface CustomerHashes {
    v: 1;
    kid: string;
    /** null when the delivery had no email (or no phone). */
    email: string | null;
    phone: string | null;
}
/** The hash keys for these secrets, the current one first (webhookSecrets' order). */
export declare function customerHashKeys(secrets: readonly string[]): CustomerHashKey[];
export declare function hashCustomerValue(key: Buffer, kind: "email" | "phone", value: string): string;
/** The request's hashes under the current key; null when the App has no secret. */
export declare function customerHashes(keys: readonly CustomerHashKey[], who: {
    email: string | null;
    phone: string | null;
}): CustomerHashes | null;
/** A stored request's hashes, if it has well-formed ones. */
export declare function storedCustomerHashes(customer: unknown): CustomerHashes | null;
