/** The shop's myshopify domain, normalised; null when it is not one. Accepts `https://x.myshopify.com[/admin]`. */
export declare function parseShop(input: unknown): string | null;
export declare function requireShop(input: unknown): string;
