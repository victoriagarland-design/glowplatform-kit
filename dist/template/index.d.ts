import { type KitTarball } from "./lock.js";
export type { KitTarball } from "./lock.js";
/** The App's kind, fixed at creation (glow-platform#753): a Shopify App, or an App without Shopify. */
export type AppTemplateKind = "shopify" | "plain";
/** Values supplied by App creation; this function never provisions resources. */
export interface ShopifyAppTemplateOptions {
    /** Default "shopify": #745's template, unchanged. */
    kind?: "shopify";
    appId: string;
    displayName: string;
    /** The Platform-minted production topic, including its random suffix. */
    webhookTopic: string;
    /** The distinct topic minted for the Dev App. */
    devWebhookTopic: string;
    /** This Kit's tarball as the caller's own lockfile pins it: given, the template emits package-lock.json (below). */
    kitTarball?: KitTarball;
    /** glow-platform#2456: the package the App depends on and imports (KitPackageOption). */
    kitPackage?: string;
}
/**
 * An App without Shopify (glow-platform#756): a bare defineApp with no Shopify modules, webhooks, toml or
 * env. It has no webhook topics, since the Kit's webhook doors are Shopify's.
 */
export interface PlainAppTemplateOptions {
    kind: "plain";
    appId: string;
    displayName: string;
    /**
     * glow-platform#2292: this Kit version's tarball, `{ resolved, integrity }`, as the caller's own package-lock.json
     * pins it. Given, the template emits package-lock.json (the Kit there, every other package from the Kit's own
     * lockfile) and its CI installs with npm ci. The Kit can't supply this itself: the template ships inside that
     * tarball, so it can't know its hash. Without it there is no lockfile and CI runs npm install, as before.
     */
    kitTarball?: KitTarball;
    /**
     * glow-platform#2456: the package the App depends on and imports: this Kit's own name (the default), or the public
     * `@glowplatform/kit`, which installs from npmjs with nothing configured. With the public name, a kitTarball must be
     * that package's npmjs tarball. Any other name is refused, so a typo cannot make an App depend on a stranger's package.
     */
    kitPackage?: string;
}
export type AppTemplateOptions = ShopifyAppTemplateOptions | PlainAppTemplateOptions;
/** A deterministic relative-path -> UTF-8 file tree for the caller to commit. */
export declare function createAppTemplate(options: AppTemplateOptions): Readonly<Record<string, string>>;
