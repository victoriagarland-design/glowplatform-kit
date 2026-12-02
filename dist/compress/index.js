import { readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
const brotli = promisify(zlib.brotliCompress);
const gzip = promisify(zlib.gzip);
export const COMPRESSIBLE_EXTENSIONS = [
    ".js", ".mjs", ".cjs", ".css", ".html", ".htm", ".svg", ".json", ".map", ".txt", ".xml",
    ".webmanifest", ".wasm", ".ttf", ".otf", ".eot", ".ico",
];
export const DEFAULT_THRESHOLD_BYTES = 1024;
const FONT_EXTENSIONS = new Set([".ttf", ".otf", ".eot", ".woff"]);
const TEXT_EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".css", ".html", ".htm", ".svg", ".json", ".map", ".txt", ".xml", ".webmanifest"]);
async function walk(dir, rel = "") {
    const out = [];
    for (const entry of await readdir(path.join(dir, rel), { withFileTypes: true })) {
        const child = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
            if (entry.name === ".vite")
                continue;
            out.push(...(await walk(dir, child)));
        }
        else if (entry.isFile()) {
            out.push(child);
        }
    }
    return out;
}
export function brotliBuffer(data, ext) {
    const mode = TEXT_EXTENSIONS.has(ext)
        ? zlib.constants.BROTLI_MODE_TEXT
        : FONT_EXTENSIONS.has(ext)
            ? zlib.constants.BROTLI_MODE_FONT
            : zlib.constants.BROTLI_MODE_GENERIC;
    return brotli(data, {
        params: {
            [zlib.constants.BROTLI_PARAM_QUALITY]: zlib.constants.BROTLI_MAX_QUALITY,
            [zlib.constants.BROTLI_PARAM_MODE]: mode,
            [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length,
        },
    });
}
export async function compressDir(dir, opts = {}) {
    const threshold = opts.thresholdBytes ?? DEFAULT_THRESHOLD_BYTES;
    const exts = new Set((opts.extensions ?? COMPRESSIBLE_EXTENSIONS).map((e) => e.toLowerCase()));
    const wantBr = opts.brotli !== false;
    const wantGz = opts.gzip !== false;
    const root = path.resolve(dir);
    const candidates = (await walk(root)).filter((f) => f !== "index.html" && exts.has(path.extname(f).toLowerCase()));
    const files = [];
    const work = async (file) => {
        const abs = path.join(root, file);
        const info = await stat(abs);
        if (info.size < threshold)
            return;
        const data = await readFile(abs);
        const ext = path.extname(file).toLowerCase();
        const result = { file, bytes: data.length };
        const emit = async (suffix, make) => {
            const out = await make();
            if (out.length < data.length) {
                await writeFile(abs + suffix, out);
                return out.length;
            }
            await rm(abs + suffix, { force: true });
            return undefined;
        };
        if (wantBr) {
            const n = await emit(".br", () => brotliBuffer(data, ext));
            if (n !== undefined)
                result.br = n;
        }
        if (wantGz) {
            const n = await emit(".gz", () => gzip(data, { level: zlib.constants.Z_BEST_COMPRESSION }));
            if (n !== undefined)
                result.gz = n;
        }
        files.push(result);
    };
    const width = Math.max(1, Math.min(4, os.availableParallelism()));
    for (let i = 0; i < candidates.length; i += width)
        await Promise.all(candidates.slice(i, i + width).map(work));
    files.sort((a, b) => a.file.localeCompare(b.file));
    return {
        files,
        bytes: files.reduce((n, f) => n + f.bytes, 0),
        brBytes: files.reduce((n, f) => n + (f.br ?? f.bytes), 0),
        gzBytes: files.reduce((n, f) => n + (f.gz ?? f.bytes), 0),
    };
}
function isServerBuild(ctx) {
    const env = ctx?.environment;
    return env?.config?.consumer === "server" || Boolean(env?.config?.build?.ssr);
}
export function compressAssets(opts = {}) {
    const log = opts.log ?? ((line) => console.log(line));
    return {
        name: "glow-kit:compress",
        apply: "build",
        enforce: "post",
        async writeBundle(output) {
            if (isServerBuild(this))
                return;
            const dir = output.dir ?? (output.file ? path.dirname(output.file) : undefined);
            if (!dir)
                return;
            const r = await compressDir(dir, opts);
            const kb = (n) => `${(n / 1024).toFixed(1)} kB`;
            log(`glow-kit:compress ${r.files.length} files, ${kb(r.bytes)} -> br ${kb(r.brBytes)}, gzip ${kb(r.gzBytes)} (${path.relative(process.cwd(), dir) || "."})`);
        },
    };
}
