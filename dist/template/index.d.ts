/** Values supplied by App creation; this function never provisions resources. */
export interface AppTemplateOptions {
    appId: string;
    displayName: string;
    /** The Platform-minted production topic, including its random suffix. */
    webhookTopic: string;
    /** The distinct topic minted for the Dev App. */
    devWebhookTopic: string;
}
/** A deterministic relative-path -> UTF-8 file tree for the caller to commit. */
export declare function createAppTemplate(options: AppTemplateOptions): Readonly<Record<string, string>>;
