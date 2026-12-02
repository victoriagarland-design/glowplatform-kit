import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx)$/;
const SKIP_DIRS = new Set(["node_modules", "dist", "build", ".git", ".gadget", "coverage", ".claude", ".next", ".turbo"]);
export const FORBIDDEN_IMPORTS = [
    { rule: "cloud-sql-library", test: /cloud-?sql/i, why: "Cloud SQL libraries belong to the Host adapter; App code uses DATABASE_URL", dependency: true },
    { rule: "secret-manager-library", test: /secrets?-?manager/i, why: "secrets arrive as env vars; App code never calls Secret Manager", dependency: true },
    {
        rule: "google-cloud-library",
        test: /^(?:@google-cloud\/|(?:google-auth-library|gcp-metadata|googleapis)(?:\/|$))/,
        why: "Google Cloud clients belong to the Host adapter; App code uses the Kit's files, queue and auth APIs",
        dependency: true,
    },
    { rule: "kit-adapter-import", test: /glow-kit\/(?:.*\/)?adapters(?:\/|$)/, why: "only `glow-kit start` loads a Host adapter", dependency: false },
    { rule: "kit-testing-import", test: /glow-kit\/testing(?:\/|$)/, why: "the Seam A harness is for tests only (test/, *.test.*, *.spec.*)", dependency: false },
];
export function isTestFile(file) {
    return /(?:^|[\\/])(?:test|tests|__tests__)[\\/]/.test(file) || /\.(?:test|spec)\.[^/\\]+$/.test(file);
}
export const DB_CONFIG_ENV = /^(?:PG[A-Z0-9_]+|POSTGRES(?:QL)?_[A-Z0-9_]+|(?:DB|DATABASE)_[A-Z0-9_]+|CLOUD_?SQL_[A-Z0-9_]+|INSTANCE_CONNECTION_NAME)$/;
export const ALLOWED_DB_ENV = new Set(["DATABASE_URL"]);
export function isForbiddenDbEnv(name) {
    return DB_CONFIG_ENV.test(name) && !ALLOWED_DB_ENV.has(name);
}
export function stripComments(src) {
    let out = "";
    let i = 0;
    let quote = null;
    while (i < src.length) {
        const c = src[i];
        const n = src[i + 1];
        if (quote) {
            out += c;
            if (c === "\\" && i + 1 < src.length) {
                out += src[i + 1];
                i += 2;
                continue;
            }
            if (c === quote)
                quote = null;
            i++;
        }
        else if (c === "/" && n === "/") {
            while (i < src.length && src[i] !== "\n") {
                out += " ";
                i++;
            }
        }
        else if (c === "/" && n === "*") {
            const end = src.indexOf("*/", i + 2);
            const stop = end === -1 ? src.length : end + 2;
            out += src.slice(i, stop).replace(/[^\n]/g, " ");
            i = stop;
        }
        else {
            if (c === '"' || c === "'" || c === "`")
                quote = c;
            out += c;
            i++;
        }
    }
    return out;
}
const IMPORT_PATTERNS = [
    /\bimport\s+(?:type\s+)?(?:[\w*{}\s,$]+?\s+from\s+)?["']([^"'\n]+)["']/g,
    /\bexport\s+(?:type\s+)?(?:\*|\{[^}]*\}|\*\s+as\s+\w+)\s+from\s+["']([^"'\n]+)["']/g,
    /\b(?:import|require)\s*\(\s*["'`]([^"'`\n]+)["'`]\s*(?:,[^()]*)?\)/g,
];
const COMPUTED_IMPORT = /(?<![.\w$])(import|require)\s*\((?!\s*(["'])[^"'\n]*\2\s*(?:,[^()]*)?\)|\s*`[^`$\n]*`\s*(?:,[^()]*)?\))/g;
const DECLARING_PREFIX = /\b(?:async|static|get|set|abstract|override|public|private|protected|function)[ \t]+$/;
const BODY_AFTER = /^[ \t]*(?::[ \t]*(?=[\w$])(?:[\w$.[\]|&\t ]|<[^<>;{}()]*(?:<[^<>;{}()]*>[^<>;{}()]*)*>)+)?\{/;
function closingParen(text, open) {
    let depth = 0;
    for (let i = open; i < text.length; i++) {
        if (text[i] === "(")
            depth++;
        else if (text[i] === ")" && --depth === 0)
            return i;
    }
    return -1;
}
function isDeclaration(text, m) {
    if (DECLARING_PREFIX.test(text.slice(Math.max(0, m.index - 40), m.index)))
        return true;
    const close = closingParen(text, m.index + m[0].length - 1);
    return close !== -1 && BODY_AFTER.test(text.slice(close + 1, close + 200));
}
const CREATE_REQUIRE = /(?<![.\w$])createRequire\s*\(/g;
const ENV_PATTERNS = [
    /\b(?:process\.env|import\.meta\.env|config)\.([A-Z_][A-Z0-9_]*)\b/g,
    /\b(?:process\.env|import\.meta\.env|config)\[\s*["'`]([A-Z_][A-Z0-9_]*)["'`]\s*\]/g,
];
const ENV_DESTRUCTURE = /\{([^{}]*)\}\s*=\s*(?:process\.env|import\.meta\.env)\b/g;
function lineAt(text, index) {
    let line = 1;
    for (let i = 0; i < index; i++)
        if (text.charCodeAt(i) === 10)
            line++;
    return line;
}
export function checkSource(file, source) {
    const text = stripComments(source);
    const out = [];
    const inTest = isTestFile(file);
    for (const re of IMPORT_PATTERNS) {
        for (const m of text.matchAll(re)) {
            const spec = m[1];
            const f = FORBIDDEN_IMPORTS.find((x) => x.test.test(spec));
            if (!f || (f.rule === "kit-testing-import" && inTest))
                continue;
            out.push({ file, line: lineAt(text, m.index), rule: f.rule, detail: `imports ${JSON.stringify(spec)}: ${f.why}` });
        }
    }
    if (!inTest) {
        const why = "a computed import hides what is loaded from this check; import a string literal";
        for (const m of text.matchAll(COMPUTED_IMPORT)) {
            if (isDeclaration(text, m))
                continue;
            out.push({ file, line: lineAt(text, m.index), rule: "dynamic-import", detail: `computed ${m[1]}(): ${why}` });
        }
        for (const m of text.matchAll(CREATE_REQUIRE)) {
            out.push({ file, line: lineAt(text, m.index), rule: "dynamic-import", detail: `calls createRequire(): ${why}` });
        }
    }
    const envHit = (name, index) => {
        if (isForbiddenDbEnv(name)) {
            out.push({ file, line: lineAt(text, index), rule: "db-config-env", detail: `reads ${name}: App code sees one connection string, DATABASE_URL` });
        }
    };
    for (const re of ENV_PATTERNS)
        for (const m of text.matchAll(re))
            envHit(m[1], m.index);
    for (const m of text.matchAll(ENV_DESTRUCTURE)) {
        for (const part of m[1].split(",")) {
            const name = part.split(":")[0].split("=")[0].replace("...", "").trim();
            if (name)
                envHit(name, m.index);
        }
    }
    return out.sort((a, b) => a.line - b.line || a.rule.localeCompare(b.rule));
}
async function listSources(dir, out = []) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
            if (!SKIP_DIRS.has(entry.name))
                await listSources(path.join(dir, entry.name), out);
        }
        else if (entry.isFile() && SOURCE.test(entry.name) && !entry.name.endsWith(".d.ts")) {
            out.push(path.join(dir, entry.name));
        }
    }
    return out;
}
export async function checkPortability(dir) {
    const root = path.resolve(dir);
    const violations = [];
    for (const file of (await listSources(root)).sort()) {
        violations.push(...checkSource(path.relative(root, file), await readFile(file, "utf8")));
    }
    const pkgText = await readFile(path.join(root, "package.json"), "utf8").catch(() => null);
    if (pkgText) {
        const pkg = JSON.parse(pkgText);
        for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
            for (const name of Object.keys(pkg[field] ?? {})) {
                const f = FORBIDDEN_IMPORTS.find((x) => x.dependency && x.test.test(name));
                if (f)
                    violations.push({ file: "package.json", line: 1, rule: f.rule, detail: `${field} lists ${name}: ${f.why}` });
            }
        }
    }
    return violations;
}
export function formatViolations(violations) {
    return [
        `check-portability: ${violations.length} violation(s)`,
        ...violations.map((v) => `  ${v.file}:${v.line}  [${v.rule}] ${v.detail}`),
    ].join("\n");
}
