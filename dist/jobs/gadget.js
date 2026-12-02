export function gadgetTriggerToCron(trigger) {
    if (typeof trigger === "string")
        return trigger.trim();
    if (trigger && typeof trigger === "object") {
        if ("cron" in trigger && typeof trigger.cron === "string")
            return trigger.cron.trim();
        if ("every" in trigger) {
            const at = (trigger.at ?? "00:00 UTC").trim();
            const m = /^(\d{1,2}):(\d{2})(?:\s*UTC)?$/i.exec(at);
            if (!m)
                throw new Error(`Gadget scheduler: unsupported "at" ${JSON.stringify(trigger.at)} (expected "HH:MM UTC")`);
            const hour = Number(m[1]);
            const minute = Number(m[2]);
            if (hour > 23 || minute > 59)
                throw new Error(`Gadget scheduler: "at" out of range: ${JSON.stringify(trigger.at)}`);
            switch (trigger.every) {
                case "day":
                    return `${minute} ${hour} * * *`;
                case "hour":
                    return `${minute} * * * *`;
                default:
                    throw new Error(`Gadget scheduler: unsupported "every" ${JSON.stringify(trigger.every)}`);
            }
        }
    }
    throw new Error(`Gadget scheduler: unsupported trigger ${JSON.stringify(trigger)}`);
}
export function fromGadgetScheduler(action, triggers) {
    const key = typeof action === "string" ? action : action.kind === "model" ? `${action.model}.${action.action}` : action.action;
    return triggers.map((t, i) => ({
        name: triggers.length > 1 ? `${key}#${i}` : key,
        action,
        cron: gadgetTriggerToCron(t),
        timezone: "UTC",
    }));
}
