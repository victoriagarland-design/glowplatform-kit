/** What Apps import the Kit as: this package's own name. */
export declare const KIT_PACKAGE: string;
/**
 * The registry this package is published to when it is not the public npm one: publishConfig's scoped
 * `@scope:registry` (how this repository sets it) or plain `registry`. None on the public mirror, whose
 * export drops publishConfig.
 */
export declare const KIT_REGISTRY: string | undefined;
