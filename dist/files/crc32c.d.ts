/** Extend a running CRC32C (start from 0) with more bytes. */
export declare function crc32c(bytes: Uint8Array, previous?: number): number;
/** Cloud Storage's form: base64 of the big-endian 4 bytes. */
export declare function crc32cBase64(value: number): string;
