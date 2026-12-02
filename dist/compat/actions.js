import { readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { MAX_HANDLER_TIMEOUT_MS } from "../jobs/enqueue.js";
const SOURCE = /^(?!.*\.(test|spec|d)\.[cm]?[jt]sx?$)(.+)\.[cm]?[jt]sx?$/;
export function actionSet(entries) {
    const models = new Map();
    const globals = new Map();
    for (const [rel, mod] of entries) {
        const parts = rel.split(/[\\/]/);
        const file = parts.at(-1) ?? "";
        const name = SOURCE.exec(file)?.[2];
        if (!name)
            continue;
        if (mod.options?.timeoutMS !== undefined && mod.options.timeoutMS > MAX_HANDLER_TIMEOUT_MS) {
            throw new RangeError(`glow-kit compat: action ${rel} has timeoutMS ${mod.options.timeoutMS}, above the maximum of ${MAX_HANDLER_TIMEOUT_MS} ms`);
        }
        if (parts.length === 4 && parts[0] === "models" && parts[2] === "actions") {
            const m = models.get(parts[1]) ?? new Map();
            m.set(name, mod);
            models.set(parts[1], m);
        }
        else if (parts.length === 2 && parts[0] === "actions") {
            globals.set(name, mod);
        }
        else {
            throw new Error(`glow-kit compat: ${rel} is not models/<model>/actions/<action> or actions/<action> (namespaced global actions are not supported yet)`);
        }
    }
    return {
        model: (model, action) => models.get(model)?.get(action),
        global: (action) => globals.get(action),
        list: () => [
            ...[...models].flatMap(([model, m]) => [...m.keys()].map((action) => ({ model, action }))),
            ...[...globals.keys()].map((action) => ({ model: null, action })),
        ],
    };
}
function normalise(mod) {
    const m = (mod ?? {});
    const pick = (k) => (m[k] ?? m.default?.[k]);
    return { run: pick("run"), onSuccess: pick("onSuccess"), options: pick("options"), params: pick("params") };
}
export async function actionFiles(base) {
    const files = [];
    for (const sub of ["actions", "models"]) {
        try {
            for (const entry of await readdir(path.join(base, sub), { recursive: true, withFileTypes: true })) {
                if (entry.isFile())
                    files.push(path.relative(base, path.join(entry.parentPath, entry.name)));
            }
        }
        catch (error) {
            if (error.code !== "ENOENT")
                throw error;
        }
    }
    const out = [];
    for (const rel of files.sort()) {
        const parts = rel.split(path.sep);
        const isAction = (parts[0] === "actions" && parts.length === 2) || (parts[0] === "models" && parts[2] === "actions" && parts.length === 4);
        if (!isAction || !SOURCE.test(parts.at(-1)))
            continue;
        out.push({ rel: parts.join("/"), file: path.join(base, rel) });
    }
    return out;
}
export async function loadActions(root, dir, map) {
    const entries = new Map();
    if (dir) {
        for (const { rel, file } of await actionFiles(path.resolve(root, dir)))
            entries.set(rel, normalise(await import(pathToFileURL(file).href)));
    }
    for (const [rel, mod] of Object.entries(map ?? {}))
        entries.set(rel, normalise(mod));
    return actionSet(entries);
}
