import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { ACTION_REF, InvalidRecordError, GadgetOperationError, CombinedError } from "../compat/client/index.js";
import { splitVariables, useAction, useGlobalAction } from "./action.js";
import { useFindOne } from "./read.js";
import { stableKey } from "./util.js";
import { checkReactVersions } from "./versions.js";
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date);
const DROPPED = ["createdAt", "updatedAt", "__typename"];
function plain(record) {
    if (!isObject(record))
        return {};
    const out = { ...record };
    for (const k of DROPPED)
        delete out[k];
    return out;
}
function withNested(ref, flat) {
    if (ref.kind !== "model" || !ref.model)
        return flat;
    const { id: _id, ...fields } = flat;
    return { ...flat, [ref.model]: { ...fields } };
}
const same = (a, b) => stableKey(a) === stableKey(b);
function snapshotValues(value, seen = new WeakMap()) {
    try {
        return structuredClone(value);
    }
    catch { }
    if (value === null || typeof value !== "object")
        return value;
    if (seen.has(value))
        return seen.get(value);
    try {
        const proto = Object.getPrototypeOf(value);
        if (!Array.isArray(value) && proto !== Object.prototype && proto !== null)
            return value;
        const copy = Array.isArray(value) ? [] : {};
        seen.set(value, copy);
        for (const [key, field] of Object.entries(value))
            copy[key] = snapshotValues(field, seen);
        return copy;
    }
    catch {
        return value;
    }
}
function resolve(ref, values, baseline) {
    if (ref.kind !== "model")
        return values;
    const nested = values[ref.model];
    if (!isObject(nested))
        return values;
    const { [ref.model]: _n, ...flat } = values;
    const out = { ...flat };
    for (const [k, v] of Object.entries(nested)) {
        const flatEdited = k in flat && !same(flat[k], baseline[k]);
        const nestedEdited = !same(v, baseline[k]);
        if (!(flatEdited && !nestedEdited))
            out[k] = v;
    }
    return out;
}
export function useActionForm(action, options = {}) {
    const ref = (action?.[ACTION_REF] ?? undefined);
    if (!ref)
        throw new Error("useActionForm needs an action from the browser api, such as api.notification.update");
    const isModel = ref.kind === "model";
    const { findBy, pause = false, select, send, onSubmit, onSuccess, onError, ...formOptions } = options;
    const hasId = findBy !== undefined && findBy !== null && findBy !== "";
    const finding = hasId && !pause;
    useEffect(() => void checkReactVersions(), []);
    const [modelResult, runModel] = useAction(isModel ? action : noModelAction, select ? { select } : undefined);
    const [globalResult, runGlobal] = useGlobalAction(isModel ? noGlobalAction : action);
    const run = isModel ? runModel : runGlobal;
    const actionResult = isModel ? modelResult : globalResult;
    const [found] = useFindOne(ref.kind === "model" && ref.manager ? ref.manager : noManager, finding ? String(findBy) : "", {
        ...(select ? { select } : {}),
        pause: !finding,
    });
    if (hasId && !isModel)
        throw new Error("useActionForm: findBy needs a model action");
    const form = useForm(formOptions);
    const [loadedFor, setLoadedFor] = useState(undefined);
    const baseline = useRef({});
    const latestSubmit = useRef(0);
    const record = found.data;
    const isReady = !finding || loadedFor === String(findBy);
    useEffect(() => {
        if (!finding || !record || loadedFor === String(findBy))
            return;
        const flat = plain(record);
        baseline.current = { ...formOptions.defaultValues, ...flat };
        form.reset(withNested(ref, { ...formOptions.defaultValues, ...flat }));
        setLoadedFor(String(findBy));
    }, [finding, record, findBy, loadedFor]);
    const failed = useCallback((error) => {
        if (error instanceof InvalidRecordError) {
            for (const v of error.validationErrors) {
                form.setError(isModel ? `${ref.kind === "model" ? ref.model : ""}.${v.apiIdentifier}` : v.apiIdentifier, { message: v.message });
            }
            if (error.validationErrors.length === 0)
                form.setError("root", { message: error.message });
        }
        else if (error instanceof GadgetOperationError) {
            form.setError("root", { message: error.message.replace(`${error.code}: `, "") });
        }
        else if (error instanceof CombinedError) {
            if (error.networkError)
                form.setError("root", { message: error.networkError.message });
            else
                for (const e of error.graphQLErrors)
                    form.setError("root", { message: e.message.replace(`${e.extensions.code}: `, "") });
        }
        else {
            form.setError("root", { message: error.message });
        }
        onError?.(error);
    }, [form, onError, ref]);
    const submit = useCallback(async (event) => {
        const submission = ++latestSubmit.current;
        let result;
        let submitted;
        let snapshot;
        form.clearErrors();
        await form.handleSubmit(async (values) => {
            snapshot = snapshotValues(values);
            const resolved = resolve(ref, values, baseline.current);
            submitted = resolved;
            let variables = shape(ref, resolved);
            if (send)
                variables = only(variables, typeof send === "function" ? send() : send, ref);
            if (isModel && hasId)
                variables.id = String(findBy);
            else if (isModel && values.id !== undefined)
                variables.id = String(values.id);
            onSubmit?.();
            result = await run(variables);
            if (result.error)
                return failed(result.error);
            onSuccess?.(result.data);
        }, (errors) => onError?.(Object.assign(new Error("The form has validation errors"), { errors })))(event);
        if (submission === latestSubmit.current && hasId && submitted && snapshot && result && !result.error) {
            const flat = { ...plain(submitted), ...plain(result.data) };
            baseline.current = { ...formOptions.defaultValues, ...flat };
            const now = form.getValues();
            const edited = [];
            const key = isModel && ref.kind === "model" ? ref.model : "";
            for (const [k, v] of Object.entries(now)) {
                if (k === key && isObject(v)) {
                    for (const [nk, nv] of Object.entries(v))
                        if (!same(nv, snapshot[k]?.[nk]))
                            edited.push([`${k}.${nk}`, nv]);
                }
                else if (!same(v, snapshot[k]))
                    edited.push([k, v]);
            }
            form.reset(withNested(ref, flat), { keepIsSubmitted: true, keepIsSubmitSuccessful: true, keepSubmitCount: true });
            for (const [name, v] of edited)
                form.setValue(name, v, { shouldDirty: true });
        }
        return result;
    }, [form, ref, send, hasId, findBy, run, failed, onSubmit, onSuccess, onError]);
    const formState = useMemo(() => new Proxy(form.formState, {
        get(target, prop) {
            if (prop === "isLoading")
                return target.isLoading || (finding && !isReady && !found.error);
            if (prop === "isReady")
                return isReady;
            if (prop === "isSubmitting")
                return target.isSubmitting || actionResult.fetching;
            if (prop === "isSubmitSuccessful")
                return target.isSubmitSuccessful && !actionResult.fetching && !actionResult.error;
            return Reflect.get(target, prop);
        },
    }), [form.formState, finding, isReady, found.error, actionResult.fetching, actionResult.error]);
    return { ...form, formState, submit, error: found.error ?? actionResult.error ?? null, actionData: actionResult.data, isReady };
}
function shape(ref, values) {
    const { params } = splitVariables(ref, values);
    const out = {};
    for (const [k, v] of Object.entries(params))
        if (v !== undefined)
            out[k] = v;
    return out;
}
function only(variables, names, ref) {
    const prefix = ref.kind === "model" ? `${ref.model}.` : "";
    const keep = new Set(names.map((n) => (prefix && n.startsWith(prefix) ? n.slice(prefix.length) : n)));
    return Object.fromEntries(Object.entries(variables).filter(([k]) => keep.has(k)));
}
const noModelAction = Object.assign(() => undefined, { [ACTION_REF]: { kind: "model", model: "", action: "" } });
const noGlobalAction = Object.assign(() => undefined, { [ACTION_REF]: { kind: "global", action: "" } });
const noManager = {};
