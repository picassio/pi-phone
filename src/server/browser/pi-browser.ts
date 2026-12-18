/**
 * Pi's browser: the tabs Pi reads and acts on (`page.ts`), that people watch live (the Browser panel's frames) and can
 * take over. Tabs come from an engine: on the phone, WebViews of the app's own that its service makes for Pi
 * (`PiBrowser.java`), reached over the WebView's DevTools socket; elsewhere (tests, a computer), a headless Chrome.
 * Pi's actions run one at a time, on the tab in front; frames flow only while someone watches.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { PhoneRequests } from "../phone-requests.ts";
import { Cdp } from "./cdp.ts";
import {
    BrowserPage,
    cardHideTargets,
    chordOf,
    type ClickKind,
    type TextSelection,
    type Element,
    type Observed,
    type PictureClip,
    type PictureOptions,
    describe,
    elementsOf,
    FRAME_SPAN,
    FULL_PAGE_MAX,
    type PermissionName,
    SHORT_VALUE_NOTE,
    shortCardValueShowing,
    StalePage,
    type StealthOptions,
} from "./page.ts";
import { BASE_FLAGS, HEADLESS_STEALTH_FLAGS, withStealth } from "./stealth/flags.ts";
import { type BrowserFacts, desktopIdentity, familyOf, probeEndpoint } from "./stealth/identity.ts";
import { newChannel, phonePreloadConfig, preloadSource, workerPreload } from "./stealth/preload.ts";
import { coverWorkers } from "./stealth/workers.ts";
import { NETWORK_IDLE_MS, NETWORK_OFF, NETWORK_RING, type NetworkEntry, type NetworkQuery, NetworkRecorder, entryWords, networkTable, pick, sizeWords } from "./network-recorder.ts";
import { type Mark, type MarkArea, markUp } from "../markup.ts";
import { layoutCheck, type LayoutReport, parseLayout } from "../layout-check.ts";

/** A mark on a page's picture (PP-119): on a control by its number, on a text shown, or on an area of the view (CSS pixels). */
export type PageMark = Omit<Mark, "area"> & { index?: number; text?: string; area?: MarkArea };
import { type Decider, type RunResult, runGoal } from "./run.ts";
import { type Approve, riskOf, RiskyRefused, riskWords, type Submit } from "../risky.ts";

/** The page's size in CSS pixels: a phone's, as the WebView is a phone's browser. */
export const VIEWPORT = { width: 412, height: 860, mobile: true };
/** Where the page's focus is: whether it takes text, and whether it is a password field (inside open shadow roots too). */
const FOCUS_SCRIPT = `(() => {
  let e = document.activeElement;
  while (e && e.shadowRoot && e.shadowRoot.activeElement) e = e.shadowRoot.activeElement;
  if (!e || e === document.body) return { editable: false, password: false };
  const tag = e.tagName.toLowerCase();
  const type = (e.getAttribute('type') || 'text').toLowerCase();
  const fields = ['text', 'password', 'email', 'search', 'tel', 'url', 'number'];
  const editable = e.isContentEditable || tag === 'textarea' || (tag === 'input' && fields.includes(type));
  return { editable, password: tag === 'input' && type === 'password' };
})()`;

/** The two sizes a session's browser lays pages out at (PP-15). */
export const SIZES = { phone: VIEWPORT, desktop: { width: 1280, height: 800, mobile: false } } as const;
export type BrowserSize = keyof typeof SIZES;

/**
 * The size a place's browser lays pages out at until a session picks one (PP-628): the phone's is Phone; a computer's
 * (`machine:<id>`, a Chrome attached there `attach:<id>:<port>`) is Desktop, as a computer's Chrome is (a 412-pixel
 * desktop Chrome is a sign in itself, and sites squeeze their desktop pages into it).
 */
export function defaultSize(place: string): BrowserSize {
    return place === "phone" ? "phone" : "desktop";
}
/** Tabs open at once, at most (each is a WebView on the phone). */
export const MAX_TABS = 6;

/**
 * What Pi's browser does when a page asks for a permission (the location, the camera, the microphone, notifications,
 * reading the clipboard): `browser.permissions` (PP-376). deny: denied, and Pi is told (it may ask the owner with
 * browser_permission); ask: denied for now, and the owner answers a card to allow it for that site.
 */
export type PermissionMode = "deny" | "ask";
export const PERMISSION_MODES: readonly PermissionMode[] = ["deny", "ask"];

/** A permission in Pi's words. */
export const PERMISSION_WORDS: Record<PermissionName, string> = {
    geolocation: "your location",
    camera: "the camera",
    microphone: "the microphone",
    notifications: "to show notifications",
    clipboard: "to read the clipboard",
};

/** What Pi's browser on the phone does when a page opens a window (window.open, a link to a new window): `browser.popups` (PP-249). */
export type PopupMode = "allow" | "ask" | "off";
export const POPUP_MODES: readonly PopupMode[] = ["allow", "ask", "off"];
/** How long an answer waits for a window the page asked for (`Page.windowOpen`) to open, or the phone to ask about it. */
const WINDOW_WAIT_MS = 3000;
/** How long browser_run waits after a click for the page to settle, and how long without a change counts (PP-457). */
const RUN_SETTLE_MS = 3000;
const RUN_QUIET_MS = 300;
/** How long `browser_select` waits for the options of a list a page draws after opening it (PP-448). */
const OPTIONS_WAIT_MS = 3000;

/**
 * A window a page asks to open, before it opens (the phone's WebView asks the app first, PP-249): the tab whose page
 * asked, the id its tab will have, and whether a click opened it. `open` makes its tab, laid out at `size`, and gives it
 * to the page (window.opener and postMessage work); `refuse` gives the page none, and its window closes.
 */
export type WindowAsk = {
    opener: string;
    tab: string;
    gesture: boolean;
    open(size: { width: number; height: number }): Promise<void>;
    refuse(): Promise<void>;
};

/** Where an engine's browser saves downloads, on its computer, and how a saved one is taken (`BrowserEngine.downloads`). */
export type EngineDownloads = { dir(): Promise<string>; take(path: string): Promise<Uint8Array>; drop(path: string): Promise<void> };

/** The biggest download Pi's browser keeps (PP-376): a bigger one is cancelled, and Pi is told. */
export const DOWNLOAD_MAX = 25 * 1024 * 1024;
/** How long an answer waits for a download the page began to finish; one still going is named by a later answer. */
const DOWNLOAD_WAIT_MS = 60_000;

