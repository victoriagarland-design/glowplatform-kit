import type { ActionRef, ScheduleEntry } from "./types.js";
export type GadgetSchedulerTrigger = string | {
    cron: string;
} | {
    every: string;
    at?: string;
};
export declare function gadgetTriggerToCron(trigger: GadgetSchedulerTrigger): string;
/**
 * Turn an action's Gadget `options.triggers.scheduler` into schedule entries,
 * e.g. `fromGadgetScheduler("scheduledOnboardingDrip", options.triggers.scheduler)`.
 */
export declare function fromGadgetScheduler(action: string | ActionRef, triggers: readonly GadgetSchedulerTrigger[]): ScheduleEntry[];
