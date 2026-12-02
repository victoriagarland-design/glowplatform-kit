import { type Boundary } from "../handover/index.js";
import type { Env } from "../host/types.js";
/** What a test may inject. The command never reads any of it from the environment. */
export interface HandoverCommandDeps {
    env?: Env;
    /** fetch for Gadget (tests point it at a fake). */
    fetch?: typeof fetch;
    /** Where Shopify's endpoints are (tests point it at a fake). Production never sets it. */
    shopifyOrigin?: (shop: string) => string;
    /** Called at each step boundary: a test SIGKILLs the process here. */
    onBoundary?: (boundary: Boundary, shop: string) => void | Promise<void>;
    stdout?: (s: string) => void;
    stderr?: (s: string) => void;
    /** Where the pino log lines go (default: fd 2). */
    log?: {
        write(line: string): void;
    };
    /** Base backoff between retries of a failing Gadget request, ms (default 500). */
    gadgetBackoffMs?: number;
}
/**
 * The secrets the CLI holds, scrubbed from everything it prints: the Gadget key, the client secret, and the
 * keyring whole and by its parts (each entry, and each entry's base64 key after the `kid:`; glow-platform#168,
 * item 9), so a message that quotes one key of it is caught too.
 */
export declare function cliSecrets(key: string, env: Record<string, string | undefined>): string[];
/**
 * Write the report readable by its owner only, whether or not the file was there before: `writeFileSync`'s
 * `mode` applies only to a file it creates, so a pre-existing 0644 file kept its mode (glow-platform#168, item 7).
 */
export declare function writeReport(file: string, text: string): void;
export declare function handoverCommand(args: string[], deps?: HandoverCommandDeps): Promise<number>;
