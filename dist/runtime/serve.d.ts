import type { AppDefinition } from "../app/types.js";
export type ServeCommand = "start" | "worker";
/** How long closing may take before the process logs it and exits 1 (glow-platform#243 item 4). */
export declare const SHUTDOWN_DEADLINE_MS = 8000;
/**
 * Start the App (or its worker) and close it on SIGTERM or SIGINT. Cloud Run
 * sends SIGTERM and allows 10 s: in-flight requests drain and the pool closes,
 * then the process exits 0 (1 if closing failed). If closing has not finished
 * after SHUTDOWN_DEADLINE_MS (8 s; GLOW_KIT_SHUTDOWN_DEADLINE_MS overrides it),
 * it says so on stderr and exits 1, so a hang shows in the logs instead of
 * ending in Cloud Run's silent SIGKILL at 10 s.
 */
export declare function serve(command: ServeCommand, app: AppDefinition | string | undefined): Promise<void>;
