export declare const TOKEN_KEYS_ENV = "KIT_TOKEN_KEYS";
export interface Keyring {
    /** Key id that new ciphertexts are written with. */
    readonly activeKid: string;
    readonly kids: readonly string[];
    encrypt(plaintext: string, aad: string): string;
    decrypt(ciphertext: string, aad: string): string;
    /** The key id a ciphertext was written with. */
    kidOf(ciphertext: string): string;
}
/** Parse KIT_TOKEN_KEYS. Errors name the entry by position, never its value. */
export declare function parseKeyring(raw: string | undefined): Keyring;
/** A fresh KIT_TOKEN_KEYS entry: `<kid>:<base64 32 random bytes>`. */
export declare function generateKeyEntry(kid: string): string;
/** The AAD that binds a stored token to the app (client id), its Shop and its field. */
export declare function tokenAad(clientId: string, shop: string, field: "access_token" | "refresh_token" | "transit"): string;
