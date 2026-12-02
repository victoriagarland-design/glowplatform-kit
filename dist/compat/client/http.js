import { CombinedError } from "./errors.js";
import { RPC_PATH } from "./wire.js";
export function httpTransport(options = {}) {
    const url = options.url ?? RPC_PATH;
    return {
        async send(request) {
            const doFetch = options.fetch ?? globalThis.fetch;
            let res;
            try {
                res = await doFetch(url, {
                    method: "POST",
                    headers: { "content-type": "application/json", accept: "application/json", ...(await options.headers?.()) },
                    body: JSON.stringify(request),
                });
            }
            catch (error) {
                throw new CombinedError({ networkError: error instanceof Error ? error : new Error(String(error)) });
            }
            let body;
            try {
                body = await res.json();
            }
            catch {
                throw new CombinedError({ networkError: new Error(`/_kit/rpc answered ${res.status} without JSON`), response: res });
            }
            if (res.ok)
                return { ok: true, status: 200, body: body };
            const failure = body;
            if (!failure || !Array.isArray(failure.errors)) {
                throw new CombinedError({ networkError: new Error(`/_kit/rpc answered ${res.status}`), response: res });
            }
            return { ok: false, status: res.status, body: failure };
        },
    };
}
