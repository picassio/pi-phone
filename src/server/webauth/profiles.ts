/**
 * Each web account site's browser (PP-632): a Chrome of its own on the machine the owner chose (`webauth.machine`), on a
 * profile of its own that lasts (`~/.pi/mobile/webauth/<site>/profile` there), as a window, never headless (Google
 * refuses to sign in a headless Chrome). It is Pi's browser's engine (`MachineEngine`) with another folder, so Pi's
 * browser and its sessions never see it: no tab of it is in `TabOwners`, and no `browser_*` tool reaches it.
 *
 * Requests run in one work tab per site, kept open (no tab per request), in a world of its own the page cannot see
 * (`Page.createIsolatedWorld`): the page's DOM and its cookies, not its scripts' globals.
 */
import type { BrowserEngine } from "../browser/pi-browser.ts";
import type { Cdp } from "../browser/cdp.ts";
import type { Cookie } from "./auth-check.ts";

/** The folder of a site's browser under the machine's home. */
export const webauthDir = (site: string): string => `.pi/mobile/webauth/${site}`;

/** The name of the world requests run in: not the page's, so its scripts see none of it. */
const WORLD = "pi-webauth";

/** What a site's provider needs of its work tab (a fake in tests). */
export interface SiteTab {
    /** The tab's address now. */
    url(): Promise<string>;
    /** Load `url`, and wait until its document is complete (30 s at most). */
    navigate(url: string): Promise<void>;
    /** Run `expression` in the tab's own world (not the page's): its value, as JSON allows; a promise is awaited. */
    evaluate<T>(expression: string): Promise<T>;
    /** The cookies the tab would send to `urls`. */
    cookies(urls: readonly string[]): Promise<Cookie[]>;
}

/** A tab of a site's Chrome, over DevTools. */
export class CdpTab implements SiteTab {
    readonly #cdp: Cdp;
    #world: number | undefined;
    /** Put a file where the tab's Chrome reads it (its engine's `stage`): its path there. */
    readonly #stage: ((name: string, bytes: Uint8Array) => Promise<string>) | undefined;

    constructor(cdp: Cdp, stage?: (name: string, bytes: Uint8Array) => Promise<string>) {
        this.#cdp = cdp;
        this.#stage = stage;
    }

    get closed(): boolean {
        return this.#cdp.closed;
    }

    close(): void {
        this.#cdp.close();
    }

    async url(): Promise<string> {
        return this.evaluate<string>("location.href");
    }

    async navigate(url: string): Promise<void> {
        await this.#cdp.send("Page.navigate", { url });
        this.#world = undefined;

        const until = Date.now() + 30_000;

        for (;;) {
            try {
                if ((await this.evaluate<string>("document.readyState")) === "complete") {
                    return;
                }
            } catch {
                // The new document is not there yet.
            }

            if (Date.now() > until) {
                throw new Error(`${url} did not finish loading within 30 seconds.`);
            }

            await new Promise((resolve) => setTimeout(resolve, 200));
        }
    }

    async #worldId(): Promise<number> {
        if (this.#world === undefined) {
            const tree = await this.#cdp.send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree");

            this.#world = (await this.#cdp.send<{ executionContextId: number }>("Page.createIsolatedWorld", { frameId: tree.frameTree.frame.id, worldName: WORLD })).executionContextId;
        }

