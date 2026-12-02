export interface ActionOptions {
    actionType?: "create" | "update" | "delete" | "custom";
    /** Model actions default to true, global actions to false (as on Gadget). */
    transactional?: boolean;
    /** Default 180000 ms (Gadget's default). The transaction must still commit within 8 s. */
    timeoutMS?: number;
    /** Custom actions: return run()'s value instead of the record. */
    returnType?: boolean;
    triggers?: Record<string, unknown>;
}
export type ActionFn = (context: any) => unknown;
export interface ActionModule {
    run?: ActionFn;
    onSuccess?: ActionFn;
    options?: ActionOptions;
    /** Global actions: Gadget's param spec. Passed through, not enforced (README). */
    params?: Record<string, unknown>;
}
export interface ActionSet {
    model(model: string, action: string): ActionModule | undefined;
    global(action: string): ActionModule | undefined;
    /** Every loaded action, for diagnostics and tests. */
    list(): Array<{
        model: string | null;
        action: string;
    }>;
}
export declare function actionSet(entries: Iterable<[string, ActionModule]>): ActionSet;
/**
 * The action files under `base` (the resolved `actionsDir`), in load order:
 * `rel` is the posix key the action set uses, `file` the absolute path. The
 * loader imports these, and `glow-kit build` imports the same list statically.
 */
export declare function actionFiles(base: string): Promise<Array<{
    rel: string;
    file: string;
}>>;
/** Load action files from `<root>/<dir>` plus any `map` entries (the map wins on a clash). */
export declare function loadActions(root: string, dir: string | undefined, map: Record<string, unknown> | undefined): Promise<ActionSet>;
