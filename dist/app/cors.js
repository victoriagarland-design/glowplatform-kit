function allowedOrigin(opts, origin) {
    const o = opts.origin ?? true;
    if (o === false)
        return null;
    if (o === true)
        return origin ?? "*";
    if (o === "*")
        return "*";
    const list = Array.isArray(o) ? o : [o];
    return origin && list.includes(origin) ? origin : null;
}
function setOriginHeaders(opts, request, reply) {
    const origin = allowedOrigin(opts, request.headers.origin);
    if (!origin)
        return false;
    reply.header("access-control-allow-origin", origin);
    if (origin !== "*")
        reply.header("vary", "Origin");
    if (opts.credentials)
        reply.header("access-control-allow-credentials", "true");
    return true;
}
export function corsHook(opts) {
    return async (request, reply) => {
        if (setOriginHeaders(opts, request, reply) && opts.exposedHeaders?.length) {
            reply.header("access-control-expose-headers", opts.exposedHeaders.join(", "));
        }
    };
}
export function preflightHandler(opts, routeMethods) {
    return async (request, reply) => {
        if (!setOriginHeaders(opts, request, reply))
            return reply.code(204).send();
        reply.header("access-control-allow-methods", (opts.methods ?? routeMethods).join(", "));
        const headers = opts.allowedHeaders?.length ? opts.allowedHeaders.join(", ") : request.headers["access-control-request-headers"];
        if (headers)
            reply.header("access-control-allow-headers", headers);
        if (opts.maxAge !== undefined)
            reply.header("access-control-max-age", String(opts.maxAge));
        return reply.code(204).send();
    };
}
