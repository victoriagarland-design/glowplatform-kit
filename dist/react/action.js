import { useCallback, useEffect, useRef, useState } from "react";
import { ACTION_REF } from "../compat/client/index.js";
import { clientError } from "./util.js";
import { checkReactVersions } from "./versions.js";
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);
export function splitVariables(ref, variables) {
    const { id, ...rest } = variables ?? {};
    let params = rest;
    if (ref.kind === "model") {
        const nested = rest[ref.model];
        if (isObject(nested)) {
            const { [ref.model]: _n, ...others } = rest;
            params = { ...others, ...nested };
        }
    }
    return { id: id === undefined || id === null ? undefined : String(id), params };
}
function refOf(action, hook) {
    const ref = action?.[ACTION_REF];
    if (!ref)
        throw new Error(`${hook} needs an action from the browser api, such as api.widget.update or api.syncProducts`);
    return ref;
}
function useRunner(action, hook, options) {
    const ref = refOf(action, hook);
    if (hook === "useAction" && ref.kind !== "model")
        throw new Error("useAction takes a model action (api.widget.update); use useGlobalAction for a global action");
    if (hook === "useGlobalAction" && ref.kind !== "global")
        throw new Error("useGlobalAction takes a global action (api.syncProducts); use useAction for a model action");
    const [state, setState] = useState({ data: null, fetching: false, error: undefined, stale: false });
    const mounted = useRef(true);
    const latest = useRef(0);
    useEffect(() => void checkReactVersions(), []);
    useEffect(() => {
        mounted.current = true;
        return () => {
            mounted.current = false;
        };
    }, []);
    const select = options?.select;
    const run = useCallback(async (variables) => {
        const mine = ++latest.current;
        if (mounted.current)
            setState((s) => ({ ...s, fetching: true, error: undefined }));
        let result;
        try {
            const { id, params } = splitVariables(ref, variables);
            const data = ref.kind === "global" ? await action(params) : id !== undefined ? await action(id, params, select ? { select } : undefined) : await action(params, select ? { select } : undefined);
            result = { data: (data ?? null), fetching: false, error: undefined, stale: false };
        }
        catch (error) {
            result = { data: null, fetching: false, error: clientError(error), stale: false };
        }
        if (mounted.current && latest.current === mine)
            setState(result);
        return result;
    }, [action, select && JSON.stringify(select)]);
    return [state, run];
}
export function useAction(action, options) {
    return useRunner(action, "useAction", options);
}
export function useGlobalAction(action) {
    return useRunner(action, "useGlobalAction");
}
