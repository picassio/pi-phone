/**
 * The stealth preload (PP-619): a script in the page's own world (`Page.addScriptToEvaluateOnNewDocument`, in every
 * frame: the page's, and each frame of another site on its own session) that fixes what a browser Pi drives gives away
 * by itself, and nothing more. Its code is `preload-page.js`; this builds its settings.
 *
 * What it does, each only where the browser needs it (`preloadConfig`, from `probeBrowser`'s facts):
 * - `navigator.webdriver` false (the launch flags already make it so; a browser that ignores them).
 * - WebGL's GPU (`UNMASKED_VENDOR_WEBGL`, `UNMASKED_RENDERER_WEBGL`): a software renderer (SwiftShader, llvmpipe,
 *   Windows' Basic Render Driver) reads as the platform's usual GPU (`WEBGL_BY_PLATFORM`); a real GPU stays.
 * - `outerWidth` and `outerHeight`: a headless browser has no window around the page; a person's has a tab strip and
 *   a toolbar (`WINDOW_FRAME`).
 * - The permission watch (PP-376) as wrappers of the browser's own methods, its notes kept out of the page's reach
 *   and told on a DOM event of a random name (`channel`), only to Pi's isolated world.
 * - Every function put in place reads as native code (toString, name, length, no prototype, not a constructor), also
 *   from another same-origin frame's realm (each frame's toString asks the frames around it, with the tab's `secret`),
 *   and an error thrown through one has the stack a native one has: no frame of this script.
 *
 * On the phone (PP-620, `phonePreloadConfig`: the WebView puts it in each frame at its document's start), two more parts:
 * - `window.chrome` as Chrome on Android has it (`loadTimes` and `csi`; no `app`, no `runtime`): the WebView has none.
 * - WebRTC without the device's addresses: host candidates as mDNS names (`<uuid>.local`), related addresses 0.0.0.0, on
 *   every surface a page reads its own candidates from, as Chrome does by itself; the WebView gives its LAN addresses.
 *
 * What it never does (the reference's mistakes, PP-617): `chrome.runtime` (a Chrome with no extension has none),
 * `Permissions.query` granting sensors with no data, `document.hasFocus()` always true, a colour depth of 30. Plugins,
 * `window.chrome` and the notification permission are left as a machine's Chrome has them: a current Chrome's headless
 * mode has them as a person's does (measured, Chrome 157). The phone's WebView has no plugins, as Chrome on Android.
 *
 * Undone where the browser has it as it is: the user agent and Client Hints of the phone are the WebView's own settings
 * (PiBrowser.java), not the preload's.
 *
 * Nothing of pi-phone is left in the page's world: no global, no `__pi` name, no source address, no `Runtime.evaluate`
 * in a stack. Pi reads and acts from an isolated world (`BrowserPage`, `READ_WORLD_NAME`), which the page cannot see.
 */
import { readFileSync } from "node:fs";
import type { BrowserFacts } from "./identity.ts";

/** The page's part, without its comments: nothing in it names pi-phone. */
const PAGE = readFileSync(new URL("./preload-page.js", import.meta.url), "utf8")
    .replace(/^\s*\/\/.*\n/gm, "")
    .trim();

/** The GPU a computer without one reads as (Chrome's ANGLE strings of a common integrated GPU), by Client Hints' platform. */
export const WEBGL_BY_PLATFORM: Record<string, { vendor: string; renderer: string }> = {
    Linux: { vendor: "Google Inc. (Intel)", renderer: "ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6)" },
    "Chrome OS": { vendor: "Google Inc. (Intel)", renderer: "ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL ES 3.2)" },
    Windows: { vendor: "Google Inc. (Intel)", renderer: "ANGLE (Intel, Intel(R) UHD Graphics 630 (0x00003E9B) Direct3D11 vs_5_0 ps_5_0, D3D11)" },
    macOS: { vendor: "Google Inc. (Apple)", renderer: "ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)" },
};

/** The window around a desktop page: Chrome's tab strip and toolbar, in CSS pixels. */
export const WINDOW_FRAME = { height: 87 } as const;

/** The preload's settings: each part on only where it is needed. */
export type PreloadConfig = {
    webdriver: boolean;
    webgl: { vendor: string; renderer: string } | null;
    outer: { height: number } | null;
    /** The permission watch's channel: a DOM event name only pi-phone knows (`newChannel`); none for no watch. */
    channel: string | null;
    /**
     * The tab's secret (`newChannel`): a frame's preload asks the frames around it for their toString's lookup with it,
     * so their functions read as native from its realm too.
     */
    secret: string;
    /** `window.chrome` as Chrome on Android has it, where the browser has none (the phone's WebView, PP-620). */
    chrome: boolean;
    /** WebRTC's host candidates as mDNS names, where the browser gives its addresses (the phone's WebView, PP-620). */
    webrtc: boolean;
};

/** A channel name: letters only, random, a new one for each tab. */
export function newChannel(): string {
    return `x${crypto.randomUUID().replace(/-/g, "")}`;
}

/** The preload's settings for a browser as `probeBrowser` measured it. */
export function preloadConfig(facts: BrowserFacts, channel: string | null, secret: string): PreloadConfig {
    const software = facts.webgl !== null && /SwiftShader|llvmpipe|softpipe|Basic Render Driver/i.test(facts.webgl.renderer);
    const webgl = WEBGL_BY_PLATFORM[facts.platformName];

    if (software && webgl === undefined) {
        throw new Error(`The browser draws WebGL in software on "${facts.platformName}", which Pi's browser has no GPU to name for.`);
    }

    return {
        webdriver: facts.webdriver,
        webgl: software ? webgl! : null,
        outer: facts.outer.height - facts.inner.height < 20 ? { ...WINDOW_FRAME } : null,
        channel,
        secret,
        // Chrome has both by itself: window.chrome, and mDNS names for its host candidates.
        chrome: false,
        webrtc: false,
    };
}

/**
 * The preload's settings for the phone's WebView (PP-620): no webdriver, a real GPU and a real screen to keep, so only
 * what a WebView lacks against Chrome on Android (`window.chrome`) and its WebRTC addresses; and the permission watch.
 */
export function phonePreloadConfig(channel: string, secret: string): PreloadConfig {
    return { webdriver: false, webgl: null, outer: null, channel, secret, chrome: true, webrtc: true };
}

/** The preload's source for `Page.addScriptToEvaluateOnNewDocument`: one expression, no name it leaves behind. */
export function preloadSource(config: PreloadConfig): string {
    return `${PAGE}(${JSON.stringify(config)});`;
}

/** The preload for a browser's own workers (`coverWorkers`): no permission watch there. */
export function workerPreload(facts: BrowserFacts): string {
    return preloadSource(preloadConfig(facts, null, newChannel()));
}

/** Ask a frame's preload for the permissions asked there since (run in Pi's isolated world of that frame). */
export function permissionsRead(channel: string): string {
    return `(() => { let got = ''; const take = (event) => { got = String(event.detail || ''); };
  addEventListener(${JSON.stringify(`${channel}-answer`)}, take, { once: true });
  dispatchEvent(new CustomEvent(${JSON.stringify(channel)}));
  removeEventListener(${JSON.stringify(`${channel}-answer`)}, take);
  return got === '' ? [] : got.split('\\n').map((line) => { const at = line.indexOf(' '); return { name: line.slice(0, at), origin: line.slice(at + 1) }; }); })()`;
}
