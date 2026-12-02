import { type FailedQuery } from "../jobs/failed.js";
export declare const JOBS_USAGE = "jobs: usage:\n  glow-kit jobs failed [--queue <name>] [--id <id>[,<id>]] [--limit <n>] [app-module]\n  glow-kit jobs retry (--id <id>[,<id>] | --queue <name>) [--limit <n>] [--dry-run] [app-module]\n    --queue is pg-boss's name (app.default) or the Gadget queue's (default); --limit default 100, at most 1000";
type Parsed = {
    query: FailedQuery;
    dryRun: boolean;
    appModule?: string;
};
export declare function parseJobsArgs(sub: "failed" | "retry", args: string[]): Parsed | {
    error: string;
};
export declare function jobsCommand(args: string[]): Promise<number>;
export {};
