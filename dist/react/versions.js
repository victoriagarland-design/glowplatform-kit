import { version as reactVersion } from "react";
import { version as reactDomVersion } from "react-dom";
let checked = false;
export function checkReactVersions(react = reactVersion, dom = reactDomVersion, force = false) {
    if (checked && !force)
        return true;
    checked = true;
    if (react === dom)
        return true;
    console.error(`[glow-kit] react ${react} and react-dom ${dom} are different versions. React will fail to mount (a blank admin with no server-side error). Install the same version of both.`);
    return false;
}
export function resetReactVersionCheck() {
    checked = false;
}
