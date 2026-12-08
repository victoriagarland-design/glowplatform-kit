import { devEnvironmentOf } from "../config/env.js";
export class SeedRefusedError extends Error {
    name = "SeedRefusedError";
}
export function seedTarget(env) {
    let id;
    try {
        id = devEnvironmentOf(env);
    }
    catch (error) {
        throw new SeedRefusedError(error.message, { cause: error });
    }
    if (!id) {
        throw new SeedRefusedError("seed runs only in a Dev Environment (GLOW_DEV_ENVIRONMENT is not set): it writes sample data, so it never runs against production, the Dev App or a preview");
    }
    return id;
}
export async function runSeed(opts) {
    const { app, db, logger, devEnvironment } = opts;
    const hook = app.seed;
    if (!hook)
        return { seed: "none" };
    await db.transaction(async (tx) => {
        await hook({ db: tx, logger, devEnvironment });
    });
    return { seed: "ran", devEnvironment };
}
