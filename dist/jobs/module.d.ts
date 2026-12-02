import type { KitModule } from "../app/types.js";
import type { Jobs } from "./jobs.js";
export declare const TICK_PATH = "/_kit/jobs/tick";
export declare function jobsModule(jobs: Jobs): KitModule;
