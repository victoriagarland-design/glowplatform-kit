/** `shopifyOrderLineItem` -> `shopify_order_line_item`; `shopifySID` -> `shopify_sid`. */
export declare function snake(name: string): string;
export declare function upperFirst(name: string): string;
export declare function lowerFirst(name: string): string;
/** A Postgres identifier is 63 bytes; longer names are cut and given a stable hash so they stay distinct. */
export declare function pgName(name: string): string;
export declare function isSafeKey(name: string): boolean;