/** A download's name as a file name: the page's, without folders or odd characters; "download" when it gave none. */
export function downloadName(suggested: string): string {
    const name = (suggested.split(/[/\\]/).pop() ?? "")
        .replace(/[\p{C}<>:"|?*]/gu, "_")
        .replace(/^\.+/, "")
        .trim()
        .slice(-120);

    return name === "" ? "download" : name;
}

/** Where Pi's tabs come from. */
export interface BrowserEngine {
    /** What it is, for messages ("the phone's browser"). */
    readonly label: string;
    /** Whether pages open tabs of their own (window.open, a link to a new window): Chrome's and the phone's WebView's do. */
    readonly popups: boolean;
    /**
     * Whether a window a page opens waits for Pi's browser to open it (`watchWindows`): the phone's WebView asks the app
     * first, so `browser.popups` decides (PP-249). Chrome opens a window a click opens, and blocks one without.
     */
    readonly asksWindows: boolean;
    /**
     * The windows its pages ask to open, while `asksWindows`: `asked` takes one that is its own (true) or leaves it
     * (false); one nobody takes is refused. Returns how to stop.
     */
    watchWindows(asked: (ask: WindowAsk) => boolean): () => void;
    /** Whether it may open local addresses: a machine's own Chrome may (its dev servers); the phone's WebView never. */
    readonly local: boolean;
    /** Whether its pages present themselves as a phone's (a desktop Chrome does; the phone's WebView is one). */
    readonly actAsPhone: boolean;
    /**
     * Whether a page's frames of other sites run in processes of their own, attached to be read (PP-376): a Chrome's do;
     * the phone's WebView keeps every frame in the page's process, where the page's frame tree has them.
     */
    readonly oopif?: boolean;
    /**
     * Whether it takes a picture of the whole page, past the view (PP-376: DevTools' `captureBeyondViewport`): a Chrome's
     * does; the phone's pictures come from its display, a view at a time.
     */
    readonly wholePage?: boolean;
    /**
     * Whether it answers a site's permissions as Pi's browser says (PP-376: `Browser.setPermission`): a Chrome's does; the
     * phone's WebView denies them all, and none can be allowed there.
     */
    readonly grantsPermissions?: boolean;
    /**
     * Where its browser saves what pages download (PP-376), each file named by its download's id, and how a file is taken
     * from there (read, then removed). None where downloads are not kept: the phone's WebView hands them to no one, and a
     * browser Pi attached to saves them as it does itself.
     */
    readonly downloads?: EngineDownloads | undefined;
    /**
     * Whether a tab's view keeps the size it was opened at (the phone's WebView, on a display of that size, which draws its
     * pictures at it): a new size then reopens each tab at its address. Chrome lays a tab out at any size.
     */
    readonly reopensToResize: boolean;
    /**
     * Where its window shows, when it has one someone may use there (a machine's Chrome in window mode, a browser Pi
     * attached to): that machine's name; undefined for a headless one or the phone's (PP-274).
     */
    readonly visibleOn?: string | undefined;
    /**
     * Stealth for its pages (PP-619, the setting `browser.stealth`): what its browser shows a page by itself and the
     * family it presents as, read once per browser start; undefined when it is off, or for a browser pi-phone did not
     * start (a person's own Chrome Pi attached to: their identity is theirs). The phone's WebView (PP-620): `tab`'s own,
     * as the app made it (with stealth or not, as the setting was then).
     * `on` (PP-665, `browser.sessionStealth`): the stealth of the session whose page it is, which comes before the
     * setting for all; undefined, the setting for all. It reaches what is set per page (identity, preload, reads in a
     * world of their own, a hand's input); what Chrome started with (its flags, its workers' cover) stays as it started.
     */
    stealth?(tab: string, on?: boolean): Promise<StealthOptions | undefined>;
    /**
     * A person's own browser (one Pi attached to that pi-phone did not start, PP-619): its pages keep their window's
     * size, user agent, platform, touch and focus as they are (no emulation of any), and `resize` is refused.
     */
    readonly keepsWindow?: boolean;
    /** Pi's tabs there now (kept from before the server restarted, or opened by pages), by id, oldest first. */
    tabs(): Promise<string[]>;
    /**
     * Make a new tab, laid out at `size` (CSS pixels; the phone's by default): its id. `stealth` (PP-665): the session's,
     * for an engine that makes a tab with stealth or without (the phone's WebView); undefined, the setting for all.
     */
    newTab(size?: { width: number; height: number }, options?: { stealth?: boolean }): Promise<string>;
    /** Connect to a tab. */
    connect(id: string): Promise<Cdp>;
    closeTab(id: string): Promise<void>;
    /** Close every tab (and the browser). */
    close(): Promise<void>;
    /** The tab's page as a PDF, as printing it would make. */
    pdf(id: string, page: BrowserPage): Promise<Buffer>;
    /** What is in view in the tab now, as a JPEG (base64), or a PNG; or a part of it. */
    picture(id: string, page: BrowserPage, quality: number, timeoutMs?: number, options?: PictureOptions): Promise<string>;
    /** Put a file where the browser can read it, for an upload: its path there. */
    stage(name: string, bytes: Uint8Array): Promise<string>;
}

const request = (options: http.RequestOptions): Promise<string> =>
    new Promise((resolve, reject) => {
        const sent = http.request({ method: "GET", headers: { host: "localhost" }, timeout: 5000, ...options }, (response) => {
            let body = "";

            response.on("data", (chunk: Buffer) => (body += chunk.toString()));
            response.on("end", () => resolve(body));
        });

        sent.on("error", reject);
        sent.on("timeout", () => sent.destroy(new Error("The browser did not answer in time.")));
        sent.end();
    });

const getJson = async (options: http.RequestOptions): Promise<unknown> => {
    const body = await request(options);

    try {
        return JSON.parse(body);
    } catch {
        throw new Error(`The browser answered ${options.path} with no JSON.`);
    }
};

/** Files for uploads, in this device's temporary folder (the phone's WebView and a local Chrome read them there). */
const UPLOADS = join(tmpdir(), "pi-browser-uploads");

/** Write a file for an upload, and remove ones a day old (the page reads a file when it sends it, not when it is chosen). */
export function stageLocally(name: string, bytes: Uint8Array): string {
    mkdirSync(UPLOADS, { recursive: true });

    for (const each of readdirSync(UPLOADS)) {
        const path = join(UPLOADS, each);

        if (Date.now() - statSync(path).mtimeMs > 86_400_000) {
            rmSync(path, { recursive: true, force: true });
        }
    }

    const folder = join(UPLOADS, crypto.randomUUID());
    const path = join(folder, basename(name));

    mkdirSync(folder);
    writeFileSync(path, bytes);

    return path;
}

/**
 * On the phone: the app's service makes a WebView per tab; their DevTools socket is the app's
 * (`\0webview_devtools_remote_<pid>`). A tab's id is the marker its WebView first loaded (`about:blank#<marker>`).
 *
 * With stealth (`browser.stealth`, PP-620), each tab the app makes is Chrome on Android: the app sets its user agent and
 * Client Hints from the WebView's own and the device's (PiBrowser.java), sends no X-Requested-With where the WebView
 * can leave it out (on 158 it cannot: it carries `com.android.chrome`, PiApplication.java), and puts the preload
 * this side builds (`phonePreloadConfig`: `window.chrome`, WebRTC without the device's addresses, the permission watch)
 * in each frame at its document's start. The tab keeps how it was made; its page reads and acts as `DeviceStealth` says.
 */
export class PhoneEngine implements BrowserEngine {
    readonly label = "the phone's browser";
    readonly popups = true;
    readonly asksWindows = true;
    readonly local = false;
    readonly actAsPhone = false;
    readonly reopensToResize = true;
    readonly #requests: PhoneRequests;
    readonly #popups: () => PopupMode;
    #pid = 0;
    /** Each tab's address as the phone last said (a tab kept from before has moved on from its marker). */
    readonly #urls = new Map<string, string>();
    /** The DevTools target each connected tab is, so two tabs at one address are told apart. */
    readonly #targets = new Map<string, string>();
    /** A window's tab, until it is connected: the tab whose page opened it, by which its target is found (PP-249). */
    readonly #openers = new Map<string, string>();
    readonly #windowWatchers = new Set<(ask: WindowAsk) => boolean>();
    /** The setting `browser.stealth` now (PP-620): a tab made while it is on is made with stealth. */
    readonly #stealthOn: () => boolean;
    /** The tabs made with stealth: the permission watch's channel in each one's preload. */
    readonly #channels = new Map<string, string>();

    /**
     * `popups`: the setting `browser.popups` now; the phone's WebView is told it with each request that makes tabs.
     * `stealth`: the setting `browser.stealth` now; without it, no stealth.
     */
    constructor(requests: PhoneRequests, popups: () => PopupMode, stealth: () => boolean = () => false) {
        this.#requests = requests;
        this.#popups = popups;
        this.#stealthOn = stealth;
    }

    /**
     * What the app needs to make tab `marker` with stealth, when `on` (the session's, PP-665; else the setting for all):
     * the preload for each frame of it, and its channel, which the app keeps with the tab (a server that restarts finds
     * it again in `tabs`).
     */
    #stealthFor(marker: string, on: boolean = this.#stealthOn()): { stealth?: { preload: string; channel: string } } {
        if (!on) {
            return {};
        }

        const channel = newChannel();

        this.#channels.set(marker, channel);

        return { stealth: { preload: preloadSource(phonePreloadConfig(channel, newChannel())), channel } };
    }

    /** `tab`'s as it was made (PP-665: with its session's stealth then); a WebView keeps it, whatever `_on` says now. */
    async stealth(tab: string, _on?: boolean): Promise<StealthOptions | undefined> {
        const channel = this.#channels.get(tab);

        if (channel === undefined) {
            return undefined;
        }

        return {
            device: {
                channel,
                dialogs: {
                    accept: async (accept) => {
                        await this.#requests.request({ op: "dialogs", marker: tab, accept });
                    },
                    take: async () => {
                        const shown = (await this.#requests.request({ op: "dialogs", marker: tab })).shown;

                        if (!Array.isArray(shown)) {
                            throw new Error("The phone did not say which dialogs the page showed.");
                        }

                        return (shown as { text?: unknown; accepted?: unknown }[]).map((each) => ({ text: String(each.text ?? ""), accepted: each.accepted === true }));
                    },
                },
            },
        };
    }

    watchWindows(asked: (ask: WindowAsk) => boolean): () => void {
        this.#windowWatchers.add(asked);

        return () => this.#windowWatchers.delete(asked);
    }

    /**
     * The phone says a page asks to open a window (`POST /api/phone/browser-window`): for the browser whose tab asked,
     * which opens it or not (the setting, the person's card). One no browser takes is refused.
     */
    windowAsked({ opener, tab, gesture }: { opener: string; tab: string; gesture: boolean }): void {
        const ask: WindowAsk = {
            opener,
            tab,
            gesture,
            open: async (size) => {
                // A window is made as its opener was (PP-665): the session's stealth, not the setting for all.
                this.#socket(await this.#requests.request({ op: "window", marker: tab, open: true, width: size.width, height: size.height, ...this.#stealthFor(tab, this.#channels.has(opener)) }));
                this.#openers.set(tab, opener);
            },
            refuse: async () => {
                await this.#requests.request({ op: "window", marker: tab, open: false });
            },
        };

        for (const watcher of this.#windowWatchers) {
            if (watcher(ask)) {
                return;
            }
        }

        void ask.refuse().catch(() => {});
    }

    /** The setting `browser.popups` changed: the phone's WebView is told now, for the tabs it has. */
    async popupsChanged(): Promise<void> {
        if (this.#requests.present()) {
            await this.#requests.request({ op: "popups", popups: this.#popups() });
        }
    }

    #socket(answer: Record<string, unknown>): string {
        const pid = Number(answer.pid);

        if (!Number.isInteger(pid) || pid <= 0) {
            throw new Error("The phone did not say which process its browser is in.");
        }

        this.#pid = pid;

        return `\0webview_devtools_remote_${pid}`;
    }

    async tabs(): Promise<string[]> {
        const answer = await this.#requests.request({ op: "tabs", popups: this.#popups() });
        const tabs = (answer.tabs ?? []) as { marker: string; url: string; channel?: string }[];

        this.#socket(answer);

        for (const tab of tabs) {
            this.#urls.set(tab.marker, tab.url);

            // A tab made with stealth before the server restarted: its channel, as the app kept it.
            if (typeof tab.channel === "string" && tab.channel !== "") {
                this.#channels.set(tab.marker, tab.channel);
            }
        }

        return tabs.map((tab) => tab.marker);
    }

    async newTab(size: { width: number; height: number } = VIEWPORT, options: { stealth?: boolean } = {}): Promise<string> {
        const marker = `pi-browser-${crypto.randomUUID()}`;

        this.#socket(await this.#requests.request({ op: "open", marker, width: size.width, height: size.height, popups: this.#popups(), ...this.#stealthFor(marker, options.stealth) }));
        this.#urls.set(marker, `about:blank#${marker}`);

        return marker;
    }

    async connect(id: string): Promise<Cdp> {
        const socket = `\0webview_devtools_remote_${this.#pid}`;
        const until = Date.now() + 10_000;
        const opener = this.#openers.get(id);

        if (opener !== undefined) {
            return this.#connectWindow(id, opener, socket, until);
        }

        // A new tab shows in the DevTools list once it loaded `about:blank#<marker>`; one kept from before, at its address.
        while (Date.now() < until) {
            const targets = (await getJson({ socketPath: socket, path: "/json/list" })) as { id: string; url: string }[];
            const taken = new Set([...this.#targets].filter(([tab]) => tab !== id).map(([, target]) => target));
            const url = this.#urls.get(id);
            const target = targets.find((each) => !taken.has(each.id) && (each.url.includes(id) || (url !== undefined && url !== "" && each.url === url)));

            if (target !== undefined) {
                this.#targets.set(id, target.id);

                return Cdp.connect({ socket, path: `/devtools/page/${target.id}` });
            }

            await new Promise((resolve) => setTimeout(resolve, 200));
        }

        throw new Error("The phone made the tab, but its page did not show up to connect to.");
    }

    /**
     * A window's tab: its page loads what the page that opened it asked, not a marker, so its target is the one DevTools
     * says that page opened (`openerId`), not yet connected. Asked over a connection of its own to the opener's target.
     */
    async #connectWindow(id: string, opener: string, socket: string, until: number): Promise<Cdp> {
        const openerTarget = this.#targets.get(opener);

        if (openerTarget === undefined) {
            throw new Error("The page that opened the window is not connected.");
        }

        const asking = await Cdp.connect({ socket, path: `/devtools/page/${openerTarget}` });

        try {
            while (Date.now() < until) {
                const { targetInfos } = await asking.send<{ targetInfos: { targetId: string; type: string; openerId?: string }[] }>("Target.getTargets");
                const taken = new Set(this.#targets.values());
                const target = targetInfos.find((each) => each.type === "page" && each.openerId === openerTarget && !taken.has(each.targetId));

                if (target !== undefined) {
                    this.#targets.set(id, target.targetId);
                    this.#openers.delete(id);

                    return await Cdp.connect({ socket, path: `/devtools/page/${target.targetId}` });
                }

                await new Promise((resolve) => setTimeout(resolve, 200));
            }
        } finally {
            asking.close();
        }

        throw new Error("The phone opened the window, but its page did not show up to connect to.");
    }

    async closeTab(id: string): Promise<void> {
        this.#targets.delete(id);
        this.#urls.delete(id);
        this.#openers.delete(id);
        this.#channels.delete(id);
        await this.#requests.request({ op: "close", marker: id });
    }

    async close(): Promise<void> {
        this.#targets.clear();
        this.#urls.clear();
        this.#openers.clear();
        this.#channels.clear();
        await this.#requests.request({ op: "close" }).catch(() => {});
    }

    /** The WebView prints it (Android's print to PDF, without the dialog): DevTools there has no printToPDF. */
    async pdf(id: string): Promise<Buffer> {
        const path = join(tmpdir(), `pi-browser-${crypto.randomUUID()}.pdf`);

        try {
            await this.#requests.request({ op: "pdf", marker: id, path }, 90_000);

            return readFileSync(path);
        } finally {
            rmSync(path, { force: true });
        }
    }

    /**
     * From the frames of the tab's own display (PiBrowser.java's `shot`): DevTools' capture of the phone's WebView hangs on
     * every other call (PP-114).
     */
    async picture(id: string, _page: BrowserPage, quality: number, timeoutMs = 30_000, { png = false, clip }: PictureOptions = {}): Promise<string> {
        const answer = await this.#requests.request({ op: "shot", marker: id, quality, png, ...(clip === undefined ? {} : { clip }) }, timeoutMs);

        if (typeof answer.jpeg !== "string" || answer.jpeg === "") {
            throw new Error("The phone answered no picture of the page.");
        }

        return answer.jpeg;
    }

    async stage(name: string, bytes: Uint8Array): Promise<string> {
        return stageLocally(name, bytes);
    }
}

/**
 * The DevTools port a Chrome wrote in its profile, once it is all there: Chrome makes the file, then writes it, and a
 * read in between finds it empty (25 cold starts on devbox-01: 167 empty reads). An empty first line was port 0,
 * which Node's http sends to port 80 (Build APK #347: "The browser answered /json/new?about:blank with no JSON",
 * Caddy's empty 308 on the devbox). Undefined until the first line is a whole port and its newline has come.
 */
export function activePort(file: string): number | undefined {
    let text: string;

    try {
        text = readFileSync(file, "utf8");
    } catch {
        return undefined;
    }

    const port = Number(/^(\d+)\r?\n/.exec(text)?.[1]);

    return Number.isInteger(port) && port > 0 && port <= 65535 ? port : undefined;
}

/**
 * A Chrome and its helpers (renderers, the GPU and network services: its process group, as it starts in a group of its
 * own) get `signal`; whether any of them was still there.
 */
function signalGroup(child: ChildProcess, signal: NodeJS.Signals | 0): boolean {
    if (child.pid === undefined) {
        return false;
    }

    try {
        process.kill(GROUPS ? -child.pid : child.pid, signal);

        return true;
    } catch {
        return false;
    }
}

/** Chrome starts in a process group of its own where there are groups (not on Windows). */
const GROUPS = process.platform !== "win32";

/** The Chromes this process started and has not seen end: killed when it exits, so none is left behind. */
const started = new Set<ChildProcess>();
let killsAtExit = false;

/**
 * Let a Chrome not keep this process alive, and end it with this process: a test that fails before it closes its
 * engine, or a server that stops, leaves no Chrome running and no run hanging on one (Build APK #347: npm test waited
 * 28 minutes on the Chrome of a failed test).
 */
function keepUntilExit(child: ChildProcess): void {
    if (!killsAtExit) {
        killsAtExit = true;
        process.once("exit", () => {
            for (const each of started) {
                signalGroup(each, "SIGKILL");
            }
        });
    }

    started.add(child);
    child.once("exit", () => started.delete(child));
    child.unref();
}

/**
 * A headless Chrome of its own (tests, a computer, the server edition): launched on first use, with a profile that goes
 * with it, or one kept in `profile` (the server edition's, in its home: sign-ins stay across restarts).
 */
export class ChromeEngine implements BrowserEngine {
    readonly label = "Chrome";
    readonly popups = true;
    readonly asksWindows = false;
    readonly local = false;
    readonly actAsPhone = true;
    readonly oopif = true;
    readonly wholePage = true;
    readonly grantsPermissions = true;
    readonly reopensToResize: boolean = false;
    readonly #binary: string;
    readonly #flags: string[];
    readonly #kept: string | undefined;
    #child: ChildProcess | undefined;
    #profile: string | undefined;
    #port: number | undefined;
    /** Where its downloads go, made on first use, removed with the browser. */
    #downloadDir: string | undefined;
    readonly downloads: EngineDownloads = {
        dir: async () => (this.#downloadDir ??= mkdtempSync(join(tmpdir(), "pi-browser-downloads-"))),
        take: async (path) => {
            const bytes = readFileSync(path);

            rmSync(path, { force: true });

            return bytes;
        },
        drop: async (path) => rmSync(path, { force: true }),
    };

    /** The setting `browser.stealth` (PP-619), when this engine takes it; and what its Chrome shows a page, read at its start. */
    readonly #stealthOn: (() => boolean) | undefined;
    #facts: BrowserFacts | undefined;
    #starting: Promise<number> | undefined;
    /** The browser's own connection, while it runs (stealth's worker cover); and whether it started with stealth. */
    #cover: Cdp | undefined;
    #startedStealthy = false;
    readonly #log: ((line: string) => void) | undefined;

    /**
     * `flags`: more of Chrome's command line (a test maps a name to its local server: `--host-resolver-rules`).
     * `stealth`: the setting `browser.stealth` now (PP-619); Chrome starts with its flags when it is on then, and what it
     * shows a page is read at each start. Without it, no stealth. `log`: what stealth could not read (its pages then go
     * without stealth's identity, and work).
     */
    constructor(binary: string, flags: string[] = [], { profile, stealth, log }: { profile?: string; stealth?: () => boolean; log?: (line: string) => void } = {}) {
        this.#binary = binary;
        this.#flags = flags;
        this.#kept = profile;
        this.#stealthOn = stealth;
        this.#log = log;
        withStealth(flags, false);
    }

    /** Chrome asks about no window: it opens one a click opens, and blocks one without. */
    watchWindows(): () => void {
        return () => {};
    }

    /**
     * `on`: the session's (PP-665), before the setting. What Chrome shows a page is read at each start whenever the
     * engine takes the setting, on or off, so a session with stealth on Chrome started without it gets its pages' part.
     */
    async stealth(_tab?: string, on?: boolean): Promise<StealthOptions | undefined> {
        if (this.#stealthOn === undefined || (on ?? this.#stealthOn()) !== true) {
            return undefined;
        }

        await this.#start();

        return this.#facts === undefined ? undefined : { facts: this.#facts, family: familyOf(this.#binary) };
    }

    /** Chrome's port: started (and, with stealth's setting, read) first, once at a time. */
    async #start(): Promise<number> {
        if (this.#starting === undefined && this.#child !== undefined && this.#child.exitCode === null && this.#port !== undefined) {
            return this.#port;
        }

        this.#starting ??= (async () => {
            const fresh = this.#cover === undefined || this.#cover.closed;
            let port = await this.#launch();
            const endpoint = async (at: number) =>
                `ws://127.0.0.1:${at}${new URL(String(((await getJson({ host: "127.0.0.1", port: at, path: "/json/version", headers: { host: `127.0.0.1:${at}` } })) as { webSocketDebuggerUrl?: string }).webSocketDebuggerUrl)).pathname}`;

            // A Chrome just started: what it shows a page, read before anything lists its tabs. With stealth, it starts
            // again with the user agent it would have with a window (`--user-agent`, for its service and shared workers;
            // read before, as the flag blanks Client Hints' high-entropy values), and its own workers are covered
            // (`coverWorkers`) while it runs.
            // None of it stops the browser (Build #580): one that cannot be read works on without stealth's identity.
            if (this.#stealthOn !== undefined && fresh) {
                const facts = await probeEndpoint(await endpoint(port)).catch((error: unknown) => {
                    this.#log?.(`browser: stealth could not read what Chrome shows a page, so its pages go without stealth's identity: ${error instanceof Error ? error.message : String(error)}`);

                    return undefined;
                });

                this.#facts = facts;

                if (this.#startedStealthy && facts !== undefined) {
                    const identity = desktopIdentity(facts, familyOf(this.#binary));

                    await this.close();
                    port = await this.#launch(identity.userAgent);
                    this.#cover = await Cdp.connect({ url: await endpoint(port) });
                    await coverWorkers(this.#cover, identity, workerPreload(facts)).catch((error: unknown) =>
                        this.#log?.(`browser: its service and shared workers are not covered by stealth: ${error instanceof Error ? error.message : String(error)}`),
                    );
                } else {
                    this.#cover = await Cdp.connect({ url: await endpoint(port) });
                }
            }

            return port;
        })().finally(() => {
            this.#starting = undefined;
        });

        return this.#starting;
    }

    /**
     * Chrome's command line: headless, its DevTools on a port of its own, its profile; with stealth (the setting now), its
     * flags (`withStealth`) and the GPU it has (no `--disable-gpu`, which makes WebGL software). Without stealth, WebGL in
     * software asked for (`--enable-unsafe-swiftshader`): from Chrome 159 on `--disable-gpu` alone left a page no WebGL
     * at all (getContext('webgl') null, PP-662), where 158 fell back to SwiftShader by itself.
     */
    #arguments(profile: string, agent: string | undefined): string[] {
        const stealthy = this.#stealthOn?.() === true;

        this.#startedStealthy = stealthy;

        return [
            "--headless=new",
            "--remote-debugging-port=0",
            `--user-data-dir=${profile}`,
            ...(stealthy ? [] : ["--disable-gpu", "--enable-unsafe-swiftshader"]),
            ...withStealth([...BASE_FLAGS, ...this.#flags], stealthy),
            // Its screen for every frame, not only the page's (PP-630).
            ...(stealthy ? HEADLESS_STEALTH_FLAGS : []),
            ...(stealthy && agent !== undefined ? [`--user-agent=${agent}`] : []),
            "about:blank",
        ];
    }

    async #launch(agent?: string): Promise<number> {
        if (this.#child !== undefined && this.#child.exitCode === null && this.#port !== undefined) {
            return this.#port;
        }

        if (this.#kept !== undefined) {
            mkdirSync(this.#kept, { recursive: true, mode: 0o700 });
            // The port of a Chrome that ran before is not this one's.
            rmSync(join(this.#kept, "DevToolsActivePort"), { force: true });
        }

        this.#profile = this.#kept ?? mkdtempSync(join(tmpdir(), "pi-browser-"));
        this.#port = undefined;
        this.#child = spawn(
            this.#binary,
            this.#arguments(this.#profile, agent),
            // A group of its own, so close() can wait for its helpers too: they write the profile's cache after the
            // browser process has gone (PP-329: ENOTEMPTY on Default/Cache, and the test file never exited).
            { stdio: "ignore", detached: GROUPS },
        );
        keepUntilExit(this.#child);

        // A cold start on a busy computer (CI) can take a while.
        const until = Date.now() + 45_000;

        while (Date.now() < until && this.#port === undefined) {
            this.#port = activePort(join(this.#profile, "DevToolsActivePort"));

            if (this.#port === undefined) {
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
        }

        if (this.#port === undefined) {
            throw new Error(`Chrome (${this.#binary}) did not start.`);
        }

        const port = this.#port;

        // Chrome writes its port once it listens, while it may still be starting: on a busy computer its first answer
        // came 7.6 s after the port, past a request's 5 s (PP-429, 2 cores at 10%). It has started once it answers.
        for (;;) {
            try {
                await getJson({ host: "127.0.0.1", port, path: "/json/version", headers: { host: `127.0.0.1:${port}` } });

                return port;
            } catch (error) {
                if (Date.now() >= until) {
                    throw new Error(`Chrome (${this.#binary}) did not answer within 45 seconds of starting: ${error instanceof Error ? error.message : String(error)}`);
                }

                await new Promise((resolve) => setTimeout(resolve, 100));
            }
        }
    }

    async #list(): Promise<{ id: string; type: string }[]> {
        const port = await this.#start();

        return (await getJson({ host: "127.0.0.1", port, path: "/json/list", headers: { host: `127.0.0.1:${port}` } })) as { id: string; type: string }[];
    }

    async tabs(): Promise<string[]> {
        // Chrome lists the newest first.
        return (await this.#list())
            .filter((each) => each.type === "page")
            .map((each) => each.id)
            .reverse();
    }

    async newTab(): Promise<string> {
        const port = await this.#start();
        const made = (await getJson({ method: "PUT", host: "127.0.0.1", port, path: "/json/new?about:blank", headers: { host: `127.0.0.1:${port}` } })) as { id: string };

        return made.id;
    }

    async connect(id: string): Promise<Cdp> {
        // Its own address, not the one Chrome writes in the list (built from the request's Host header).
        return Cdp.connect({ url: `ws://127.0.0.1:${await this.#start()}/devtools/page/${id}` });
    }

    async closeTab(id: string): Promise<void> {
        const port = await this.#start();

        await request({ host: "127.0.0.1", port, path: `/json/close/${id}`, headers: { host: `127.0.0.1:${port}` } });

        // Chrome closes it a moment later: until then it is still listed, and would be taken for a tab a page opened.
        const until = Date.now() + 5000;

        while (Date.now() < until && (await this.#list()).some((each) => each.id === id)) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
    }

    async close(): Promise<void> {
        const child = this.#child;

        this.#child = undefined;
        this.#port = undefined;
        this.#cover?.close();
        this.#cover = undefined;

        // Chrome and its helpers write to the profile until they have all gone: wait for them (5 s at most), then remove
        // the profile. Those that do not stop are killed: a Chrome left running keeps this process alive (a CI job hung
        // on it for 20 minutes).
        if (child !== undefined) {
            const alive = () => (GROUPS ? signalGroup(child, 0) : child.exitCode === null && child.signalCode === null);
            const until = async (ms: number) => {
                const end = Date.now() + ms;

                while (alive() && Date.now() < end) {
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
            };

            if (alive()) {
                signalGroup(child, "SIGTERM");
                await until(5000);
            }

            if (alive()) {
                signalGroup(child, "SIGKILL");
                await until(2000);
            }
        }

        if (this.#profile !== undefined && this.#profile !== this.#kept) {
            rmSync(this.#profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
            this.#profile = undefined;
        }

        if (this.#downloadDir !== undefined) {
            rmSync(this.#downloadDir, { recursive: true, force: true });
            this.#downloadDir = undefined;
        }
    }

    async pdf(_id: string, page: BrowserPage): Promise<Buffer> {
        const printed = await page.cdp.send<{ data: string }>("Page.printToPDF", { printBackground: true });

        return Buffer.from(printed.data, "base64");
    }

    picture(_id: string, page: BrowserPage, quality: number, timeoutMs?: number, options?: PictureOptions): Promise<string> {
        return page.screenshot(quality, timeoutMs, options);
    }

    async stage(name: string, bytes: Uint8Array): Promise<string> {
        return stageLocally(name, bytes);
    }
}

/** What the Browser panel shows: whether Pi's browser is open, its tabs, what Pi does, and who has it. */
export type BrowserState = {
    /** Which browser: `phone`, or `machine:<id>` for a machine's Chrome; and where that is, in words. */
    place: string;
    where: string;
    open: boolean;
    url: string;
    title: string;
    /** Every tab, oldest first, and which is in front (0-based). */
    tabs: { url: string; title: string }[];
    tab: number;
    /** What Pi is doing now ("Clicking [3] Search"), or null. */
    doing: string | null;
    /** The session that used it last. */
    session: number | null;
    /** A person took it over: Pi's actions wait until they hand it back. */
    takenOver: boolean;
    /**
     * The tab in front's view in CSS pixels, which the panel's frame takes the shape of and maps taps against: the size's
     * (`SIZES`), or a kept window's own (PP-627: an attached Chrome at 988 px wide).
     */
    viewport: { width: number; height: number };
    /** Phone or Desktop: the size its pages are laid out at. */
    size: BrowserSize;
    /**
     * Why the panel has no live picture of the page after several tries (a capture that does not come, a screencast
     * that sends nothing: PP-199), or null. The panel shows its last picture, or this with Retry; tries go on meanwhile.
     */
    pictureError: string | null;
    /**
     * Someone uses its window on the machine now (PP-274): input in its page that neither Pi nor the panel sent, a moment
     * ago. Only for a browser with a window there (`visibleOn`).
     */
    windowInUse: boolean;
    /** A browser Pi attached to (`browser_attach`), by its label; null for pi-phone's own. */
    attached: string | null;
    /** The network recorder is on (the setting `browser.network`, PP-635): the panel offers its Network view. Absent when off. */
    network?: true;
};

/** What the panel's Network view shows of the tab in front (PP-635): the same log browser_network reads. */
export type NetworkView = {
    recording: boolean;
    /** Why it is not recording, in words, when it is not. */
    note: string | null;
    url: string;
    entries: NetworkEntry[];
    /** Requests seen since it began, kept or not; the most kept; the memory the kept ones take. */
    seen: number;
    ring: number;
    bytes: number;
};

/** How long after the last outside input the panel says the window is in use on the machine. */
const IN_USE_MS = 15_000;
/** How long after Pi's or the panel's own input the page's input events are theirs, not someone's at the machine. */
const OWN_INPUT_MS = 1500;

/**
 * Solid hides over where the person's card typing is (`cardHideTargets`, found by `areasOf`: null or none where it is
 * gone or out of view), as areas of the picture: of the view, or of `clip` (PP-228).
 */
export function typedHideMarks(found: readonly (readonly MarkArea[] | null)[], clip: PictureClip | undefined): Mark[] {
    return found.flatMap((areas) =>
        (areas ?? []).map((area) => ({ area: clip === undefined ? { ...area } : { ...area, x: area.x - clip.x, y: area.y - clip.y }, hide: "solid" as const, box: false })),
    );
}

/** How the panel's pictures are retried (PP-199); tests shorten it. */
export type FrameTuning = {
    /** How long the first picture (a capture) may take. */
    pictureMs: number;
    /** How long after the screencast starts a picture must have come, before trying again. */
    firstMs: number;
    /** The waits before each next try, the last one repeated. */
    backoffMs: number[];
    /** After this many tries without a picture, the panel is told (`pictureError`). */
    failAfter: number;
    /** How long a frame waits for a tab to take it before Chrome is told to send the next anyway (PP-200). */
    ackWaitMs: number;
};

const FRAME_TUNING: FrameTuning = { pictureMs: 5000, firstMs: 4000, backoffMs: [2000, 4000, 8000, 16_000, 30_000], failAfter: 3, ackWaitMs: 500 };

/**
 * A frame of the page for the panel: a JPEG (base64) of the viewport, the page's size in CSS pixels, and its number (a
 * tab fetches the newest by it, `GET /api/browser/frame`).
 */
export type BrowserFrame = { jpeg: string; width: number; height: number; seq: number };

/** How big a watching tab draws the picture, in device pixels (its size on screen × its pixel ratio). */
export type FrameSize = { width: number; height: number };

/** The screencast's JPEG quality. */
const FRAME_QUALITY = 60;

export type PiBrowserOptions = {
    engine: BrowserEngine;
    /** Which browser this is (`phone`, or `machine:<id>`), and where, in words ("the phone", a machine's name). */
    place?: string;
    where?: string;
    /** The session whose browser this is (PP-13): each session has its own tabs at a place. */
    session?: number;
    /** The size it starts at (PP-18: the one the session picked before), and where a new one is kept. */
    size?: BrowserSize;
    sized?(size: BrowserSize): void;
    /**
     * A tab showed a page at `url` (PP-500, PP-504): the app keeps its site (`BrowserSites`), whose screenshots then
     * render with the place's sign-in, after the tabs closed or the server restarted too.
     */
    saw?(url: string): void;
    /** The state changed: tabs that show the panel get it. */
    changed(state: BrowserState): void;
    /** A frame for those watching. */
    frame(frame: BrowserFrame): void;
    log(line: string): void;
    frames?: Partial<FrameTuning>;
    /** The setting `browser.popups` now (PP-249), for an engine whose windows wait (`asksWindows`); absent: allow, its default. */
    popups?(): PopupMode;
    /** The setting `browser.permissions` now (PP-376); absent: deny, its default. */
    permissions?(): PermissionMode;
    /**
     * The session's stealth now (PP-665, `browser.sessionStealth` resolved: its own, else `browser.stealth`), for each tab
     * it connects to and makes (`BrowserEngine.stealth`'s and `newTab`'s `on`); absent, the engine's setting for all.
     */
    stealth?(): boolean;
    /** A browser Pi attached to (`browser_attach`, PP-274): its label, shown in the panel. */
    attached?: string;
    /**
     * Keep a file a page downloaded where the session works (PP-376: its `downloads/` folder, on its machine for a session
     * there), by a name not taken there yet: the path it was saved as.
     */
    saveDownload?(name: string, bytes: Uint8Array): Promise<string>;
    /**
     * The setting `browser.network` now (PP-635): while on, each tab keeps a log of its requests (`network-recorder.ts`);
     * absent (a web account's sign-in browser): never.
     */
    network?(): boolean;
    /** Takes secrets' values out of a text (secrets.ts `redact`), for what the network log gives. */
    redact?(text: string): string;
};

/**
 * A tab Pi has: its page, and what it read there last (for the next action's numbers). A window a page opened knows that
 * page's tab (`opener`): when the window closes itself, that tab comes back to the front.
 */
/**
 * A tab Pi's browser has. `window`: the page's own view in CSS pixels, in a person's own browser that keeps its window
 * (`BrowserEngine.keepsWindow`, PP-627): any size, not one of `SIZES`; read as the tab is taken in, and again when the
 * screencast's frames change shape (the window resized there).
 */
type Tab = { id: string; page: BrowserPage; observed: Observed | undefined; elements: Element[]; url: string; title: string; opener?: Tab; window?: { width: number; height: number }; network?: NetworkRecorder };

/**
 * Who asks for an action (PP-469): a session by its number, or a call of one of Pi's assistant messages (`message`, its
 * entry). The calls of one message are written against the read Pi saw before it: the first of them to run keeps that
 * read, and a call that `checks` its numbers is refused when an earlier call of the message changed what they name. A
 * call a script made (code mode's) keeps the read too, but its numbers are its script's, read as it ran: not checked.
 */
export type Caller = number | { session: number; message: number; checks: boolean };

/** The read the calls of one assistant message were written against (PP-469): the tab in front then, and what it showed. */
type Written = { message: number; tab: Tab | undefined; observed: Observed | undefined; elements: Element[] };

/** The document a control is in: its frame's page key starts with the document's time origin (`snapshot.js`). */
function documentOf(observed: Observed | undefined, node: number): unknown {
    const slot = Math.floor(node / FRAME_SPAN);
    const key = slot === 0 ? observed?.page_key : observed?.frame_keys?.[String(slot)];

    return Array.isArray(key) ? key[0] : undefined;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export class PiBrowser {
    readonly #options: PiBrowserOptions;
    #tabs: Tab[] = [];
    /** The tab in front: Pi acts there, and people watch it. */
    #tab: Tab | undefined;
    #opening: Promise<Tab> | undefined;
    /** Pi's actions, one after another. */
    #queue: Promise<unknown> = Promise.resolve();
    /** The read the newest assistant message's calls were written against (PP-469). */
    #written: Written | undefined;
    #state: BrowserState = { place: "phone", where: "the phone", open: false, url: "", title: "", tabs: [], tab: 0, doing: null, session: null, takenOver: false, viewport: { width: VIEWPORT.width, height: VIEWPORT.height }, size: "phone", pictureError: null, windowInUse: false, attached: null };
    /** Until when the page's input is Pi's or the panel's own (PP-274), and the timer that ends `windowInUse`. */
    #ownInputUntil = 0;
    #inUseTimer: NodeJS.Timeout | undefined;
    #watchers = 0;
    /** When Pi or a person last used it (an action, a tap, a tab shown): idle tabs close (`idleFor`). */
    #usedAt = Date.now();
    #casting: BrowserPage | undefined;
    /**
     * Each start of the frames' number: a start that an awaited picture held up, and that another start (a resize, a
     * retry) overtook meanwhile, stops there. By the page alone it went on, as the newer start casts the same page, and
     * its screencast's start then failed the newer one's ("Screencast is already active", browser.test.ts:556).
     */
    #castRun = 0;
    #stopFrames: (() => void) | undefined;
    readonly #tuning: FrameTuning;
    /** The last picture of the page in front: a panel opened later shows it at once (a still page sends no frames). */
    #lastFrame: BrowserFrame | undefined;
    /** Whether a picture came since the frames (re)started, and how many tries in a row brought none. */
    #framed = false;
    #frameTries = 0;
    /** The next try's timer, while one waits. */
    #frameRetry: NodeJS.Timeout | undefined;
    /** Each watching tab's picture size (undefined: it did not say). */
    readonly #sizes = new Set<{ size: FrameSize | undefined }>();
    /** The size the screencast was started at. */
    #castingAt: { maxWidth: number; maxHeight: number } | undefined;
    /** Frames Chrome waits to have acknowledged, and the timer that does it when no tab takes them. */
    #unacked: { page: BrowserPage; sessionId: unknown }[] = [];
    #ackTimer: NodeJS.Timeout | undefined;
    #frameSeq = 0;
    /** The newest frame a tab took. */
    #takenSeq = 0;
    /** Tabs' requests waiting for the next picture (`nextFrame`). */
    readonly #frameWaiters = new Set<(frame: BrowserFrame | undefined) => void>();
    /** Windows the pages asked to open (`Page.windowOpen`: what, and whether a click did it), not yet opened or refused. */
    #windowOpens: { tab: Tab; url: string; gesture: boolean }[] = [];
    /** Windows that wait for the person's card (`browser.popups` is ask), by the id their tab will have. */
    #asks: { id: string; url: string; ask: WindowAsk }[] = [];
    /** Windows being opened now, from the phone's asks. */
    readonly #windowWork = new Set<Promise<void>>();
    /** What the next answer tells Pi first: windows opened, refused, closed (PP-249). */
    #notes: string[] = [];
    /** Chrome's windows being taken in now (`#adoptPopupsOnce`). */
    #adopting: Promise<void> | undefined;
    /** The permissions the owner allowed, by site (an origin), while this browser lives (PP-376). */
    readonly #allowed = new Map<string, Set<PermissionName>>();
    /** Permissions pages asked for that wait for the owner's card (`browser.permissions` is ask), by id. */
    #permissionAsks: { id: string; origin: string; name: PermissionName }[] = [];

    constructor(options: PiBrowserOptions) {
        this.#options = options;
        this.#tuning = { ...FRAME_TUNING, ...options.frames };
        const size = options.size ?? defaultSize(options.place ?? "phone");

        this.#state = { ...this.#state, place: options.place ?? "phone", where: options.where ?? "the phone", session: options.session ?? null, size, viewport: { width: SIZES[size].width, height: SIZES[size].height }, attached: options.attached ?? null };
        options.engine.watchWindows((ask) => this.#windowAsked(ask));
    }

    /** Which browser this is: `phone`, or `machine:<id>`. */
    get place(): string {
        return this.#state.place;
    }

    /** A tab showed `url`: as it is taken in, navigates, or is read (the app keeps its site, `PiBrowserOptions.saw`). */
    #saw(url: string): void {
        this.#options.saw?.(url);
    }

    state(): BrowserState {
        // The network setting may have changed since the last change of state (PP-635).
        if ((this.#state.network === true) !== this.#networkOn()) {
            this.#set({});
        }

        return this.#state;
    }

    #set(patch: Partial<BrowserState>): void {
        const front = this.#tab;
        const { network: _was, ...before } = this.#state;

        this.#state = {
            ...before,
            ...patch,
            ...(this.#networkOn() ? { network: true as const } : {}),
            open: this.#tabs.length > 0,
            tabs: this.#tabs.map((tab) => ({ url: tab.url, title: tab.title })),
            tab: front === undefined ? 0 : Math.max(0, this.#tabs.indexOf(front)),
            url: front?.url ?? "",
            title: front?.title ?? "",
        };
        this.#options.changed(this.#state);
    }

    /** A new tab of the engine's, made with the session's stealth (PP-665: the phone's WebView makes it so). */
    #newTab(size: { width: number; height: number }): Promise<string> {
        const on = this.#options.stealth?.();

        return on === undefined ? this.#options.engine.newTab(size) : this.#options.engine.newTab(size, { stealth: on });
    }

    /** Connect to a tab the engine has, and keep it. */
    async #attach(id: string): Promise<Tab> {
        const cdp = await this.#options.engine.connect(id);
        const page = new BrowserPage(cdp);
        const tab: Tab = { id, page, observed: undefined, elements: [], url: "", title: "" };

        // The session's stealth (PP-665), before the setting for all; a tab whose stealth is fixed when it is made (the
        // phone's) answers by how it was made.
        const stealth = await this.#options.engine.stealth?.(id, this.#options.stealth?.());

        await page.init(SIZES[this.#state.size], {
            local: this.#options.engine.local,
            phone: this.#options.engine.actAsPhone,
            oopif: this.#options.engine.oopif === true,
            keep: this.#options.engine.keepsWindow === true,
            ...(stealth === undefined ? {} : { stealth }),
        });

        // Downloads go where the engine's browser keeps them, to be taken into the session's folder (PP-376).
        if (this.#options.engine.downloads !== undefined && this.#options.saveDownload !== undefined) {
            await page.keepDownloads(await this.#options.engine.downloads.dir());
        }

        // A person's own window keeps its size (PP-627): the panel draws it as it is.
        if (this.#options.engine.keepsWindow === true) {
            tab.window = await page.windowSize().catch(() => undefined);
        }

        // A window on a machine's screen: input there that Pi did not send is someone's at the machine (PP-274).
        if (this.#options.engine.visibleOn !== undefined) {
            await page.watchInput(() => this.#outsideInput());
        }
        cdp.onClose = () => {
            // The tab closed, or its browser went: its network log with it (PP-635).
            tab.network?.dispose();

            if (!this.#tabs.includes(tab)) {
                return;
            }

            this.#tabs = this.#tabs.filter((each) => each !== tab);
            this.#windowOpens = this.#windowOpens.filter((each) => each.tab !== tab);

            // A window that closed itself (a sign-in done): the page that opened it comes back to the front, and Pi hears.
            const opener = tab.opener !== undefined && this.#tabs.includes(tab.opener) ? tab.opener : undefined;

            if (opener !== undefined) {
                this.#front(opener);
                this.#notes.push(`The window ${tab.url || "(blank)"} closed itself; tab ${this.#tabs.indexOf(opener) + 1}, the page that opened it, is in front again.\n`);
            } else if (this.#tab === tab) {
                this.#front(this.#tabs.at(-1));
            }

            this.#set({ ...(this.#tabs.length === 0 ? { doing: null } : {}) });
        };
        // A window the page asks to open (window.open, a link to a new window), with or without a click (PP-249).
        cdp.on("Page.windowOpen", (params) => {
            this.#windowOpens.push({ tab, url: String(params.url ?? ""), gesture: params.userGesture === true });

            // Chrome's window is taken in at once, between Pi's actions too (the person's tap while taken over): the panel
            // shows it, and one that closes itself soon after is known as a window. The phone's asks first.
            if (this.#options.engine.popups && !this.#options.engine.asksWindows) {
                void this.#adoptPopupsOnce().catch((error: unknown) => this.#options.log(`browser: a window: ${String(error)}`));
            }
        });
        cdp.on("Page.frameNavigated", (params) => {
            const frame = params.frame as { parentId?: string; url?: string } | undefined;

            if (frame !== undefined && frame.parentId === undefined) {
                tab.url = frame.url ?? "";
                this.#saw(tab.url);
                this.#set({});
                // A site Pi's browser comes to by a link has its permissions set too (`open` sets them before it loads).
                void this.#permissionsFor(page, tab.url);
            }
        });
        tab.url = await page.evaluate<string>("location.href").catch(() => "");
        tab.title = await page.evaluate<string>("document.title").catch(() => "");
        this.#saw(tab.url);
        this.#tabs.push(tab);

        // With the setting on, a tab records from its start (PP-635); a failure to is said when the log is read.
        if (this.#networkOn()) {
            await this.#recorderOf(tab).start();
        }

        return tab;
    }

    // ─── The network log (PP-635) ─────────────────────────────────────────────

    #networkOn(): boolean {
        return this.#options.network?.() === true;
    }

    /** The tab's recorder, made now if it has none (the setting turned on after it opened). */
    #recorderOf(tab: Tab): NetworkRecorder {
        if (tab.network === undefined) {
            const page = tab.page;
            const redact = this.#options.redact ?? ((text: string) => text);

            tab.network = new NetworkRecorder(page.cdp, {
                // Secrets' values, and what the person typed on a card (as text and as JSON writes it): never in the log.
                hide: (text) => page.hideTypedJson(redact(text)),
                typed: () => page.cardFills().map((fill) => fill.value),
                log: (line) => this.#options.log(`browser: ${line}`),
            });
        }

        return tab.network;
    }

    /** Why a recorder is not recording, in words. */
    #networkNote(recorder: NetworkRecorder): string | null {
        const state = recorder.state;

        if (state.recording) {
            return null;
        }

        return state.why === "unread"
            ? `Recording turned off after ${NETWORK_IDLE_MS / 60_000} minutes unread.`
            : state.why === "new" || state.why === "closed"
              ? "Recording has not started."
              : `Recording could not start: ${state.why.error}`;
    }

    /**
     * The setting `browser.network` changed (PP-635): on, every tab records from now; off, every tab's Network is turned
     * off and its log forgotten.
     */
    async networkChanged(): Promise<void> {
        for (const tab of this.#tabs) {
            if (this.#networkOn()) {
                await this.#recorderOf(tab).start();
            } else {
                const recorder = tab.network;

                tab.network = undefined;
                await recorder?.close();
            }
        }

        this.#set({});
    }

    /**
     * browser_network (PP-635), on the tab in front, as one of Pi's actions: `list` the compact table, `get` one request
     * (its body with `body`), `clear` the log. Each read keeps recording on (or starts it again).
     */
    network(caller: Caller, op: "list" | "get" | "clear", options: NetworkQuery & { seq?: number; body?: boolean } = {}): Promise<string> {
        if (!this.#networkOn()) {
            return Promise.reject(new Error(NETWORK_OFF));
        }

        return this.#run(caller, op === "clear" ? "Clearing the network log" : "Reading the network log", async () => {
            const tab = this.#tab ?? (await this.#ensure());
            const recorder = this.#recorderOf(tab);

            if (op === "clear") {
                const dropped = recorder.clear();

                await recorder.read();

                return `Cleared ${dropped} request${dropped === 1 ? "" : "s"} from tab ${this.#tabs.indexOf(tab) + 1}'s network log; it records on.`;
            }

            const wasOff = this.#networkNote(recorder);
            const restarted = await recorder.read();
            const now = recorder.state;

            if (!now.recording && now.why !== "unread") {
                throw new Error(this.#networkNote(recorder) ?? "The network log cannot record.");
            }

            const again = restarted ? `${wasOff ?? ""} It records again from now: load the page again (or act on it), then read the log again.\n` : "";

            if (op === "get") {
                if (options.seq === undefined) {
                    throw new Error("get needs seq: a request's number from list.");
                }

                const entry = recorder.entry(options.seq);

                if (entry === undefined) {
                    throw new Error(`There is no request ${options.seq} in the log of the tab in front (it keeps the newest ${NETWORK_RING}): list shows the numbers.`);
                }

                let body = "";

                if (options.body === true) {
                    const got = await recorder.body(options.seq);

                    body =
                        "binary" in got
                            ? `\nIts body is binary (${sizeWords(got.binary)}): not shown.`
                            : `\nIts body (${got.length.toLocaleString("en")} characters${got.cut ? `, the first ${got.text.length.toLocaleString("en")} shown` : ""}; sensitive values masked):\n${got.text}`;
                }

                return `${again}${entryWords(entry)}${body}`;
            }

            const { shown, matched } = pick(recorder.entries(), options);
            const kept = recorder.entries().length;
            const head = `Network log of tab ${this.#tabs.indexOf(tab) + 1} (${tab.url || "blank"}): ${recorder.seen} request${recorder.seen === 1 ? "" : "s"} seen, ${kept} kept (the newest ${NETWORK_RING}, ${sizeWords(recorder.bytes)}), ${matched} match${matched === 1 ? "" : "es"}; ${shown.length < matched ? `the newest ${shown.length} shown` : "all shown"}. Addresses have sensitive values masked; header values and bodies are not kept.`;

            return `${again}${head}\n${networkTable(shown, tab.url)}`;
        });
    }

    /** The panel's Network view of the tab in front (PP-635): the same log, read like browser_network's list. */
    async networkView(): Promise<NetworkView> {
        if (!this.#networkOn()) {
            throw new Error(NETWORK_OFF);
        }

        const tab = this.#tab;

        if (tab === undefined) {
            return { recording: false, note: "Pi's browser has no tab open.", url: "", entries: [], seen: 0, ring: NETWORK_RING, bytes: 0 };
        }

        const recorder = this.#recorderOf(tab);

        await recorder.read();

        return { recording: recorder.state.recording, note: this.#networkNote(recorder), url: tab.url, entries: [...recorder.entries()], seen: recorder.seen, ring: NETWORK_RING, bytes: recorder.bytes };
    }

    /** The panel's Clear in the Network view. */
    networkClear(): number {
        if (!this.#networkOn()) {
            throw new Error(NETWORK_OFF);
        }

        return this.#tab?.network?.clear() ?? 0;
    }

    /** The one line browser_snapshot adds while the recorder is on (PP-635): requests since the last snapshot. */
    #networkLine(): string {
        const recorder = this.#networkOn() ? this.#tab?.network : undefined;

        if (recorder === undefined) {
            return "";
        }

        const since = recorder.sinceMark();
        const state = recorder.state;

        if (!state.recording) {
            return `\nNetwork: ${this.#networkNote(recorder) ?? "not recording."} browser_network list starts it again.`;
        }

        return `\nNetwork: ${since} request${since === 1 ? "" : "s"} since the last snapshot (browser_network list shows them).`;
    }

    /**
     * Input in a page's window on the machine (a click, a key, a wheel): someone's there, unless Pi acts or the panel's
     * person sent it just now. The panel says so for a while, and Pi hears it once with its next answer.
     */
    #outsideInput(): void {
        if (this.#state.doing !== null || Date.now() < this.#ownInputUntil) {
            return;
        }

        clearTimeout(this.#inUseTimer);
        this.#inUseTimer = setTimeout(() => this.#set({ windowInUse: false }), IN_USE_MS);
        this.#inUseTimer.unref();

        if (!this.#state.windowInUse) {
            this.#notes.push(`Someone is using this browser's window on ${this.#options.engine.visibleOn ?? "the machine"} (input Pi did not send, just now): the page may have changed under you.\n`);
            this.#set({ windowInUse: true });
        }
    }

    /** Bring a tab to the front: frames for those watching follow it. */
    #front(tab: Tab | undefined): void {
        if (this.#tab === tab) {
            return;
        }

        this.#stopFrames?.();
        this.#tab = tab;
        // Another page: its own pictures, its own tries, and its own window's size.
        this.#lastFrame = undefined;
        this.#frameTries = 0;
        this.#castShape = undefined;

        const viewport = this.#viewportOf(tab);
        const moved = viewport.width !== this.#state.viewport.width || viewport.height !== this.#state.viewport.height;

        if (this.#state.pictureError !== null || moved) {
            this.#set({ ...(this.#state.pictureError !== null ? { pictureError: null } : {}), ...(moved ? { viewport } : {}) });
        }

        // Pictures for those watching are extra: their failure never fails Pi's work.
        if (tab !== undefined && this.#watchers > 0) {
            void this.#startFrames().catch((error: unknown) => this.#options.log(`browser frames: ${String(error)}`));
        }
    }

    /** The view `tab` shows, in CSS pixels: a kept window's own, else the session's size's. */
    #viewportOf(tab: Tab | undefined): { width: number; height: number } {
        return tab?.window ?? { width: SIZES[this.#state.size].width, height: SIZES[this.#state.size].height };
    }

    /** The shape of the screencast's last frame (its metadata's device size), to hear a kept window resized. */
    #castShape: string | undefined;

    /**
     * A frame of `tab`'s screencast came with `metadata`: in a kept window, a new shape is the window resized there, so its
     * size is read again (the page's CSS pixels: the frame's are device-independent ones, which a zoomed page's differ
     * from) and the panel follows (PP-627).
     */
    #heardShape(tab: Tab, metadata: { deviceWidth?: number; deviceHeight?: number } | undefined): void {
        if (this.#options.engine.keepsWindow !== true || metadata?.deviceWidth === undefined || metadata.deviceHeight === undefined) {
            return;
        }

        const shape = `${Math.round(metadata.deviceWidth)}x${Math.round(metadata.deviceHeight)}`;

        if (shape === this.#castShape) {
            return;
        }

        const first = this.#castShape === undefined;

        this.#castShape = shape;

        // The first frame's shape is the one the tab was read at when taken in, unless it was not read then.
        if (first && tab.window !== undefined) {
            return;
        }

        void tab.page.windowSize().then(
            (size) => {
                if (size === undefined || this.#tab !== tab || (size.width === tab.window?.width && size.height === tab.window?.height)) {
                    return;
                }

                tab.window = size;
                this.#set({ viewport: size });
                this.#castSizeChanged();
            },
            () => {},
        );
    }

    /** The tab in front, opened on first use: the tabs the engine kept (a server restart), or a new one. */
    async #ensure(): Promise<Tab> {
        if (this.#tab !== undefined && !this.#tab.page.cdp.closed) {
            return this.#tab;
        }

        this.#opening ??= (async () => {
            const engine = this.#options.engine;

            for (const id of await engine.tabs()) {
                if (!this.#tabs.some((tab) => tab.id === id)) {
                    // A tab still listed while it closes (a slow page, just after browser_close) is gone by the time it
                    // is reached: Chrome answers 500 (PP-126). It is left out, not the whole open failed.
                    await this.#attach(id).catch((error: unknown) => {
                        this.#options.log(`browser: a kept tab is gone: ${String(error)}`);
                    });
                }
            }

            if (this.#tabs.length === 0) {
                await this.#attach(await this.#newTab(SIZES[this.#state.size]));
            }

            this.#front(this.#tabs.at(-1));
            this.#set({});

            return this.#tab!;
        })().finally(() => {
            this.#opening = undefined;
        });

        return this.#opening;
    }

    #popupMode(): PopupMode {
        return this.#options.popups?.() ?? "allow";
    }

    /**
     * The windows the pages asked to open by now (PP-249), before Pi is told the page: each opened as a tab in front, as a
     * person's browser shows it, or refused, in `#notes`. On the phone, each window's ask comes a moment after the page
     * asked (the app's service): the answer waits for it. In Chrome, a window a click opened shows in its list.
     */
    async #settleWindows(): Promise<void> {
        const engine = this.#options.engine;

        if (!engine.popups || this.#tabs.length === 0) {
            this.#windowOpens = [];

            return;
        }

        if (!engine.asksWindows) {
            await this.#adoptPopupsOnce();

            return;
        }

        const mode = this.#popupMode();
        const until = Date.now() + WINDOW_WAIT_MS;

        while (mode !== "off" && this.#windowOpens.length > 0 && Date.now() < until) {
            await sleep(50);
        }

        // What the phone did not ask about did not open: refused by the WebView itself while popups is off.
        for (const each of this.#windowOpens.splice(0)) {
            this.#notes.push(`The page tried to open a window: ${each.url}${mode === "off" ? " (Pi's browser › popups is off)." : "; it did not open."}\n`);
        }

        while (this.#windowWork.size > 0) {
            await Promise.all([...this.#windowWork]);
        }
    }

    /** `#adoptPopups`, one at a time: a window the page opens while it runs is taken in by it. */
    #adoptPopupsOnce(): Promise<void> {
        this.#adopting ??= this.#adoptPopups().finally(() => {
            this.#adopting = undefined;
        });

        return this.#adopting;
    }

    /**
     * Tabs a page opened in Chrome (window.open, a link to a new window): kept, each brought to the front, and the tab
     * whose page opened it known (DevTools' `openerId`; Chrome's tab ids are its targets'). A window a click opened shows
     * in Chrome's list a moment later; one without a click Chrome blocks.
     */
    async #adoptPopups(): Promise<void> {
        if (this.#tabs.length === 0) {
            return;
        }

        const until = Date.now() + (this.#windowOpens.some((each) => each.gesture) ? WINDOW_WAIT_MS : 0);

        for (;;) {
            const listed = (await this.#options.engine.tabs()).filter((id) => !this.#tabs.some((tab) => tab.id === id));

            for (const id of listed) {
                // One gone by the time it is reached (closing, PP-126) is no tab the page opened.
                const tab = await this.#attach(id).catch((error: unknown) => {
                    this.#options.log(`browser: a listed tab is gone: ${String(error)}`);

                    return undefined;
                });

                if (tab === undefined) {
                    continue;
                }

                const { targetInfo } = await tab.page.cdp.send<{ targetInfo: { openerId?: string } }>("Target.getTargetInfo");

                tab.opener = this.#tabs.find((each) => each.id === targetInfo.openerId);

                const asked = this.#windowOpens.findIndex((each) => each.tab === tab.opener);
                const open = asked < 0 ? undefined : this.#windowOpens.splice(asked, 1)[0];

                this.#front(tab);
                this.#set({});
                this.#notes.push(`The page opened a window: ${open?.url || tab.url}; it is tab ${this.#tabs.indexOf(tab) + 1} now (in front).\n`);
            }

            if (!this.#windowOpens.some((each) => each.gesture) || Date.now() >= until) {
                break;
            }

            await sleep(100);
        }

        for (const each of this.#windowOpens.splice(0)) {
            this.#notes.push(`The page tried to open a window: ${each.url}; ${each.gesture ? "it did not open" : "Chrome blocked it, as no click opened it"}.\n`);
        }
    }

    /**
     * The phone asks whether a page of this browser's may open a window (PP-249): taken when that page is one of its tabs.
     * Opened, refused, or kept for the person's card (`#takeWindow`), out of the queue: the action whose page asked waits
     * for it in `#settleWindows`.
     */
    #windowAsked(ask: WindowAsk): boolean {
        const opener = this.#tabs.find((each) => each.id === ask.opener);

        if (opener === undefined) {
            return false;
        }

        const work: Promise<void> = this.#takeWindow(opener, ask).finally(() => this.#windowWork.delete(work));

        this.#windowWork.add(work);

        return true;
    }

    /**
     * A window the phone asks about: by `browser.popups`, opened as a tab in front, refused, or (ask) kept for the person's
     * card, which the tool that acted shows (`windowAsks`). While the person has taken the browser over, the window is
     * theirs: it opens. What the page asked to open comes from its `Page.windowOpen`.
     */
    async #takeWindow(opener: Tab, ask: WindowAsk): Promise<void> {
        const url = await this.#windowOpenOf(opener);
        const mode = this.#popupMode();
        const refuse = async (why: string) => {
            await ask.refuse().catch((error: unknown) => this.#options.log(`browser: refusing a window: ${String(error)}`));
            this.#notes.push(`The page tried to open a window: ${url} (${why}).\n`);
        };

        if (mode === "off") {
            return refuse("Pi's browser › popups is off");
        }

        if (this.#tabs.length >= MAX_TABS) {
            return refuse(`Pi's browser has ${MAX_TABS} tabs open, the most it keeps`);
        }

        if (mode === "ask" && !this.#state.takenOver) {
            this.#asks.push({ id: ask.tab, url, ask });

            return;
        }

        await this.#openWindow(opener, ask, url);
    }

    /** What the page of `opener` asked to open (its `Page.windowOpen`, which comes before the phone's ask), or "". */
    async #windowOpenOf(opener: Tab): Promise<string> {
        const until = Date.now() + 1000;

        for (;;) {
            const at = this.#windowOpens.findIndex((each) => each.tab === opener);

            if (at >= 0) {
                return this.#windowOpens.splice(at, 1)[0]!.url;
            }

            if (Date.now() >= until) {
                return "";
            }

            await sleep(25);
        }
    }

    /** Open a window the page asked for as a tab, in front, its opener known. */
    async #openWindow(opener: Tab, ask: WindowAsk, url: string): Promise<void> {
        try {
            await ask.open(SIZES[this.#state.size]);

            const tab = await this.#attach(ask.tab);

            tab.opener = opener;
            this.#front(tab);
            this.#set({});
            this.#notes.push(`The page opened a window: ${url || tab.url}; it is tab ${this.#tabs.indexOf(tab) + 1} now (in front).\n`);
        } catch (error) {
            this.#options.log(`browser: a window: ${String(error)}`);
            this.#notes.push(`The page opened a window: ${url}, but Pi's browser could not take it: ${error instanceof Error ? error.message : String(error)}\n`);
        }
    }

    /** Set a site's permissions in the browser as the owner allowed them (none: all denied), where the engine answers them. */
    async #permissionsFor(page: BrowserPage, url: string): Promise<void> {
        if (this.#options.engine.grantsPermissions !== true) {
            return;
        }

        let origin: string;

        try {
            origin = new URL(url).origin;
        } catch {
            return;
        }

        await page.setPermissions(origin, this.#allowed.get(origin) ?? new Set());
    }

    /**
     * The permissions the page asked for since the last read (PP-376), told to Pi: allowed (the owner allowed it for that
     * site), or denied, with what can be done; with `browser.permissions` ask, each waits for the owner's card.
     */
    async #askedPermissions(page: BrowserPage): Promise<void> {
        const engine = this.#options.engine;
        const mode = this.#options.permissions?.() ?? "deny";

        for (const { name, origin } of await page.takePermissions()) {
            const what = PERMISSION_WORDS[name];

            if (this.#allowed.get(origin)?.has(name) === true) {
                this.#notes.push(`The page (${origin}) asked for ${what}: allowed, as the owner allowed it for that site.\n`);
            } else if (engine.grantsPermissions !== true) {
                this.#notes.push(`The page (${origin}) asked for ${what}: ${engine.label} denies it (it allows no site that): browse on a machine (browser_open with machine) if the page needs it.\n`);
            } else if (mode === "ask") {
                if (!this.#permissionAsks.some((each) => each.origin === origin && each.name === name)) {
                    this.#permissionAsks.push({ id: crypto.randomUUID(), origin, name });
                }

                this.#notes.push(`The page (${origin}) asked for ${what}: denied for now; the owner answers a card to allow it for that site.\n`);
            } else {
                this.#notes.push(
                    `The page (${origin}) asked for ${what}: Pi's browser denied it (setting browser.permissions: deny). If the task needs it, ask the owner with browser_permission (${name}).\n`,
                );
            }
        }
    }

    /** Permissions pages asked for that wait for the owner's card (`browser.permissions` is ask): what the tool shows. */
    permissionAsks(): { id: string; origin: string; name: PermissionName }[] {
        return this.#permissionAsks.map((each) => ({ ...each }));
    }

    /**
     * Allow (or deny again) a permission for a site in this browser (PP-376), the owner's answer on a card: set in every
     * tab on that site now, and in each it comes to, while this browser lives. Answers what Pi is told.
     */
    setPermission(session: Caller, origin: string, name: PermissionName, allow: boolean): Promise<string> {
        return this.#run(session, `${allow ? "Allowing" : "Denying"} ${PERMISSION_WORDS[name]} for ${origin}`, async () => {
            if (this.#options.engine.grantsPermissions !== true) {
                throw new Error(`${this.#options.engine.label} allows no site ${PERMISSION_WORDS[name]} (its WebView denies it): browse on a machine (browser_open with machine) for a page that needs it.`);
            }

            const allowed = this.#allowed.get(origin) ?? new Set<PermissionName>();

            if (allow) {
                allowed.add(name);
            } else {
                allowed.delete(name);
            }

            this.#allowed.set(origin, allowed);
            this.#permissionAsks = this.#permissionAsks.filter((each) => !(each.origin === origin && each.name === name));

            for (const tab of this.#tabs) {
                if (URL.canParse(tab.url) && new URL(tab.url).origin === origin) {
                    await tab.page.setPermissions(origin, allowed);
                }
            }

            return allow
                ? `${origin} may have ${PERMISSION_WORDS[name]} in Pi's browser now, until it closes: the page asked before, so do again what asks for it (its button, or reload it).${name === "geolocation" ? " A headless Chrome has no location of its own: the page may still get none." : ""}`
                : `${origin} is denied ${PERMISSION_WORDS[name]} in Pi's browser again.`;
        });
    }

    /** A card's answer to a permission a page asked for (`permissionAsks`): allowed for that site, or left denied. */
    async answerPermission(session: Caller, id: string, allow: boolean, by: string): Promise<string> {
        const ask = this.#permissionAsks.find((each) => each.id === id);

        if (ask === undefined) {
            return "That permission no longer waits for an answer.";
        }

        if (!allow) {
            this.#permissionAsks = this.#permissionAsks.filter((each) => each !== ask);

            return `${by} left ${PERMISSION_WORDS[ask.name]} denied for ${ask.origin}.`;
        }

        return this.setPermission(session, ask.origin, ask.name, true);
    }

    /** Windows the pages asked to open that wait for the person (`browser.popups` is ask): what the tool shows on its card. */
    windowAsks(): { id: string; url: string }[] {
        return this.#asks.map(({ id, url }) => ({ id, url }));
    }

    /** The person's answer to a window's card: opened as a tab in front, or refused. Answers the page as it is then. */
    answerWindow(session: Caller, id: string, allow: boolean, by: string): Promise<string> {
        return this.#run(session, allow ? "Opening the window the page asked for" : "Refusing the window the page asked for", async () => {
            const at = this.#asks.findIndex((each) => each.id === id);

            if (at < 0) {
                throw new Error("That window no longer waits for an answer.");
            }

            const { ask, url } = this.#asks.splice(at, 1)[0]!;
            const opener = this.#tabs.find((each) => each.id === ask.opener);

            if (!allow || opener === undefined || this.#tabs.length >= MAX_TABS) {
                await ask.refuse().catch((error: unknown) => this.#options.log(`browser: refusing a window: ${String(error)}`));
                this.#notes.push(
                    `The page tried to open a window: ${url} (${!allow ? `${by} said no` : opener === undefined ? "the page that asked is closed" : `Pi's browser has ${MAX_TABS} tabs open, the most it keeps`}).\n`,
                );
            } else {
                await this.#openWindow(opener, ask, url);
            }

            return this.#read();
        });
    }

    /**
     * Run one of Pi's actions after the ones before, on the tab in front, with what it is doing shown in the panel.
     * `indices`: the controls it acts on by Pi's numbers, checked against the read the caller's message was written
     * against (PP-469) before anything is done.
     */
    #run<T>(caller: Caller, doing: string, work: (tab: Tab) => Promise<T>, indices: readonly (number | undefined)[] = []): Promise<T> {
        const session = typeof caller === "number" ? caller : caller.session;
        const next = this.#queue.then(async () => {
            if (this.#state.takenOver) {
                throw new Error("The person took over Pi's browser: wait until they hand it back (or ask them to).");
            }

            this.#set({ doing, session });
            this.#usedAt = Date.now();

            try {
                const tab = await this.#ensure();

                if (typeof caller !== "number") {
                    this.#asWritten(caller, indices.filter((index) => index !== undefined));
                }

                return await work(tab);
            } finally {
                this.#usedAt = Date.now();
                // The page's events of Pi's input may come a moment after the action.
                this.#ownInputUntil = Date.now() + OWN_INPUT_MS;
                this.#set({ doing: null });
            }
        });

        this.#queue = next.catch(() => {});

        return next;
    }

    /** Read the tab in front (after taking in tabs the page opened), keep what was read, and describe it for Pi. */
    async #read(): Promise<string> {
        await this.#settleWindows();
        const tab = this.#tab ?? (await this.#ensure());
        const page = tab.page;

        await this.#takeDownloads(page);
        await this.#askedPermissions(page);

        const observed = await page.observe();

        tab.observed = observed;
        tab.elements = elementsOf(observed);
        tab.url = observed.url;
        tab.title = observed.title;
        this.#saw(tab.url);
        this.#set({});

        // A short value the person typed on a card shows: no page for Pi (PP-228).
        if (shortCardValueShowing(page.cardFills(), observed)) {
            return SHORT_VALUE_NOTE;
        }

        // The dialogs it showed: answered in the page (most), or by DevTools (one the page did not answer itself).
        const dialogs = (await page.takeDialogs()).map((each) => `The page showed a dialog (${each.text}); it was ${each.accepted ? "accepted" : "declined"}.\n`);

        if (page.dialog !== undefined) {
            dialogs.push(`The page showed a dialog (${page.dialog}); it was ${page.acceptDialogs ? "accepted" : "declined"}.\n`);
            page.dialog = undefined;
        }

        const notes = this.#notes.splice(0).join("");

        return `${notes}${this.#tabs.length > 1 ? `Tab ${this.#tabs.indexOf(tab) + 1} of ${this.#tabs.length}. ` : ""}${dialogs.join("")}${describe(observed, tab.elements)}`;
    }

    /**
     * The files the page began to download (PP-376): waited for (a minute at most), then saved where the session works
     * and named in the next answer; one bigger than `DOWNLOAD_MAX` is cancelled, one still going is named when it ends.
     */
    async #takeDownloads(page: BrowserPage): Promise<void> {
        if (page.downloads().length === 0) {
            return;
        }

        const until = Date.now() + DOWNLOAD_WAIT_MS;
        const big = (download: { received: number; total: number }) => download.received > DOWNLOAD_MAX || download.total > DOWNLOAD_MAX;

        while (Date.now() < until && page.downloadDir !== undefined && page.downloads().some((download) => download.state === "inProgress" && !big(download))) {
            await sleep(100);
        }

        const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024)).toLocaleString("en")} KB`;

        for (const download of page.downloads()) {
            const name = downloadName(download.name);
            const saver = this.#options.saveDownload;
            const dir = page.downloadDir;
            const kept = this.#options.engine.downloads;

            if (dir === undefined || saver === undefined || kept === undefined) {
                page.forgetDownload(download.guid);
                this.#notes.push(
                    this.#options.attached !== undefined
                        ? `The page began downloading ${name} (${download.url}): a browser Pi attached to saves it as it saves downloads itself, not in this session's folder.\n`
                        : `The page began downloading ${name} (${download.url}), but ${this.#options.engine.label} does not keep downloads: browse on a machine (browser_open with machine) to download it.\n`,
                );
                continue;
            }

            if (big(download)) {
                page.forgetDownload(download.guid);

                // Still going: cancelled (Chrome removes its part); finished meanwhile: its file removed, never read.
                if (download.state === "inProgress") {
                    await page.cancelDownload(download.guid).catch(() => {});
                } else if (download.state === "completed") {
                    await kept.drop(`${dir}/${download.guid}`).catch(() => {});
                }

                this.#notes.push(`The page began downloading ${name}, larger than ${DOWNLOAD_MAX / 1024 / 1024} MB, the most Pi's browser keeps: it was cancelled.\n`);
                continue;
            }

            if (download.state === "inProgress") {
                // Named once now; the answer after it ends names the file.
                if (download.told !== true) {
                    this.#notes.push(`The page is downloading ${name} (${kb(download.received)}${download.total > 0 ? ` of ${kb(download.total)}` : ""} so far): a later answer says where it is saved.\n`);
                    download.told = true;
                }

                continue;
            }

            page.forgetDownload(download.guid);

            if (download.state === "canceled") {
                this.#notes.push(`The download of ${name} failed or was cancelled.\n`);
                continue;
            }

            try {
                const bytes = await kept.take(`${dir}/${download.guid}`);
                const saved = await saver(name, bytes);

                this.#notes.push(`The page downloaded ${name} (${kb(bytes.length)}): saved as ${saved}.\n`);
            } catch (error) {
                this.#notes.push(`The page downloaded ${name}, but it could not be saved: ${error instanceof Error ? error.message : String(error)}\n`);
            }
        }
    }

    /**
     * The read a message's calls were written against (PP-469): kept by its first call to run, the tab in front and what
     * Pi last read of it then. A call that checks its numbers is refused, before anything is done, when one of them names
     * another control now than then: another tab or document, another node, or another kind of control (a call before it
     * in the message changed the page). A number it did not have then is refused too. Nothing is guessed.
     */
    #asWritten(caller: { message: number; checks: boolean }, indices: readonly number[]): void {
        if (this.#written?.message !== caller.message) {
            const tab = this.#tab;

            this.#written = { message: caller.message, tab, observed: tab?.observed, elements: tab?.elements ?? [] };
        }

        const seen = this.#written;
        const tab = this.#tab;

        if (!caller.checks || seen.observed === undefined || (tab === seen.tab && tab?.observed === seen.observed)) {
            return;
        }

        for (const index of indices) {
            const was = seen.elements.find((each) => each.index === index);
            const now = tab?.elements.find((each) => each.index === index);
            const same =
                was !== undefined &&
                now !== undefined &&
                tab !== undefined &&
                tab === seen.tab &&
                now.node === was.node &&
                now.role === was.role &&
                documentOf(tab.observed, now.node) === documentOf(seen.observed, was.node);

            if (same) {
                continue;
            }

            const then = was === undefined ? "not on the page" : `${was.role} "${was.label}"`;
            const after = now === undefined ? "not on it" : `${now.role} "${now.label}"`;

            throw new StalePage(
                `[${index}] was ${then} when this call was written; an earlier call in the same message changed the page, and [${index}] is now ${after}. Nothing was done: use the numbers of the page now.`,
            );
        }
    }

    #element(index: number): { observed: Observed; element: Element } {
        const observed = this.#tab?.observed;
        const elements = this.#tab?.elements ?? [];
        const element = elements.find((each) => each.index === index);

        if (observed === undefined) {
            throw new Error("Read the page first (browser_snapshot or browser_open).");
        }

        if (element === undefined) {
            throw new Error(`There is no [${index}] on the page as last read (it has ${elements.length}).`);
        }

        return { observed, element };
    }

    open(session: Caller, url: string): Promise<string> {
        return this.#run(session, `Opening ${url}`, async (tab) => {
            await this.#permissionsFor(tab.page, url);
            await tab.page.navigate(url);

            return this.#read();
        });
    }

    /**
     * Keep the read the caller's message was written against (PP-469), if no call of it has yet: before what changes the
     * page outside Pi's actions (the person's hand on it, a permission's reload).
     */
    written(session: Caller): Promise<void> {
        return this.#run(session, "Keeping the page as read", async () => undefined);
    }

    snapshot(session: Caller): Promise<string> {
        return this.#run(session, "Reading the page", async () => `${await this.#read()}${this.#networkLine()}`);
    }

    /** What Pi is doing to [index], named as the page last read it. */
    #doing(verb: string, index: number): string {
        const element = this.#tab?.elements.find((each) => each.index === index);

        return `${verb} [${index}]${element === undefined ? "" : ` ${element.label}`}`;
    }

    /**
     * Before Pi's click on (or Enter in) a control that may pay, send, book or delete (PP-455, `risky.ts`): the owner's
     * card, through `approve`. Answers when it may go ahead; a Deny, a timeout or not the owner throws `RiskyRefused`
     * naming what was not done, so nothing happens after it. `control` is the control in the page's words, for the card.
     */
    async #mayAct(approve: Approve, tool: string, control: string, submit: Submit | undefined, did: string): Promise<void> {
        const risk = riskOf(control, submit);

        if (risk === undefined) {
            return;
        }

        const tab = this.#tab;
        const doing = this.#state.doing;

        this.#set({ doing: `Waiting for the owner: ${control}` });

        try {
            const answer = await approve({ tool, control, risk, where: `${tab?.title ?? ""} — ${tab?.url ?? ""}`, place: "browser" });

            if (answer !== true) {
                throw new RiskyRefused(`${answer} ${did} (it may pay, send, book or delete: ${riskWords(risk)}).`);
            }
        } finally {
            this.#set({ doing });
        }
    }

    /** Click control `index`: once, or (PP-376) twice, with the right button, or a long press of `ms`. One that may pay, send, book or delete waits for the owner's card (`approve`, PP-455). */
    click(session: Caller, index: number, approve: Approve, acceptDialog = false, { how = "single", ms }: { how?: ClickKind; ms?: number } = {}): Promise<string> {
        const verb = { single: "Clicking", double: "Double-clicking", right: "Right-clicking", long: "Long-pressing" }[how];

        return this.#run(session, this.#doing(verb, index), async ({ page }) => {
            const { observed, element } = this.#element(index);

            await this.#mayAct(approve, "browser_click", element.label, await page.submitOf(element), `[${index}] ${element.label} was not clicked`);
            await page.setAcceptDialogs(acceptDialog);

            try {
                await page.click(observed, element, { how, ...(ms === undefined ? {} : { ms }) });

                return await this.#read();
            } finally {
                await page.setAcceptDialogs(false);
            }
        }, [index]);
    }

    hover(session: Caller, index: number): Promise<string> {
        return this.#run(session, this.#doing("Pointing at", index), async ({ page }) => {
            const { observed, element } = this.#element(index);

            await page.hover(observed, element);

            return this.#read();
        }, [index]);
    }

    /**
     * Select text (PP-376): on the page by its text, or in control `index` (its text, every character, or characters
     * `start` to `end`). Says what was selected by Pi's own words and counts, never the selection's text.
     */
    selectText(session: Caller, index: number | undefined, spec: TextSelection): Promise<string> {
        const what = spec.all === true ? "everything" : spec.text !== undefined ? JSON.stringify(spec.text) : `characters ${spec.start ?? 0} to ${spec.end ?? "the end"}`;

        return this.#run(session, index === undefined ? `Selecting ${what}` : this.#doing(`Selecting ${what} in`, index), async ({ page }) => {
            const observed = this.#tab?.observed;

            if (observed === undefined) {
                throw new Error("Read the page first (browser_snapshot or browser_open).");
            }

            const element = index === undefined ? undefined : this.#element(index).element;
            const done = await page.selectText(observed, element, spec);
            const where = index === undefined ? `on the page${done.frame === undefined ? "" : ` (in a frame: ${done.frame})`}` : `in [${index}]`;

            return `Selected ${spec.text !== undefined ? `${JSON.stringify(spec.text)} (characters ${done.from} to ${done.to})` : `characters ${done.from} to ${done.to}`} of ${done.length} ${where}.\n${await this.#read()}`;
        }, [index]);
    }

    /** Put the focus on control `index` without clicking it (PP-376). */
    focus(session: Caller, index: number): Promise<string> {
        return this.#run(session, this.#doing("Focusing", index), async ({ page }) => {
            const { observed, element } = this.#element(index);

            await page.focus(observed, element);

            return this.#read();
        }, [index]);
    }

    /** Drag control `index` onto control `to`, or by an offset in CSS pixels (PP-376). */
    drag(session: Caller, index: number, to: { index: number } | { dx: number; dy: number }): Promise<string> {
        const where = "index" in to ? `onto [${to.index}]` : `by ${to.dx}, ${to.dy} px`;

        return this.#run(session, this.#doing(`Dragging`, index) + ` ${where}`, async ({ page }) => {
            const { observed, element } = this.#element(index);
            const html5 = await page.drag(observed, element, "index" in to ? { element: this.#element(to.index).element } : to);

            return `Dragged [${index}] ${where}${html5 ? " (the page's own drag and drop)" : ""}.\n${await this.#read()}`;
        }, [index, "index" in to ? to.index : undefined]);
    }

    /** With `submit` (Enter after it), a form that may pay, send, book or delete waits for the owner's card first (PP-455). */
    type(session: Caller, index: number, text: string, options: { clear?: boolean; submit?: boolean }, approve: Approve): Promise<string> {
        return this.#run(session, this.#doing("Typing into", index), async ({ page }) => {
            const { observed, element } = this.#element(index);

            if (options.submit === true) {
                await this.#mayAct(approve, "browser_type", element.label, await page.submitOf(element, true), `nothing was typed into [${index}] ${element.label}, nor Enter pressed`);
            }

            await page.type(observed, element, text, options);

            return this.#read();
        }, [index]);
    }

    /**
     * Type one of the owner's secrets into field `index`, password fields too (PP-32). Its value comes from the app, not
     * from Pi; what Pi is told is the page read again, and a password field's value is never read. `name` is for the
     * panel ("Typing [secret NAME] into [3]").
     */
    typeSecret(session: Caller, index: number, name: string, value: string, options: { clear?: boolean; submit?: boolean }, approve: Approve): Promise<string> {
        return this.#run(session, `Typing [secret ${name}] into [${index}]`, async ({ page }) => {
            const { observed, element } = this.#element(index);

            if (options.submit === true) {
                await this.#mayAct(approve, "browser_type", element.label, await page.submitOf(element, true), `[secret ${name}] was not typed into [${index}] ${element.label}, nor Enter pressed`);
            }

            await page.fill(observed, element, value, options);

            return this.#read();
        }, [index]);
    }

    select(session: Caller, index: number, option: string): Promise<string> {
        return this.#run(session, this.#doing(`Choosing ${JSON.stringify(option)} in`, index), async (tab) => {
            const { observed, element } = this.#element(index);

            if (element.options === undefined && ["combobox", "button", "listbox"].includes(element.role)) {
                return this.#chooseOption(tab, observed, element, option);
            }

            const chosen = await tab.page.select(observed, element, option);

            return `Chose ${JSON.stringify(chosen)}.\n${await this.#read()}`;
        }, [index]);
    }

    /**
     * A list a page draws itself (a Radix or ARIA select: a button that opens options): open it unless it is open, wait
     * for its options (`OPTIONS_WAIT_MS`: a portal may render them once data comes, PP-448), then click the option,
     * scrolled into view in the list (PP-116). One that does not open is refused with the page now, nothing else clicked.
     */
    async #chooseOption(tab: Tab, observed: Observed, element: Element, option: string): Promise<string> {
        const wanted = option.trim().toLowerCase();
        const find = (elements: Element[]) => {
            const options = elements.filter((each) => each.role === "option");

            return {
                options,
                match: options.find((each) => each.label.trim().toLowerCase() === wanted) ?? options.find((each) => each.label.toLowerCase().includes(wanted)),
            };
        };
        let found = find(tab.elements);

        if (found.match === undefined) {
            if (element.expanded !== "true") {
                await tab.page.click(observed, element);
            }

            const shown = await tab.page.optionsShown(element, OPTIONS_WAIT_MS);

            await this.#read();
            found = find(tab.elements);

            if (found.match === undefined && found.options.length === 0 && !shown.open) {
                throw new StalePage(`[${element.index}] ${element.label} did not open: no list of options showed within ${OPTIONS_WAIT_MS / 1000} s of the click, and nothing else was clicked.`);
            }
        }

        if (found.match === undefined) {
            throw new Error(
                found.options.length === 0
                    ? `[${element.index}] ${element.label} showed no options to choose from: read the page, and click the option itself.`
                    : `[${element.index}] ${element.label} has no option ${JSON.stringify(option)}: its options are ${found.options.map((each) => JSON.stringify(each.label)).join(", ")}.`,
            );
        }

        const target = this.#element(found.match.index);

        await tab.page.click(target.observed, target.element);

        return `Chose ${JSON.stringify(found.match.label)}.\n${await this.#read()}`;
    }

    /** Files (name and bytes, from wherever the session works) into a file field or the button that opens one. */
    upload(session: Caller, index: number, files: { name: string; bytes: Uint8Array }[]): Promise<string> {
        return this.#run(session, this.#doing(`Uploading ${files.map((file) => file.name).join(", ")} with`, index), async ({ page }) => {
            const { observed, element } = this.#element(index);
            const paths: string[] = [];

            for (const file of files) {
                paths.push(await this.#options.engine.stage(file.name, file.bytes));
            }

            await page.upload(observed, element, paths);

            return `Chose ${files.map((file) => file.name).join(", ")}.\n${await this.#read()}`;
        }, [index]);
    }

    /** Scroll the page, or with `index`, what scrolls around that control (an open list). */
    scroll(session: Caller, direction: "up" | "down", screens: number, index?: number): Promise<string> {
        return this.#run(session, index === undefined ? `Scrolling ${direction}` : this.#doing(`Scrolling ${direction} at`, index), async ({ page }) => {
            await page.scroll(direction, screens, index === undefined ? undefined : this.#element(index));

            return this.#read();
        }, [index]);
    }

    /** Enter or Space on a control in focus that may pay, send, book or delete waits for the owner's card first (`approve`, PP-455). */
    press(session: Caller, key: string, approve: Approve, acceptDialog = false): Promise<string> {
        return this.#run(session, `Pressing ${key}`, async ({ page }) => {
            // A key that types a character never goes into a password field, as Pi's typing never does (PP-376).
            const chord = chordOf(key);
            const typing = chord?.text;

            if (typing !== undefined && typing !== "\r" && (await page.focusedPassword())) {
                throw new Error(`The focus is in a password field, and ${key} would type into it: Pi never types there. Type a saved secret (browser_type with secret: NAME), or ask the person with browser_sign_in.`);
            }

            // Enter submits a form or follows a link; Space presses a button: as a click on the control in focus.
            if (chord?.key === "Enter" || chord?.key === " ") {
                const focused = await page.focusedControl();

                if (focused !== undefined) {
                    await this.#mayAct(approve, "browser_press", focused.name, chord.key === "Enter" ? focused.enter : focused.press, `${key} was not pressed on ${focused.name || "the control in focus"}`);
                }
            }

            await page.setAcceptDialogs(acceptDialog);

            try {
                await page.press(key);

                return await this.#read();
            } finally {
                await page.setAcceptDialogs(false);
            }
        });
    }

    history(session: Caller, step: -1 | 1): Promise<string> {
        return this.#run(session, step < 0 ? "Going back" : "Going forward", async ({ page }) => {
            if (!(await page.history(step))) {
                return `There is no page to go ${step < 0 ? "back" : "forward"} to.\n${await this.#read()}`;
            }

            return this.#read();
        });
    }

    text(session: Caller, max: number): Promise<{ title: string; url: string; text: string; cut: boolean } | { withheld: string }> {
        return this.#run(session, "Reading the whole page", async ({ page }) => {
            // A short value the person typed on a card shows: no page for Pi (PP-228).
            if (page.cardFills().length > 0 && shortCardValueShowing(page.cardFills(), await page.observe())) {
                return { withheld: SHORT_VALUE_NOTE };
            }

            return page.text(max);
        });
    }

    /**
     * Run a script that reads the page in front (browser_eval, PP-244: `BrowserPage.evaluateIsolated`), its value as JSON
     * text, with what the person typed on a card kept out of it as every other read keeps it out: the fields read as
     * empty there, their values are taken out of the answer, and while a value too short to take out shows, there is no
     * answer (PP-228).
     */
    evaluate(session: Caller, expression: string, awaitPromise: boolean): Promise<{ json: string } | { withheld: string }> {
        return this.#run(session, "Running a script that reads the page", async ({ page }) => {
            const fills = page.cardFills();

            if (fills.length > 0 && shortCardValueShowing(fills, await page.observe())) {
                return { withheld: SHORT_VALUE_NOTE };
            }

            const json = await page.evaluateIsolated(expression, { awaitPromise, hidden: fills.map((fill) => fill.value) });

            return { json: page.hideTypedJson(json) };
        });
    }

    /**
     * The screenshot tool's layout check (PP-395, `layout-check.ts`) on the page in front, at the view's width: cut text,
     * overlaps, small tap targets, off-grid sizes, low contrast and the rest, with what the person typed on a card taken
     * out of the element names as every read takes it out (PP-228).
     */
    layoutCheck(session: Caller): Promise<LayoutReport | { withheld: string }> {
        return this.#run(session, "Checking the page's layout", async ({ page }) => {
            const fills = page.cardFills();

            if (fills.length > 0 && shortCardValueShowing(fills, await page.observe())) {
                return { withheld: SHORT_VALUE_NOTE };
            }

            return this.#measure(page);
        });
    }

    /** The layout check's report on `page`, or an error saying the page gave none. */
    async #measure(page: BrowserPage): Promise<LayoutReport> {
        const json = await page.evaluate<unknown>(layoutCheck());
        const report = parseLayout(typeof json === "string" ? page.hideTypedJson(json) : json, this.#state.viewport.width);

        if (report === undefined) {
            throw new Error("The page gave no layout report: its script could not run there.");
        }

        return report;
    }

    /**
     * What is in view, as a JPEG (or a PNG, to keep); with `index`, only the dialog, menu or list that control is in, or
     * the control (PP-118). `whole` says which. Without `index`, the layout check of the page comes with it (`layout`,
     * PP-395), measured just before the picture.
     */
    /**
     * `full` (PP-376): the whole page from its top, past the view, `FULL_PAGE_MAX` CSS pixels at most (`page`: how tall the
     * picture is, and the page); marks and areas are then in the page's coordinates, the card's hides found anywhere in it.
     */
    screenshot(
        session: Caller,
        { png = false, index, marks = [], full = false, script }: { png?: boolean; index?: number; marks?: PageMark[]; full?: boolean; script?: string } = {},
    ): Promise<
        | {
              data: string;
              whole?: string;
              page?: { height: number; of: number };
              title: string;
              url: string;
              viewport: { width: number; height: number };
              layout?: LayoutReport | { error: string };
              /** What `script` answered (the redlines' measure, PP-398), measured just before the picture, with the card's typing taken out. */
              measured?: string;
          }
        | { withheld: string }
    > {
        if (full && index !== undefined) {
            return Promise.reject(new Error("A whole-page picture is of the whole page: leave index out, or full_page."));
        }

        if (full && this.#options.engine.wholePage !== true) {
            return Promise.reject(
                new Error(`${this.#options.engine.label} takes pictures of what is in view only (from its display): scroll and take a picture of each part, or browse on a machine (browser_open with machine) for a whole-page picture.`),
            );
        }

        return this.#run(session, full ? "Looking at the whole page" : index === undefined ? "Looking at the page" : this.#doing("Looking at", index), async ({ id, page }) => {
            let clip: PictureClip | undefined;
            let whole: string | undefined;
            // What the person typed on a card is blacked out of every picture a model gets (PP-228); a value too short
            // to find by its text withholds the picture while it shows.
            const fills = page.cardFills();

            if (fills.length > 0 && shortCardValueShowing(fills, await page.observe())) {
                return { withheld: SHORT_VALUE_NOTE };
            }

            let tall: { height: number; of: number } | undefined;

            if (index !== undefined) {
                const { observed, element } = this.#element(index);

                ({ clip, whole } = await page.area(observed, element));
            } else if (full) {
                const size = await page.evaluate<{ w: number; h: number }>("({w: innerWidth, h: Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0, innerHeight)})");

                tall = { height: Math.min(size.h, FULL_PAGE_MAX), of: size.h };
                clip = { x: 0, y: 0, width: size.w, height: tall.height };
            }

            // The page measures itself just before the picture, as the screenshot tool's pages do (PP-395); a page it cannot
            // run on still gets its picture, and the answer says why there are no numbers.
            // A script of its own (the redlines' measure) instead of the layout check, read in the same step as the picture.
            const measured = script === undefined ? undefined : page.hideTypedJson(String(await page.evaluate<unknown>(script)));
            const layout =
                index === undefined && script === undefined
                    ? await this.#measure(page).catch((error: unknown): { error: string } => ({ error: error instanceof Error ? error.message : String(error) }))
                    : undefined;
            // Where each mark goes, read just before the picture (PP-119); the card's hides last, over every other mark. A
            // whole page's are found anywhere in it, in its coordinates.
            const anywhere = tall === undefined ? undefined : { height: tall.height };
            const placed = [
                ...(marks.length === 0 ? [] : await this.#place(page, marks, clip, anywhere)),
                ...(fills.length === 0 ? [] : typedHideMarks(await page.areasOf(cardHideTargets(fills), anywhere), clip)),
            ];
            const data = await this.#options.engine.picture(id, page, placed.length === 0 ? (index === undefined ? 70 : 80) : 92, undefined, {
                png,
                ...(clip === undefined ? {} : { clip }),
                ...(tall === undefined ? {} : { beyond: true }),
            });
            // The page the picture is of, read in the same step (PP-129): the caption says what the picture shows, even
            // when other calls change the page right after.
            const [title, url] = await page.evaluate<[string, string]>("[document.title, location.href]").catch(() => [this.#state.title, this.#state.url] as [string, string]);
            const about = {
                title,
                url,
                viewport: { ...this.#state.viewport },
                ...(whole === undefined ? {} : { whole }),
                ...(tall === undefined ? {} : { page: tall }),
                ...(layout === undefined ? {} : { layout }),
                ...(measured === undefined ? {} : { measured }),
            };

            if (placed.length === 0) {
                return { data, ...about };
            }

            const marked = markUp(Buffer.from(data, "base64"), placed, { png, cssWidth: clip?.width ?? this.#state.viewport.width });

            return { data: Buffer.from(marked.bytes).toString("base64"), ...about };
        }, [index, ...marks.map((mark) => mark.index)]);
    }

    /**
     * Marks by control number, by a text shown, or by an area of the view (CSS pixels), as areas of the picture: of the
     * view, or of `clip`. A control out of view, or a text not shown, is an error: a secret left showing must not pass.
     */
    async #place(page: BrowserPage, marks: PageMark[], clip: PictureClip | undefined, anywhere?: { height: number }): Promise<Mark[]> {
        const targets = marks.map((mark) => {
            const named = [mark.index, mark.text, mark.area].filter((each) => each !== undefined).length;

            if (named !== 1) {
                throw new Error("Each mark names one of index, text, or area.");
            }

            return mark.index !== undefined ? { node: this.#element(mark.index).element.node } : mark.text !== undefined ? { text: mark.text } : undefined;
        });
        const asked = targets.filter((each) => each !== undefined);
        const found = asked.length === 0 ? [] : await page.areasOf(asked, anywhere);
        const placed: Mark[] = [];
        let next = 0;

        marks.forEach((mark, at) => {
            const { index, text, area, ...style } = mark;
            let areas: MarkArea[];

            if (targets[at] === undefined) {
                areas = [area!];
            } else {
                const where = found[next++];

                if (where === null || where === undefined) {
                    throw new StalePage(`[${index}] is gone or out of view: scroll to it, read the page, and try again.`);
                }

                if (where.length === 0) {
                    throw new Error(`${JSON.stringify(text)} does not show in view: scroll to it first (or give its area).`);
                }

                areas = where;
            }

            areas.forEach((each, n) => {
                const shifted = clip === undefined ? each : { ...each, x: each.x - clip.x, y: each.y - clip.y };

                // A text shown in several places: all hidden or boxed; its number, label and arrow on the first.
                placed.push(n === 0 ? { ...style, area: shifted } : { box: style.box, hide: style.hide, spotlight: style.spotlight, color: style.color, area: shifted });
            });
        });

        return placed;
    }

    /** The page in front as a PDF. */
    pdf(session: Caller): Promise<{ pdf: Buffer; title: string; url: string }> {
        return this.#run(session, "Saving the page as a PDF", async (tab) => ({ pdf: await this.#options.engine.pdf(tab.id, tab.page), title: tab.title, url: tab.url }));
    }

    wait(session: Caller, wait: { text?: string; seconds?: number }): Promise<string> {
        return this.#run(session, wait.text ? `Waiting for ${JSON.stringify(wait.text)}` : "Waiting", async ({ page }) => {
            const showed = await page.wait(wait);

            return `${showed ? "" : `${JSON.stringify(wait.text)} did not show within 30 seconds.\n`}${await this.#read()}`;
        });
    }

    // ─── Tabs ─────────────────────────────────────────────────────────────────

    /** The tabs, numbered from 1, and which is in front. */
    #tabList(): string {
        return this.#tabs.map((tab, index) => `${tab === this.#tab ? "→" : " "} ${index + 1}. ${tab.title || "(no title)"} — ${tab.url}`).join("\n");
    }

    tabs(session: Caller): Promise<string> {
        return this.#run(session, "Listing the tabs", async () => `Tabs (→ in front):\n${this.#tabList()}`);
    }

    /** Open a new tab in front (at an address, or blank). */
    newTab(session: Caller, url: string | undefined): Promise<string> {
        return this.#run(session, url === undefined ? "Opening a new tab" : `Opening ${url} in a new tab`, async () => {
            if (this.#tabs.length >= MAX_TABS) {
                throw new Error(`Pi's browser has ${MAX_TABS} tabs open, the most it keeps: close one first (browser_tabs with close).`);
            }

            const tab = await this.#attach(await this.#newTab(SIZES[this.#state.size]));

            this.#front(tab);
            this.#set({});

            if (url !== undefined) {
                await tab.page.navigate(url);
            }

            return this.#read();
        });
    }

    /** Bring tab `number` (from 1) to the front. */
    switchTab(session: Caller, number: number): Promise<string> {
        return this.#run(session, `Switching to tab ${number}`, async () => {
            const tab = this.#tabs[number - 1];

            if (tab === undefined) {
                throw new Error(`There is no tab ${number}: Pi's browser has ${this.#tabs.length}.\n${this.#tabList()}`);
            }

            this.#front(tab);
            this.#set({});

            return this.#read();
        });
    }

    /** Close tab `number` (from 1); the one before it comes to the front. The last tab closes the browser. */
    closeTab(session: Caller, number: number): Promise<string> {
        return this.#run(session, `Closing tab ${number}`, async () => {
            const tab = this.#tabs[number - 1];

            if (tab === undefined) {
                throw new Error(`There is no tab ${number}: Pi's browser has ${this.#tabs.length}.\n${this.#tabList()}`);
            }

            if (this.#tabs.length === 1) {
                await this.#closeAll();

                return "That was the last tab: Pi's browser is closed.";
            }

            const at = this.#tabs.indexOf(tab);

            this.#tabs = this.#tabs.filter((each) => each !== tab);

            if (this.#tab === tab) {
                this.#front(this.#tabs[Math.max(0, at - 1)]);
            }

            tab.page.cdp.close();
            await this.#options.engine.closeTab(tab.id);
            this.#set({});

            return `Closed tab ${number}.\n${await this.#read()}`;
        });
    }

    /**
     * Carry out a goal, a decision a step by the run model (`run.ts`), as one of Pi's actions: what it did, and the page
     * as it is after.
     */
    run(session: Caller, options: { goal: string; values: Record<string, string>; secrets?: readonly string[]; maxSteps: number; decider: Decider; approve: Approve }): Promise<{ result: RunResult; page: string }> {
        return this.#run(session, `Running: ${options.goal.slice(0, 80)}`, async (tab) => {
            const page = tab.page;

            // A short value the person typed on a card shows: the run model would read it (PP-228).
            if (page.cardFills().length > 0 && shortCardValueShowing(page.cardFills(), await page.observe())) {
                throw new Error(SHORT_VALUE_NOTE);
            }
            const element = (observed: Observed, node: number): Element => {
                const found = elementsOf(observed).find((each) => each.node === node);

                if (found === undefined) {
                    throw new StalePage("The control is gone from the page.");
                }

                return found;
            };
            const result = await runGoal(
                {
                    observe: () => page.observe(),
                    // A click that may pay, send, book or delete waits for the owner's card (PP-455); a Deny stops the run, blocked.
                    click: async (observed, node) => {
                        const target = element(observed, node);

                        await this.#mayAct(options.approve, "browser_run", target.label, await page.submitOf(target), `[${target.index}] ${target.label} was not clicked`);
                        await page.click(observed, target);
                    },
                    // A secret may go into a password field (`fill`); anything else goes through `type`, which refuses them.
                    type: (observed, node, text, secret) => (secret ? page.fill(observed, element(observed, node), text, { clear: true }) : page.type(observed, element(observed, node), text, { clear: true })),
                    select: async (observed, node, option) => {
                        await page.select(observed, element(observed, node), option);
                    },
                    drag: async (observed, from, to) => {
                        await page.drag(observed, element(observed, from), { element: element(observed, to) });
                    },
                    scroll: (direction) => page.scroll(direction, 0.85),
                    wait: async () => {
                        await page.wait({ seconds: 1 });
                    },
                    // What a click opens may come late (a portal's options, PP-457): 300 ms without a change, and no
                    // list still opening, within 3 s.
                    settle: async (observed, node) => {
                        // A click that left the document (a link) has nothing more to wait for here: the next read follows it.
                        await page.quiet(element(observed, node), RUN_SETTLE_MS, RUN_QUIET_MS).catch((error: unknown) => {
                            if (!(error instanceof StalePage)) {
                                throw error;
                            }
                        });
                    },
                    stale: (error) => error instanceof StalePage,
                },
                options.decider,
                {
                    goal: options.goal,
                    values: options.values,
                    ...(options.secrets === undefined ? {} : { secrets: options.secrets }),
                    maxSteps: options.maxSteps,
                    timeMs: 180_000,
                    progress: (what) => this.#set({ doing: what }),
                },
            );

            tab.observed = result.observed;
            tab.elements = elementsOf(result.observed);
            tab.url = result.observed.url;
            tab.title = result.observed.title;
            this.#saw(tab.url);
            this.#set({});

            return { result, page: shortCardValueShowing(page.cardFills(), result.observed) ? SHORT_VALUE_NOTE : describe(result.observed, tab.elements) };
        });
    }

    /**
     * Controls on the page as last read, by their numbers (a sign-in's or a code's card, PP-469: checked as an action's
     * numbers are): what each is, and whether it takes typing.
     */
    fields(session: Caller, indices: readonly number[]): Promise<{ label: string; role: string; fill: boolean }[]> {
        return this.#run(session, "Reading the fields", async () => indices.map((index) => {
            const { element } = this.#element(index);

            return { label: element.label, role: element.role, fill: element.fill };
        }), indices);
    }

    /**
     * What the person typed on a sign-in or code card, into the page's fields by number (as last read): password fields
     * too. It never goes to Pi; the page is read again afterwards, and a password field's value is never read. With
     * `hide` (what it reads as: a password, a code, a username), the page keeps it out of everything Pi reads of it
     * from now on (PP-93).
     */
    fillFields(session: number, fields: { index: number; value: string; hide: boolean | string }[]): Promise<void> {
        return this.#run(session, "Filling in what you typed", async (tab) => {
            const page = tab.page;
            // By node, from the read the card was made from: filling one field may renumber the others.
            const nodes = fields.map((field) => ({ node: this.#element(field.index).element.node, index: field.index, value: field.value, hide: field.hide }));

            for (const field of nodes) {
                const observed = await page.observe();
                const element = elementsOf(observed).find((each) => each.node === field.node);

                if (element === undefined) {
                    throw new StalePage(`Field [${field.index}] is gone from the page: read it again and ask once more.`);
                }

                await page.fill(observed, element, field.value, { clear: true, hide: field.hide });
            }

            tab.observed = await page.observe();
            tab.elements = elementsOf(tab.observed);
        });
    }

    async #closeAll(): Promise<void> {
        this.#stopFrames?.();
        this.#lastFrame = undefined;

        // Windows waiting for the person go with the tabs that asked.
        for (const { ask } of this.#asks.splice(0)) {
            void ask.refuse().catch(() => {});
        }

        this.#windowOpens = [];
        this.#notes = [];

        for (const tab of this.#tabs) {
            tab.page.cdp.close();
        }

        this.#tabs = [];
        this.#tab = undefined;
        await this.#options.engine.close();
        clearTimeout(this.#inUseTimer);
        this.#set({ doing: null, takenOver: false, windowInUse: false });
    }

    /** Close Pi's browser, every tab (Settings, or the panel's Close). */
    async close(): Promise<void> {
        await this.#queue;
        await this.#closeAll();
    }

    /**
     * Let go of the browser without closing anything there (`browser_detach`, PP-274): Pi's connections to its tabs end,
     * the browser and every tab in it stay as they are.
     */
    async detach(): Promise<void> {
        await this.#queue;
        this.#stopFrames?.();
        this.#lastFrame = undefined;
        this.#windowOpens = [];
        this.#notes = [];

        for (const tab of this.#tabs.splice(0)) {
            tab.page.cdp.close();
        }

        this.#tab = undefined;
        clearTimeout(this.#inUseTimer);
        this.#set({ doing: null, takenOver: false, windowInUse: false });
    }

    // ─── Watching and taking over ─────────────────────────────────────────────

    /** A tab started showing the panel: frames flow while anyone watches. Returns how to stop. */
    watch(size?: FrameSize): { stop(): void; resize(size: FrameSize | undefined): void } {
        const watcher = { size };

        this.#sizes.add(watcher);
        this.#watchers += 1;

        if (this.#watchers === 1) {
            // Watched again: the tries start anew.
            this.#frameTries = 0;

            if (this.#state.pictureError !== null) {
                this.#set({ pictureError: null });
            }
        }

        if (this.#tab !== undefined && !this.#tab.page.cdp.closed) {
            void this.#startFrames().catch((error: unknown) => this.#options.log(`browser frames: ${String(error)}`));
        }

        let stopped = false;

        return {
            stop: () => {
                if (stopped) {
                    return;
                }

                stopped = true;
                this.#sizes.delete(watcher);
                this.#watchers -= 1;
                this.#usedAt = Date.now();

                if (this.#watchers === 0) {
                    this.#stopFrames?.();
                } else {
                    this.#castSizeChanged();
                }
            },
            resize: (next) => {
                watcher.size = next;
                this.#castSizeChanged();
            },
        };
    }

    /**
     * How big the screencast's frames are: as big as the largest picture a watching tab draws (its size on screen × its
     * pixel ratio, PP-200), never bigger than the page at twice its CSS pixels or 1600 × 1720; twice the page's CSS pixels
     * while no tab said. Smaller frames cross a machine's link (its ssh forward, Tailscale) faster: more of them.
     */
    #castSize(): { maxWidth: number; maxHeight: number } {
        const most = { maxWidth: Math.min(this.#state.viewport.width * 2, 1600), maxHeight: Math.min(this.#state.viewport.height * 2, 1720) };
        const sizes = [...this.#sizes].map((each) => each.size).filter((each): each is FrameSize => each !== undefined);

        if (sizes.length === 0 || sizes.length < this.#sizes.size) {
            return most;
        }

        const width = Math.max(...sizes.map((each) => each.width));
        const height = Math.max(...sizes.map((each) => each.height));

        return { maxWidth: Math.max(200, Math.min(most.maxWidth, Math.ceil(width))), maxHeight: Math.max(200, Math.min(most.maxHeight, Math.ceil(height))) };
    }

    /** A watching tab's picture changed size: frames of the new size, when that is a real change (a tenth or more). */
    #castSizeChanged(): void {
        const now = this.#castSize();
        const was = this.#castingAt;

        if (this.#casting === undefined || was === undefined || (Math.abs(now.maxWidth - was.maxWidth) < was.maxWidth / 10 && Math.abs(now.maxHeight - was.maxHeight) < was.maxHeight / 10)) {
            return;
        }

        const page = this.#casting;
        const tab = this.#tab;

        this.#castingAt = now;
        void page.cdp.send("Page.startScreencast", { format: "jpeg", quality: FRAME_QUALITY, ...now, everyNthFrame: 1 }).catch((error: unknown) => this.#options.log(`browser frames: a new size: ${String(error)}`));

        // A still page sends no frame of the new size: one picture at it now.
        if (tab?.page === page) {
            void this.#picture(tab).then(
                (jpeg) => this.#shown(page, { jpeg, width: this.#state.viewport.width, height: this.#state.viewport.height }),
                (error: unknown) => this.#options.log(`browser frames: a picture of the new size: ${String(error)}`),
            );
        }
    }

    /**
     * A picture of `tab` for the panel, at the screencast's size (PP-200: the whole view, scaled down to what the watching
     * tabs draw). Not from a desktop Chrome's surface: one from there just before the screencast left its clicks and
     * typing at half the coordinates, once another session's tab was open in it (PP-126).
     */
    #picture(tab: Tab): Promise<string> {
        const { width, height } = this.#state.viewport;
        const cast = this.#castSize();
        const scale = Math.min(1, cast.maxWidth / width, cast.maxHeight / height);

        return this.#options.engine.picture(tab.id, tab.page, FRAME_QUALITY, this.#tuning.pictureMs, { surface: false, ...(scale < 1 ? { clip: { x: 0, y: 0, width, height, scale } } : {}) });
    }

    /**
     * A watching tab took frame `seq` (`GET /api/browser/frame`): Chrome may send the next one. Frames are acknowledged
     * only when taken (or after ACK_WAIT_MS, so the last picture stays current with no tab taking): a tab that draws
     * slowly, or a slow link to it, gets the newest picture each time, never a queue of old ones, and Chrome renders and
     * sends no frames nobody can show.
     */
    frameTaken(seq: number): void {
        this.#takenSeq = Math.max(this.#takenSeq, seq);

        if (seq >= (this.#lastFrame?.seq ?? Infinity)) {
            this.#ackFrames();
        }
    }

    /** Acknowledge the frames Chrome waits on. */
    #ackFrames(): void {
        clearTimeout(this.#ackTimer);
        this.#ackTimer = undefined;

        const held = this.#unacked;

        this.#unacked = [];

        for (const { page, sessionId } of held) {
            void page.cdp.send("Page.screencastFrameAck", { sessionId }).catch((error: unknown) => this.#tryAgain(page, `a frame's acknowledgement: ${String(error)}`));
        }
    }

    /** The last picture of the page in front, for a panel opened now (`setBrowserWatch`). */
    lastFrame(): BrowserFrame | undefined {
        return this.#lastFrame;
    }

    /** The panel's Retry: pictures start again now, the tries counted anew. */
    retryFrames(): void {
        this.#frameTries = 0;
        clearTimeout(this.#frameRetry);
        this.#frameRetry = undefined;
        this.#set({ pictureError: null });

        if (this.#watchers > 0 && this.#tab !== undefined && !this.#tab.page.cdp.closed) {
            this.#stopFrames?.();
            void this.#startFrames().catch((error: unknown) => this.#options.log(`browser frames: ${String(error)}`));
        }
    }

    /**
     * The newest picture after number `after`: at once when there is one, else the next to come, waiting up to
     * `timeoutMs` (undefined then). A tab keeps one such request waiting while it draws the last picture (PP-200): each
     * new one reaches it as soon as it comes, and never more than it can draw.
     */
    nextFrame(after: number, timeoutMs: number): Promise<BrowserFrame | undefined> {
        const last = this.#lastFrame;

        if (last !== undefined && last.seq > after) {
            return Promise.resolve(last);
        }

        return new Promise((resolve) => {
            const waiter = (frame: BrowserFrame | undefined) => {
                clearTimeout(timer);
                this.#frameWaiters.delete(waiter);
                resolve(frame);
            };
            const timer = setTimeout(() => waiter(undefined), timeoutMs);

            this.#frameWaiters.add(waiter);
        });
    }

    /** A picture of `page` for those watching: kept as the last one, and the tries are over. */
    #shown(page: BrowserPage, picture: Omit<BrowserFrame, "seq">): void {
        if (this.#casting !== page) {
            return;
        }

        this.#frameSeq += 1;

        const frame = { ...picture, seq: this.#frameSeq };

        this.#lastFrame = frame;

        for (const waiter of [...this.#frameWaiters]) {
            waiter(frame);
        }

        this.#framed = true;
        this.#frameTries = 0;
        clearTimeout(this.#frameRetry);
        this.#frameRetry = undefined;

        if (this.#state.pictureError !== null) {
            this.#set({ pictureError: null });
        }

        this.#options.frame(frame);
    }

    /**
     * No picture came (`why`): start the frames again after a wait that grows, and after `failAfter` tries tell the panel,
     * which shows its last picture or the error with Retry (PP-199: the panel stayed on "Waiting for the page…" for good
     * after one capture timed out). Tries go on while anyone watches.
     */
    #tryAgain(page: BrowserPage, why: string): void {
        if (this.#casting !== page || this.#frameRetry !== undefined) {
            return;
        }

        this.#frameTries += 1;
        this.#options.log(`browser frames: no picture yet (try ${this.#frameTries}): ${why}`);

        if (this.#frameTries >= this.#tuning.failAfter && this.#state.pictureError === null) {
            this.#set({ pictureError: why });
        }

        const backoff = this.#tuning.backoffMs;
        const wait = backoff[Math.min(this.#frameTries - 1, backoff.length - 1)] ?? 0;

        this.#frameRetry = setTimeout(() => {
            this.#frameRetry = undefined;

            if (this.#casting !== page || this.#watchers === 0) {
                return;
            }

            this.#stopFrames?.();
            void this.#startFrames().catch((error: unknown) => this.#options.log(`browser frames: ${String(error)}`));
        }, wait);
        this.#frameRetry.unref?.();
    }

    async #startFrames(): Promise<void> {
        const tab = this.#tab;
        const page = tab?.page;

        if (tab === undefined || page === undefined || this.#casting === page) {
            return;
        }

        this.#stopFrames?.();
        this.#casting = page;
        this.#framed = false;

        const run = ++this.#castRun;
        let off = () => {};
        let watchdog: NodeJS.Timeout | undefined;

        this.#stopFrames = () => {
            off();
            clearTimeout(watchdog);
            clearTimeout(this.#frameRetry);
            this.#frameRetry = undefined;
            this.#casting = undefined;
            this.#castingAt = undefined;
            this.#stopFrames = undefined;
            // Its frames waiting on a tab need no answer now: the cast stops.
            clearTimeout(this.#ackTimer);
            this.#ackTimer = undefined;
            this.#unacked = this.#unacked.filter((each) => each.page !== page);
            void page.cdp.send("Page.stopScreencast").catch(() => {});
        };

        // A still page sends no new frames: one first, so the panel has a picture at once. Before the screencast: the
        // phone's WebView does not answer a capture while it casts (the panel opened again showed nothing, 30 s later
        // an error). A capture that does not come in time (a page whose main thread is busy holds it: PP-199) is left
        // out; the cast's frames follow, and when none come either, the frames start again.
        let failed: string | undefined;

        try {
            const jpeg = await this.#picture(tab);

            this.#shown(page, { jpeg, width: this.#state.viewport.width, height: this.#state.viewport.height });
        } catch (error) {
            failed = `the first picture: ${String(error)}`;

            // One an overtaken start waited on says nothing: a resize under it can leave it unanswered, and the newer
            // start's picture is the one that counts.
            if (this.#castRun === run) {
                this.#options.log(`browser frames: ${failed}`);
            }
        }

        // Stopped meanwhile, or started again (the same page, by another start): that one goes on, not this.
        if (this.#castRun !== run || this.#casting !== page) {
            return;
        }

        off = page.cdp.on("Page.screencastFrame", (params) => {
            const metadata = params.metadata as { deviceWidth?: number; deviceHeight?: number } | undefined;

            // Chrome sends the next frame only once this one is acknowledged. While the tabs keep up (they took the frame
            // before this one), at once: Chrome makes the next while they fetch this one. Else when a tab takes it
            // (`frameTaken`), or after a moment. One acknowledgement that fails would end the frames.
            const keptUp = this.#takenSeq >= (this.#lastFrame?.seq ?? 0);

            this.#unacked.push({ page, sessionId: params.sessionId });

            if (keptUp) {
                this.#ackFrames();
            } else {
                this.#ackTimer ??= setTimeout(() => this.#ackFrames(), this.#tuning.ackWaitMs);
                this.#ackTimer.unref?.();
            }

            this.#shown(page, { jpeg: String(params.data), width: metadata?.deviceWidth ?? this.#state.viewport.width, height: metadata?.deviceHeight ?? this.#state.viewport.height });

            if (tab === this.#tab) {
                this.#heardShape(tab, metadata);
            }
        });

        try {
            this.#castingAt = this.#castSize();
            await page.cdp.send("Page.startScreencast", { format: "jpeg", quality: FRAME_QUALITY, ...this.#castingAt, everyNthFrame: 1 });
        } catch (error) {
            this.#options.log(`browser frames: the screencast: ${String(error)}`);
            this.#tryAgain(page, `the screencast: ${String(error)}`);

            return;
        }

        if (!this.#framed && this.#casting === page && this.#castRun === run) {
            watchdog = setTimeout(() => {
                if (!this.#framed) {
                    this.#tryAgain(page, failed ?? "the page sent no picture");
                }
            }, this.#tuning.firstMs);
            watchdog.unref?.();
        }
    }

    /**
     * Lay this session's pages out as a phone's or a desktop's (PP-15): its open tabs now, and every tab it opens after.
     * Pi's tool and the panel's Phone/Desktop both come here. Answers the page as it is, for Pi.
     */
    async resize(session: Caller, size: BrowserSize): Promise<string> {
        // A person's own browser keeps its window as it is (PP-619): its size and identity are theirs.
        if (this.#options.engine.keepsWindow === true) {
            throw new Error(
                `Pi's browser is attached to a browser of yours (${this.#options.engine.label}): its pages keep the window's own size and identity, so Pi does not lay them out as a ${size}. Resize the window there if needed.`,
            );
        }

        const resized = this.#queue.then(async () => {
            this.#usedAt = Date.now();
            this.#set({ size, viewport: { width: SIZES[size].width, height: SIZES[size].height } });
            this.#options.sized?.(size);

            for (const tab of [...this.#tabs]) {
                if (this.#options.engine.reopensToResize) {
                    await this.#reopen(tab, size);
                } else {
                    tab.observed = undefined;
                    await tab.page.resize(SIZES[size], { phone: this.#options.engine.actAsPhone });
                }
            }

            // Frames for those watching come again at the new size.
            if (this.#casting !== undefined) {
                this.#stopFrames?.();
                await this.#startFrames().catch((error: unknown) => this.#options.log(`browser frames: ${String(error)}`));
            }

        });

        this.#queue = resized.catch(() => {});
        await resized;

        return this.#tabs.length === 0 ? `Pi's browser will lay pages out as a ${size}.` : `Now laid out as a ${size} (${SIZES[size].width}×${SIZES[size].height}).\n${await this.snapshot(session)}`;
    }

    /**
     * The session's stealth changed (PP-665, `browser.sessionStealth`): each of its tabs is set up again as it says now
     * and loads again, at its address; sign-ins stay (the profile is the same). A Chrome's tab is connected to again
     * (what Pi set in it ends with its old connection); the phone's WebView, made with stealth or without, is opened
     * again in its place. Other sessions' tabs are not touched. Answers how many tabs loaded again.
     */
    async stealthChanged(): Promise<number> {
        const changed = this.#queue.then(async () => {
            const tabs = [...this.#tabs];

            if (tabs.length === 0) {
                return 0;
            }

            // Frames for those watching come again from the new connection.
            const casting = this.#casting !== undefined;

            this.#stopFrames?.();

            for (const tab of tabs) {
                if (this.#options.engine.reopensToResize) {
                    await this.#reopen(tab, this.#state.size);
                } else {
                    await this.#reconnect(tab);
                }
            }

            if (casting) {
                await this.#startFrames().catch((error: unknown) => this.#options.log(`browser frames: ${String(error)}`));
            }

            return tabs.length;
        });

        this.#queue = changed.catch(() => {});

        return changed;
    }

    /** Connect to `tab` again in its place (`stealthChanged`), set up as the session's stealth is now, and load it again. */
    async #reconnect(tab: Tab): Promise<void> {
        const index = this.#tabs.indexOf(tab);

        // Out of the list first: the end of its old connection is not the tab closing.
        this.#tabs = this.#tabs.filter((each) => each !== tab);
        tab.page.cdp.close();

        const fresh = await this.#attach(tab.id);

        this.#tabs = this.#tabs.filter((each) => each !== fresh);
        this.#tabs.splice(index, 0, fresh);

        if (tab.opener !== undefined) {
            fresh.opener = tab.opener;
        }

        for (const each of this.#tabs) {
            if (each.opener === tab) {
                each.opener = fresh;
            }
        }

        if (this.#tab === tab) {
            this.#front(fresh);
        }

        if (/^https?:/.test(fresh.url)) {
            await fresh.page.cdp.send("Page.reload", {});
            await fresh.page.settle(1500);
            fresh.title = await fresh.page.evaluate<string>("document.title").catch(() => fresh.title);
        }

        this.#set({});
    }

    /** A person takes Pi's browser over (their taps and typing go to the page), or hands it back. */
    takeOver(on: boolean): void {
        this.#usedAt = Date.now();
        this.#set({ takenOver: on });
    }

    /**
     * How long it has had tabs open with nothing using them, in ms at `now`: 0 while it has none, while Pi acts there,
     * while someone watches the panel, or while a person has taken it over. Over a limit, the app closes its tabs.
     */
    idleFor(now: number): number {
        if (this.#tabs.length === 0 || this.#state.doing !== null || this.#watchers > 0 || this.#state.takenOver) {
            return 0;
        }

        return Math.max(0, now - this.#usedAt);
    }

    /**
     * Open `tab` again at `size` in its place, at its address, and close it (the phone's WebView, whose view keeps its
     * size): the page loads again, as a size change loads it anyway; sign-ins stay in the profile.
     */
    async #reopen(tab: Tab, size: BrowserSize): Promise<void> {
        const engine = this.#options.engine;
        const fresh = await this.#attach(await this.#newTab(SIZES[size]));
        const index = this.#tabs.indexOf(tab);

        // #attach put it last: it takes the old tab's place, and the front if it had it.
        this.#tabs = this.#tabs.filter((each) => each !== fresh && each !== tab);
        this.#tabs.splice(index, 0, fresh);

        if (this.#tab === tab) {
            this.#front(fresh);
        }

        if (/^https?:/.test(tab.url)) {
            await fresh.page.navigate(tab.url);
        }

        fresh.url = await fresh.page.evaluate<string>("location.href").catch(() => tab.url);
        fresh.title = await fresh.page.evaluate<string>("document.title").catch(() => tab.title);
        this.#saw(fresh.url);

        tab.page.cdp.close();
        await engine.closeTab(tab.id);
        this.#set({});
    }

    /** Whether it has tabs open. */
    get hasTabs(): boolean {
        return this.#tabs.length > 0;
    }

    /** The person's input while they have it: a tap or a scroll at CSS pixels of the page, text, or a key. */
    /**
     * A person's input while they have the page: a tap, a scroll, text as they type it, or a key. Answers where the focus
     * is then (PP-14): whether it takes text, and whether it is a password, so the panel raises the keyboard in that mode.
     * Nothing typed is kept or logged.
     */
    async input(
        event: { type: "tap"; x: number; y: number } | { type: "scroll"; x: number; y: number; dx?: number; dy: number } | { type: "text"; text: string } | { type: "key"; key: string },
    ): Promise<{ editable: boolean; password: boolean } | null> {
        if (!this.#state.takenOver) {
            throw new Error("Take over Pi's browser first.");
        }

        this.#usedAt = Date.now();
        this.#ownInputUntil = Date.now() + OWN_INPUT_MS;

        const page = (await this.#ensure()).page;

        // Each command goes at once, in order on the one connection, not one round trip after another: over a machine's
        // link (an ssh forward, Tailscale) each wait was its whole round trip (PP-200).
        if (event.type === "tap") {
            await Promise.all(
                ["mousePressed", "mouseReleased"].map((type) => page.cdp.send("Input.dispatchMouseEvent", { type, x: event.x, y: event.y, button: "left", clickCount: 1 })),
            );
        } else if (event.type === "scroll") {
            // A wheel at the point: the page scrolls what is under it (an open panel's own list first), as a browser does.
            await page.cdp.send("Input.dispatchMouseEvent", { type: "mouseWheel", x: event.x, y: event.y, deltaX: event.dx ?? 0, deltaY: event.dy });
        } else {
            // Typing goes on without waiting for the page's answer: each key keeps its place on the connection, and the
            // next is sent at once (a key a round trip each was 87 ms on a 25 ms link). A failure is logged.
            const typed = event.type === "text" ? page.cdp.send("Input.insertText", { text: event.text }) : page.press(event.key, { follow: false });

            void typed.catch((error: unknown) => this.#options.log(`browser: a person's ${event.type === "text" ? "typing" : "key"} did not reach the page: ${String(error)}`));

            return null;
        }

        // Where the focus is matters after a tap (the panel brings the keyboard up, or a password field); a scroll leaves it.
        if (event.type !== "tap") {
            return null;
        }

        return await page.evaluate<{ editable: boolean; password: boolean }>(FOCUS_SCRIPT).catch(() => ({ editable: false, password: false }));
    }

    /** Open an address for the person (the panel's address bar, while they have it). */
    async navigateFor(url: string): Promise<void> {
        if (!this.#state.takenOver) {
            throw new Error("Take over Pi's browser first.");
        }

        await (await this.#ensure()).page.navigate(url);
    }

    /** Bring tab `number` (from 1) to the front for the person (the panel's tab strip). */
    async showTab(number: number): Promise<void> {
        this.#usedAt = Date.now();
        await this.#ensure();

        const tab = this.#tabs[number - 1];

        if (tab === undefined) {
            throw new Error(`There is no tab ${number}.`);
        }

        this.#front(tab);
        this.#set({});
    }
}
