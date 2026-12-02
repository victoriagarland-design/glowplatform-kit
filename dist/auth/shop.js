const SHOP_DOMAIN = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;
export function parseShop(input) {
    if (typeof input !== "string" || input.length > 255)
        return null;
    if (!/^[\x20-\x7e]*$/.test(input))
        return null;
    let s = input.trim().toLowerCase();
    if (s.startsWith("https://")) {
        try {
            const u = new URL(s);
            if (u.port || u.username || u.password)
                return null;
            s = u.hostname;
        }
        catch {
            return null;
        }
    }
    s = s.replace(/\/+$/, "");
    return SHOP_DOMAIN.test(s) ? s : null;
}
export function requireShop(input) {
    const shop = parseShop(input);
    if (!shop)
        throw new Error(`not a myshopify.com shop domain: ${JSON.stringify(String(input).slice(0, 80))}`);
    return shop;
}
