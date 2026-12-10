/**
 * The command line of a Chrome pi-phone starts itself, with stealth on (PP-619, the setting `browser.stealth`): what a
 * person's Chrome has, and nothing that says DevTools drive it.
 *
 * - Never `--enable-automation` (it sets `navigator.webdriver`, shows the "controlled by automated software" bar, and
 *   turns off the password manager and other prompts a person sees): a flag list that has it is refused, not cleaned.
 * - `--disable-blink-features=AutomationControlled`: `navigator.webdriver` is false, also in a headless Chrome, which
 *   would set it.
 * - `--force-webrtc-ip-handling-policy=disable_non_proxied_udp`: WebRTC tells a page no address past what a proxy
 *   shows. Measured on Chrome 157 on Linux, headless and with a window: ignored (a STUN server still gets a srflx
 *   candidate with the public address, which the site sees anyway); the machine's own (LAN) address is hidden behind
 *   an mDNS name (`<uuid>.local`) by Chrome itself. Kept for the Chromes that take it.
 * - `--window-size`: a desktop window's size (`STEALTH_WINDOW`), not a headless Chrome's 800×600.
 * - `--enable-unsafe-swiftshader`: WebGL in software where the computer has no usable GPU (a VM, Xvfb), as a headless
 *   Chrome has it: without it a window there has no WebGL at all, which a person's Chrome has (the preload names the
 *   software renderer as a GPU). A real GPU is used as it is.
 * - `--no-first-run --no-default-browser-check`: no welcome page or prompt on a new profile.
 */

/** The window a desktop Chrome opens with: Pi's browser's desktop page (1280×800) under a tab strip and a toolbar. */
export const STEALTH_WINDOW = { width: 1280, height: 900 } as const;

/** The screen a desktop page reports with stealth on: a common laptop and desktop screen, larger than the window. */
export const STEALTH_SCREEN = { width: 1920, height: 1080 } as const;

/** Flags every Chrome pi-phone starts has, stealth or not (the launch scripts and `ChromeEngine` write them). */
export const BASE_FLAGS: readonly string[] = ["--no-first-run", "--no-default-browser-check"];

/** The flags stealth adds, in order. */
export const STEALTH_FLAGS: readonly string[] = [
    "--disable-blink-features=AutomationControlled",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    `--window-size=${STEALTH_WINDOW.width},${STEALTH_WINDOW.height}`,
    "--enable-unsafe-swiftshader",
];

/** Flags that tell a page (or Chrome's own UI) that automation runs it: never on a Chrome pi-phone starts. */
const AUTOMATION = /^--(enable-automation|remote-debugging-pipe)(=|$)/;

/** Throws when a flag list holds a flag that marks Chrome as automated (`AUTOMATION`), naming it. */
export function refuseAutomation(flags: readonly string[]): void {
    const found = flags.filter((flag) => AUTOMATION.test(flag));

    if (found.length > 0) {
        throw new Error(`Pi's browser never starts Chrome with ${found.join(" ")}: it marks the browser as automated to every page.`);
    }
}

/**
 * The command line's flags with stealth (`STEALTH_FLAGS` after `flags`, each once), or `flags` as they are without it.
 * A `--disable-blink-features` the caller gave is merged into one, as Chrome takes only the last.
 */
export function withStealth(flags: readonly string[], stealth: boolean): string[] {
    refuseAutomation(flags);

    if (!stealth) {
        return [...flags];
    }

    const blink = flags.filter((flag) => flag.startsWith("--disable-blink-features="));
    const features = [...new Set(["AutomationControlled", ...blink.flatMap((flag) => flag.slice("--disable-blink-features=".length).split(",").filter((name) => name !== ""))])];
    const rest = flags.filter((flag) => !flag.startsWith("--disable-blink-features="));
    const added = [...STEALTH_FLAGS, ...BASE_FLAGS].filter((flag) => !flag.startsWith("--disable-blink-features=") && !rest.some((each) => each.split("=")[0] === flag.split("=")[0]));

    return [...rest, `--disable-blink-features=${features.join(",")}`, ...added];
}

/** The flags as one shell word list, for the machine's launch script: each flag is letters, digits and `-=,_` only. */
export function shellFlags(flags: readonly string[]): string {
    for (const flag of flags) {
        if (!/^--[A-Za-z0-9-]+(=[A-Za-z0-9_,.-]+)?$/.test(flag)) {
            throw new Error(`Not a flag the launch script takes as it is: ${flag}`);
        }
    }

    return flags.join(" ");
}
