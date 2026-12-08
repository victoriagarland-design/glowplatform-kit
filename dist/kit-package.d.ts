/** What Apps import the Kit as: this package's own name. */
export declare const KIT_PACKAGE: string;
/**
 * The registry this package is published to when it is not the public npm one: publishConfig's scoped
 * `@scope:registry` (how this repository sets it) or plain `registry`. None on the public mirror, whose
 * export drops publishConfig.
 */
export declare const KIT_REGISTRY: string | undefined;
/**
 * The registry an App installs this package from: npm-all, the virtual repository beside the one it is
 * published to, which reads that repository through (glow-platform#2290). The Platform's release build
 * allows a private package only from npm-all (glow-platform#1565), so an App's CI and lockfile resolve it
 * there too. None on the public mirror.
 */
export declare const KIT_INSTALL_REGISTRY: string | undefined;
/** The public package's name (glow-kit#140): the mirror publishes this tree to npmjs under it. */
export declare const PUBLIC_KIT_PACKAGE = "@glowplatform/kit";
/** A Kit package an App can name, and the registry it installs from (none: npmjs, nothing to configure). */
export interface KitRef {
    name: string;
    registry: string | undefined;
}
/**
 * glow-platform#2456: the package an App template names. This package's own name (the default) installs as this
 * build does; the public name installs from npmjs. Anything else is refused.
 */
export declare function kitRef(name?: string | undefined): KitRef;