        return this.#world;
    }

    async evaluate<T>(expression: string): Promise<T> {
        // A world is gone with its document (a navigation, a reload): made again once.
        for (let attempt = 0; ; attempt++) {
            const contextId = await this.#worldId();

            try {
                const answer = await this.#cdp.send<{ result: { value?: unknown }; exceptionDetails?: { text?: string; exception?: { description?: string } } }>("Runtime.evaluate", {
                    expression,
                    contextId,
                    returnByValue: true,
                    awaitPromise: true,
                });

                if (answer.exceptionDetails !== undefined) {
                    throw new Error(answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text ?? "The tab's script failed.");
                }

                return answer.result.value as T;
            } catch (error) {
                if (attempt === 0 && /context|destroyed/i.test(error instanceof Error ? error.message : String(error))) {
                    this.#world = undefined;
                    continue;
                }

                throw error;
            }
        }
    }

    async cookies(urls: readonly string[]): Promise<Cookie[]> {
        return (await this.#cdp.send<{ cookies: Cookie[] }>("Network.getCookies", { urls })).cookies;
    }

    /** Type `text` where the page's focus is, as a keyboard's input does (PP-667, Muse's composer). */
    async insertText(text: string): Promise<void> {
        await this.#cdp.send("Input.insertText", { text });
    }

    /** Its DevTools connection: the network recorder of a site tool's learning run listens on it (PP-670). */
    get network(): Cdp {
        return this.#cdp;
    }

    /** Press a key where the page's focus is. */
    async press(key: "Enter" | "Escape" | "Tab"): Promise<void> {
        const code = key === "Enter" ? 13 : key === "Tab" ? 9 : 27;

        await this.#cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key, code: key, windowsVirtualKeyCode: code, ...(key === "Enter" ? { text: "\r" } : {}) });
        await this.#cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: key, windowsVirtualKeyCode: code });
    }

    /** A real mouse click at `x`, `y` (CSS pixels in view): a page that ignores a script's click takes it. */
    async click(x: number, y: number): Promise<void> {
        for (const type of ["mouseMoved", "mousePressed", "mouseReleased"]) {
            await this.#cdp.send("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1 });
        }
    }

    /**
     * Give files to the page as a person choosing them does (PP-673: Muse takes no files a script puts in its file box):
     * put where Chrome reads them, then a real click at `at` with the file chooser caught, and the files given to the
     * field it opened; no click, or none opened, to the file box `field` finds (an expression of an element). Answers
     * how many were given, or -1 when nothing took them.
     */
    async chooseFiles(at: { x: number; y: number } | null, files: readonly { name: string; data: Uint8Array }[], field = 'document.querySelector(\'input[type="file"]\')'): Promise<number> {
        if (this.#stage === undefined) {
            throw new Error("This tab cannot be given files.");
        }

        const paths: string[] = [];

        for (const file of files) {
            paths.push(await this.#stage(file.name, file.data));
        }

        if (at !== null) {
            let off = () => {};
            const opened = new Promise<{ backendNodeId: number } | undefined>((resolve) => {
                const timer = setTimeout(() => resolve(undefined), 3000);

                off = this.#cdp.on("Page.fileChooserOpened", (params) => {
                    clearTimeout(timer);
                    resolve(params as { backendNodeId: number });
                });
            });
            let chooser: { backendNodeId: number } | undefined;

            // Page's events (the chooser opened) come only with its domain on.
            await this.#cdp.send("Page.enable", {});
            await this.#cdp.send("Page.setInterceptFileChooserDialog", { enabled: true });

            try {
                await this.click(at.x, at.y);
                chooser = await opened;
            } finally {
                off();
                await this.#cdp.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
            }

            if (chooser !== undefined) {
                await this.#cdp.send("DOM.setFileInputFiles", { files: paths, backendNodeId: chooser.backendNodeId });

                return paths.length;
            }
        }

        const node = await this.#cdp.send<{ result: { objectId?: string; subtype?: string } }>("Runtime.evaluate", { expression: field, contextId: await this.#worldId() });

        if (node.result.objectId === undefined || node.result.subtype === "null") {
            return -1;
        }

        await this.#cdp.send("DOM.setFileInputFiles", { files: paths, objectId: node.result.objectId });

        return paths.length;
    }

    /**
     * Hear the page's `blob:` responses from now on (PP-667: Muse's files reach its page only as blobs): each one's
     * address, type and size, until `stop`; and the bytes the page received meanwhile (its sockets' frames, its loads),
     * which show a file still coming before its blob is made (PP-672).
     */
    async hearBlobs(): Promise<{ heard(): { url: string; mimeType: string; size: number }[]; received(): number; stop(): void }> {
        const heard: { url: string; mimeType: string; size: number }[] = [];
        let received = 0;
        const frames = this.#cdp.on("Network.webSocketFrameReceived", (params) => {
            const payload = (params.response as { opcode?: number; payloadData?: string } | undefined)?.payloadData ?? "";

            // A binary frame's payload comes as base64.
            received += (params.response as { opcode?: number } | undefined)?.opcode === 2 ? Math.floor((payload.length * 3) / 4) : payload.length;
        });
        const data = this.#cdp.on("Network.dataReceived", (params) => {
            received += Number(params.dataLength) || 0;
        });
        const responses = this.#cdp.on("Network.responseReceived", (params) => {
            const response = params.response as { url?: string; mimeType?: string; headers?: Record<string, string> } | undefined;

            if (typeof response?.url === "string" && response.url.startsWith("blob:") && !heard.some((each) => each.url === response.url)) {
                const length = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === "content-length")?.[1];

                heard.push({ url: response.url, mimeType: response.mimeType ?? "", size: Number(length) || 0 });
            }
        });

        await this.#cdp.send("Network.enable", {});

        return {
            heard: () => [...heard],
            received: () => received,
            stop: () => {
                frames();
                data();
                responses();
            },
        };
    }
}

