import type { Logger } from "pino";
import type { AppDefinition } from "../app/types.js";
import type { Database } from "../db/database.js";
import type { Env } from "../host/types.js";
export type SeedOutcome = {
    seed: "ran";
    devEnvironment: string;
} | {
    seed: "none";
};
/** The process is not a Dev Environment, or says it is in a way the Kit refuses. */
export declare class SeedRefusedError extends Error {
    readonly name = "SeedRefusedError";
}
/**
 * The Dev Environment `glow-kit seed` may write to, or a SeedRefusedError.
 * Asked before the database is opened, so a refused run never connects.
 */
export declare function seedTarget(env: Env): string;
/** Run the App's seed hook in one transaction. `devEnvironment` comes from seedTarget. */
export declare function runSeed(opts: {
    app: AppDefinition;
    db: Pick<Database, "transaction">;
    logger: Logger;
    devEnvironment: string;
}): Promise<SeedOutcome>;
