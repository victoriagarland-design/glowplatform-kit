import { startApp, startWorker } from "./start.js";
export const SHUTDOWN_DEADLINE_MS = 8_000;
export async function serve(command, app) {
    const running = command === "worker" ? await startWorker({ app }) : await startApp({ app });
    let closing = false;
    const stop = (signal) => {
        if (closing)
            return;
        closing = true;
        process.stderr.write(`glow-kit: ${signal}, closing\n`);
        const raw = Number(process.env.GLOW_KIT_SHUTDOWN_DEADLINE_MS);
        const deadline = Number.isFinite(raw) && raw > 0 ? raw : SHUTDOWN_DEADLINE_MS;
        setTimeout(() => {
            process.stderr.write(`glow-kit: ${signal}: closing took longer than ${deadline / 1000} s, so something held the server open (an upgraded socket, a hook that never returned); exiting\n`);
            process.exit(1);
        }, deadline);
        running.close().then(() => process.exit(0), () => process.exit(1));
    };
    process.on("SIGTERM", () => stop("SIGTERM"));
    process.on("SIGINT", () => stop("SIGINT"));
}