/**
 * The sites' browsers: each one's engine (made by the app: a machine's Chrome in `webauthDir(site)`), and its work tab,
 * which is the first of its tabs that no sign-in uses (the blank tab Chrome starts with, or the one kept from before).
 */
export class WebAuthProfiles {
    readonly #make: (site: string) => BrowserEngine;
    readonly #engines = new Map<string, BrowserEngine>();
    readonly #work = new Map<string, { id: string; tab: CdpTab }>();
    /** The tabs sign-ins use (`login.ts`), by site: never a work tab. */
    readonly #signIns = new Map<string, Set<string>>();

    constructor(make: (site: string) => BrowserEngine) {
        this.#make = make;
    }

    engine(site: string): BrowserEngine {
        let engine = this.#engines.get(site);

        if (engine === undefined) {
            engine = this.#make(site);
            this.#engines.set(site, engine);
        }

        return engine;
    }

    /** Keep a tab out of the work tabs while a sign-in uses it. */
    signInTab(site: string, tab: string, using: boolean): void {
        const tabs = this.#signIns.get(site) ?? new Set<string>();

        if (using) {
            tabs.add(tab);
        } else {
            tabs.delete(tab);
        }

        this.#signIns.set(site, tabs);
    }

    /** The site's work tab, connected: kept open between requests. */
    async workTab(site: string): Promise<CdpTab> {
        const engine = this.engine(site);
        const known = this.#work.get(site);
        const tabs = await engine.tabs();

        if (known !== undefined && !known.tab.closed && tabs.includes(known.id)) {
            return known.tab;
        }

        known?.tab.close();
        this.#work.delete(site);

        const busy = this.#signIns.get(site) ?? new Set<string>();
        const id = tabs.find((tab) => !busy.has(tab)) ?? (await engine.newTab({ width: 1280, height: 800 }));
        const tab = new CdpTab(await engine.connect(id), (name, bytes) => engine.stage(name, bytes));

        this.#work.set(site, { id, tab });

        return tab;
    }

    /**
     * A fresh work tab for `site` (PP-677: a renderer kept busy for good only goes with its tab), its profile and sign-in
     * kept: `tab`, a new tab of the same Chrome, then the old work tab closed (never one a sign-in uses); `chrome`, the
     * site's Chrome stopped (found by its folder, so one that hangs too) and started again with its profile.
     */
    async renewWorkTab(site: string, how: "tab" | "chrome"): Promise<CdpTab> {
        const known = this.#work.get(site);

        this.#work.delete(site);
        known?.tab.close();

        if (how === "chrome") {
            const engine = this.#engines.get(site);

            this.#engines.delete(site);
            await engine?.close();

            return this.workTab(site);
        }

        const engine = this.engine(site);
        const id = await engine.newTab({ width: 1280, height: 800 });

        if (known !== undefined && known.id !== id && !(this.#signIns.get(site)?.has(known.id) ?? false)) {
            await engine.closeTab(known.id).catch(() => {});
        }

        const tab = new CdpTab(await engine.connect(id), (name, bytes) => engine.stage(name, bytes));

        this.#work.set(site, { id, tab });

        return tab;
    }

    /**
     * Stop these sites' Chromes (their profiles stay): one started before the app (it runs on across restarts) too, as
     * the engine's stop finds it by its folder.
     */
    async close(sites: readonly string[]): Promise<void> {
        for (const site of sites) {
            const engine = this.engine(site);

            this.#work.get(site)?.tab.close();
            this.#work.delete(site);
            this.#engines.delete(site);
            await engine.close();
        }
    }
}
