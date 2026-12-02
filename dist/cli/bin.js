#!/usr/bin/env node
import { pathToFileURL } from "node:url";
import { pickBundle } from "../runtime/pick-bundle.js";
async function run(argv) {
    const [command, arg] = argv;
    if (command === "start" || command === "worker") {
        const choice = pickBundle(arg, process.env, process.cwd());
        if (choice.use) {
            process.stderr.write(`glow-kit: ${command} from the bundle ${choice.record.bundle} (built ${choice.record.builtAt})\n`);
            const bundle = (await import(pathToFileURL(choice.file).href));
            return bundle.main([command]);
        }
        if (choice.reason)
            process.stderr.write(`glow-kit: not using the bundle: ${choice.reason}; starting from source\n`);
    }
    const { main } = await import("./main.js");
    return main(argv);
}
run(process.argv.slice(2)).then((code) => {
    if (code >= 0)
        process.exit(code);
}, async (error) => {
    const text = String(error?.stack ?? error);
    const scrub = await import("../app/request-log.js").then((m) => m.redactText, () => (t) => t.replace(/shp(?:at|ua|rt|ca|ss|pa)_[A-Za-z0-9_-]+/g, "[redacted]"));
    process.stderr.write(`glow-kit: ${scrub(text)}\n`);
    process.exit(1);
});
