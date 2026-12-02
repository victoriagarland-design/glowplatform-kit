import { isAppDefinition } from "../app/define.js";
import { serve } from "./serve.js";
export { serve } from "./serve.js";
export function bundledApp(app, modules) {
    if (!isAppDefinition(app))
        throw new Error("glow-kit bundle: the App module's default export is not from defineApp");
    const routes = { ...modules.routes };
    for (const [rel, mod] of Object.entries(app.routes ?? {})) {
        const key = rel.replace(/^\.?\//, "");
        if (key in routes)
            throw new Error(`route ${key} is defined in both routesDir and routes`);
        routes[key] = mod;
    }
    const out = { ...app, routes };
    delete out.routesDir;
    if (app.compat)
        out.compat = { ...app.compat, actionsDir: null, actions: { ...modules.actions, ...(app.compat.actions ?? {}) } };
    return Object.freeze(out);
}
export async function runBundle(app, argv) {
    const command = (argv[0] ?? "start");
    if (command !== "start" && command !== "worker") {
        process.stderr.write(`glow-kit bundle: runs "start" or "worker" only (got ${JSON.stringify(argv[0])}); run other commands with glow-kit from source\n`);
        return 2;
    }
    await serve(command, app);
    return -1;
}
