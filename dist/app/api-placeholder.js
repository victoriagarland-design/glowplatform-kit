export function placeholderApi(opts = {}) {
    return makeProxy("api", opts.enqueue);
}
function makeProxy(pathSoFar, enqueue) {
    return new Proxy(Object.create(null), {
        get(_target, prop) {
            if (typeof prop === "symbol" || prop === "then" || prop === "toJSON" || prop === "constructor" || prop === "inspect") {
                return undefined;
            }
            if (prop === "internal")
                return makeProxy(`${pathSoFar}.internal`);
            if (prop === "enqueue" && enqueue)
                return enqueue;
            throw new Error(`${pathSoFar}.${prop} is not available yet: the Gadget-shaped api arrives with the compat module`);
        },
        has: () => false,
        ownKeys: () => [],
    });
}
