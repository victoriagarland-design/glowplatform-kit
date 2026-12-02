export declare const BUNDLE_DIR = ".glow-kit";
export declare const BUNDLE_FILE = "server.mjs";
export declare const RECORD_FILE = "server.json";
export declare const BUNDLE_RECORD_VERSION = 2;
export interface BundleRecord {
    v: number;
    /** The App module the bundle was built from, relative to the working directory, posix. */
    entry: string;
    /** The bundle, relative to the working directory, posix. */
    bundle: string;
    /** The Kit version that built it. */
    kit: string;
    builtAt: string;
    /** Files whose change makes the bundle stale: relative path, size and mtimeMs at the build. */
    inputs: Array<[string, number, number]>;
    /** The folders the build scanned for action and route files, relative and posix, with every file in them (null: no such folder). */
    scanned: Array<{
        dir: string;
        files: string[] | null;
    }>;
    /** Packages left out of the bundle (loaded from node_modules at run time), with why. */
    external: Array<{
        name: string;
        why: string;
    }>;
}
export type BundleChoice = {
    use: true;
    file: string;
    record: BundleRecord;
} | {
    use: false;
    reason: string | null;
};
export declare function readBundleRecord(cwd: string): BundleRecord | null;
/** Every file under `dir` (relative to it, posix, sorted), or null when `dir` is not a folder. */
export declare function listTree(dir: string): string[] | null;
/** The first scanned folder whose files differ from the record, with what differs, or null. */
export declare function changedFolder(record: BundleRecord, cwd: string): string | null;
/** The first input that differs from the record, or null when all match. */
export declare function staleInput(record: BundleRecord, cwd: string): string | null;
export declare function pickBundle(appArg: string | undefined, env: NodeJS.ProcessEnv, cwd: string): BundleChoice;
