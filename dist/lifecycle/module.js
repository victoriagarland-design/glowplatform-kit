import { isStale, probe, stampOf, UNINSTALLED_TOPIC } from "./service.js";
const running = new WeakMap();
export function lifecycleFor(api) {
    return running.get(api)?.lifecycle;
}
export function lifecycleHandlers() {
    return { [UNINSTALLED_TOPIC]: { handler: uninstalledHandler } };
}
async function uninstalledHandler(ctx) {
    const rt = running.get(ctx.api);
    if (rt?.lifecycle) {
        await rt.lifecycle.uninstalled(ctx);
        return;
    }
    if (rt?.auth) {
        await forgetTokens(rt.auth(), ctx);
        return;
    }
    ctx.logger.info({ shop: ctx.shop.domain }, "lifecycle: app/uninstalled, but the App has no Shopify auth: nothing to record");
}
async function forgetTokens(auth, ctx) {
    const domain = ctx.shop.domain.toLowerCase();
    const info = await auth.info(domain);
    if (!info) {
        ctx.logger.info({ shop: domain, outcome: "already" }, "lifecycle: no token stored: nothing to forget");
        return;
    }
    const verdict = info.status === "active" ? await probe(auth, domain) : "dead";
    const triggered = ctx.triggeredAt && !Number.isNaN(ctx.triggeredAt.getTime()) ? ctx.triggeredAt.getTime() : null;
    if (isStale(verdict, info, triggered)) {
        ctx.logger.info({ shop: domain, outcome: "stale", probe: verdict }, "lifecycle: the Shop reinstalled after this app/uninstalled was triggered: nothing changed");
        return;
    }
    await auth.deleteShop(domain, { ifToken: stampOf(info) });
    ctx.logger.info({ shop: domain, outcome: "uninstalled", probe: verdict }, "lifecycle: uninstalled: the Shop's tokens are forgotten");
}
export function lifecycleModule(opts) {
    return {
        name: "lifecycle",
        register(kit) {
            const logger = kit.logger.child({ module: "lifecycle" });
            const fastify = kit.fastify;
            const rt = {};
            if (opts.lifecycle) {
                if (typeof opts.authModule?.onGrant !== "function")
                    throw new Error("lifecycle: compat.shopifyAuth must be the shopifyAuth() module (it carries the grant hook)");
                opts.authModule.onGrant(opts.lifecycle.onGrant);
                rt.lifecycle = opts.lifecycle;
                if (!opts.webhooks)
                    logger.warn("lifecycle: installs are recorded, but the App declares no webhooks, so app/uninstalled never arrives");
            }
            else if (fastify.hasDecorator("shopifyAuth")) {
                rt.auth = () => fastify.shopifyAuth;
            }
            running.set(kit.api, rt);
        },
    };
}
