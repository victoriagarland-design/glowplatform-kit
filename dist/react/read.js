import { useCallback, useEffect, useMemo, useState } from "react";
import { encodeSelect, LIVE_INTERVAL_MS } from "../compat/client/index.js";
import { clientError, stableKey } from "./util.js";
import { checkReactVersions } from "./versions.js";
export const LIVE_MAX_BACKOFF_MS = 30_000;
const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
function useRead(method, manager, id, options) {
    const { pause = false, requestPolicy: _policy, ...args } = options ?? {};
    const key = stableKey([method, id === undefined ? null : String(id), args.select ? encodeSelect(args.select) : null, { ...args, select: undefined }]);
    const [tick, setTick] = useState(0);
    const [state, setState] = useState({ key: "", data: undefined, error: undefined, fetching: false });
    useEffect(() => void checkReactVersions(), []);
    useEffect(() => {
        if (pause)
            return;
        let cancelled = false;
        let timer;
        setState((s) => (s.key === key ? { ...s, fetching: true } : s));
        const read = () => {
            const readArgs = { ...args, live: undefined };
            return Promise.resolve(method === "findOne" || method === "maybeFindOne" ? manager[method](String(id), readArgs) : manager[method](readArgs));
        };
        const apply = (value) => {
            if (!cancelled)
                setState({ key, data: value === null ? null : value, error: undefined, fetching: false });
        };
        const fail = (error) => {
            if (!cancelled)
                setState((s) => ({ key, data: s.key === key ? s.data : undefined, error: clientError(error), fetching: false }));
        };
        if (!args.live) {
            read().then(apply, fail);
            return () => {
                cancelled = true;
            };
        }
        const base = manager?.[LIVE_INTERVAL_MS] ?? 2000;
        let failures = 0;
        let inflight = false;
        let lastJson;
        let showingError = false;
        const schedule = () => {
            clearTimeout(timer);
            if (cancelled || hidden())
                return;
            timer = setTimeout(() => void poll(), failures === 0 ? base : Math.min(LIVE_MAX_BACKOFF_MS, base * 2 ** failures));
        };
        const poll = async () => {
            if (cancelled || inflight)
                return;
            inflight = true;
            try {
                const value = await read();
                failures = 0;
                const json = JSON.stringify(value);
                if (json !== lastJson || showingError) {
                    lastJson = json;
                    showingError = false;
                    apply(value);
                }
            }
            catch (error) {
                failures += 1;
                showingError = true;
                fail(error);
            }
            finally {
                inflight = false;
                schedule();
            }
        };
        const onVisible = () => {
            if (hidden())
                return clearTimeout(timer);
            clearTimeout(timer);
            void poll();
        };
        if (typeof document !== "undefined")
            document.addEventListener("visibilitychange", onVisible);
        void poll();
        return () => {
            cancelled = true;
            clearTimeout(timer);
            if (typeof document !== "undefined")
                document.removeEventListener("visibilitychange", onVisible);
        };
    }, [key, pause, manager, tick]);
    const result = useMemo(() => {
        if (pause)
            return state.key === key ? { data: state.data, fetching: false, error: state.error, stale: false } : { data: undefined, fetching: false, error: undefined, stale: false };
        if (state.key !== key)
            return { data: undefined, fetching: true, error: undefined, stale: false };
        return { data: state.data, fetching: state.fetching, error: state.error, stale: state.fetching && state.data !== undefined };
    }, [pause, key, state]);
    const refetch = useCallback(() => setTick((t) => t + 1), []);
    return [result, refetch];
}
export function useFindMany(manager, options) {
    return useRead("findMany", manager, undefined, options);
}
export function useFindFirst(manager, options) {
    return useRead("maybeFindFirst", manager, undefined, options);
}
export function useFindOne(manager, id, options) {
    return useRead("findOne", manager, id, options);
}
export function useMaybeFindFirst(manager, options) {
    return useRead("maybeFindFirst", manager, undefined, options);
}
export function useMaybeFindOne(manager, id, options) {
    return useRead("maybeFindOne", manager, id, options);
}
