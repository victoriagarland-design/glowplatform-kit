import { SHOP_SESSION_ROLE } from "../compat/permissions.js";
export function grantAll() {
    const always = (value) => new Proxy({}, {
        get: (_t, key) => (typeof key === "string" ? value : undefined),
        getOwnPropertyDescriptor: (_t, key) => (typeof key === "string" ? { value, writable: false, enumerable: true, configurable: true } : undefined),
    });
    return {
        type: "gadget/permissions/v1",
        roles: { [SHOP_SESSION_ROLE]: { models: always({ read: true, actions: always(true) }), actions: always(true) } },
    };
}
