import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
export const BUNDLE_DIR = ".glow-kit";
export const BUNDLE_FILE = "server.mjs";
export const RECORD_FILE = "server.json";
export const BUNDLE_RECORD_VERSION = 2;
const DEFAULT_ENTRIES = ["app.js", "app.mjs", "app.ts", "dist/app.js"];
export function readBundleRecord(cwd) {
    let text;
    try {
        text = readFileSync(path.join(cwd, BUNDLE_DIR, RECORD_FILE), "utf8");
    }
    catch {
        return null;
    }
    const record = JSON.parse(text);
    return record && record.v === BUNDLE_RECORD_VERSION ? record : null;
}
export function listTree(dir) {
    let entries;
    try {
        entries = readdirSync(dir, { recursive: true, withFileTypes: true });
    }
    catch (error) {
        const code = error.code;
        if (code === "ENOENT" || code === "ENOTDIR")
            return null;
        throw error;
    }
    return entries
        .filter((e) => e.isFile())
        .map((e) => path.relative(dir, path.join(e.parentPath, e.name)).split(path.sep).join("/"))
        .sort();
}
export function changedFolder(record, cwd) {
    for (const { dir, files } of record.scanned) {
        const now = listTree(path.join(cwd, dir));
        if (files === null && now === null)
            continue;
        if (files === null)
            return `${dir} was created`;
        if (now === null)
            return `${dir} was removed`;
        const added = now.filter((f) => !files.includes(f));
        const removed = files.filter((f) => !now.includes(f));
        if (added.length)
            return `${dir}/${added[0]} was added`;
        if (removed.length)
            return `${dir}/${removed[0]} was removed`;
    }
    return null;
}
export function staleInput(record, cwd) {
    for (const [rel, size, mtimeMs] of record.inputs) {
        try {
            const s = statSync(path.join(cwd, rel));
            const sameTime = s.mtimeMs === mtimeMs || s.mtimeMs === Math.floor(mtimeMs / 1000) * 1000;
            if (s.size !== size || !sameTime)
                return rel;
        }
        catch {
            return rel;
        }
    }
    return null;
}
export function pickBundle(appArg, env, cwd) {
    if ((env.GLOW_KIT_BUNDLE ?? "").trim().toLowerCase() === "off")
        return { use: false, reason: null };
    let record;
    try {
        record = readBundleRecord(cwd);
    }
    catch (error) {
        return { use: false, reason: `the bundle record is unreadable (${error.message})` };
    }
    if (!record)
        return { use: false, reason: null };
    const wanted = appArg
        ? path.resolve(cwd, appArg)
        : DEFAULT_ENTRIES.map((c) => path.resolve(cwd, c)).find((f) => {
            try {
                return statSync(f).isFile();
            }
            catch {
                return false;
            }
        });
    if (!wanted || wanted !== path.resolve(cwd, record.entry))
        return { use: false, reason: null };
    const stale = staleInput(record, cwd);
    if (stale)
        return { use: false, reason: `${stale} changed since \`glow-kit build\`` };
    const folder = changedFolder(record, cwd);
    if (folder)
        return { use: false, reason: `${folder} since \`glow-kit build\`` };
    const file = path.resolve(cwd, record.bundle);
    try {
        statSync(file);
    }
    catch {
        return { use: false, reason: `${record.bundle} is missing` };
    }
    return { use: true, file, record };
}
