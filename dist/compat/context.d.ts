import { AsyncLocalStorage } from "node:async_hooks";
import type { Principal } from "../tenancy/index.js";
import type { GadgetRecord } from "./client/records.js";
import type { ModelMeta } from "./schema.js";
export interface ShimHost {
    save(record: GadgetRecord, principal: Principal): Promise<void>;
    deleteRecord(record: GadgetRecord, principal: Principal): Promise<void>;
    model(name: string): ModelMeta | undefined;
    /** The sync seam (#13); `principal` is the caller's, so a Shop's session can only sync its own Shop. */
    sync(kind: "run" | "abort" | "global", params: Record<string, unknown>, record?: GadgetRecord, principal?: Principal): Promise<unknown>;
    /** The bytes of a file param (`readUploadedFile`). */
    readFile(file: unknown, principal: Principal): Promise<Buffer>;
    /** The backend `api` (for `import { api } from "gadget-server"`). */
    api(): Record<string, any>;
    logger(): unknown;
}
export interface ActionFrame {
    host: ShimHost;
    principal: Principal;
    model: ModelMeta | null;
    actionType: string;
}
export declare const actionFrames: AsyncLocalStorage<ActionFrame>;
export declare function setDefaultHost(host: ShimHost | undefined): void;
export declare function currentHost(): ShimHost;
