/**
 * Pi's browser per session (PP-13; the owner, 2026-10-20: "pi browser session are not stick with chat session"). Each
 * place (the phone, or a machine) has one browser engine, with one profile, so a sign-in there serves every session on
 * it. Each session sees only its own tabs there, through a `SessionEngine`: a view of the place's engine that lists,
 * makes, and closes the tabs it owns. Who owns which tab is kept in a file (`TabOwners`), so tabs keep their session
 * across a server restart. A tab nobody owns (one a page opened, or one from before) goes to the first session that
 * looks: that is the session whose page just opened it, since Pi reads the page right after each action.
 */
import { readFileSync, writeFileSync } from "node:fs";
import type { Cdp } from "./cdp.ts";
import type { BrowserPage, PictureOptions, StealthOptions } from "./page.ts";
import { type BrowserEngine, type BrowserSize, defaultSize, type EngineDownloads, type WindowAsk } from "./pi-browser.ts";
import type { TabMaker } from "../tab-render.ts";

/** Every member of `T`, its optional ones too, each as `T` has it (one that may be undefined still may). */
type EveryMember<T> = { [K in keyof Required<T>]: T[K] };

/** A tab's owner while a screenshot renders in it (PP-500): no session, so none takes it for its own or a page's window. */
export const RENDERING = 0;

/** Tabs for a screenshot in a place's engine (`tab-render.ts`): in its profile, owned by no session, closed after. */
export function renderTabs(engine: BrowserEngine, place: string, owners: TabOwners): TabMaker {
    return {
        newTab: async () => {
            const tab = await engine.newTab();

            owners.set(place, tab, RENDERING);

            return tab;
        },
        connect: (id) => engine.connect(id),
        closeTab: async (id) => {
            await engine.closeTab(id);
            owners.set(place, id, undefined);
        },
    };
}

/** Which session owns each tab, by place and tab id, kept in a JSON file. */
export class TabOwners {
    readonly #file: string | undefined;
    #owners: Record<string, Record<string, number>>;

    /** `file`: where to keep them, or undefined to keep them in memory only (tests). */
    constructor(file: string | undefined) {
        this.#file = file;
        this.#owners = {};

        if (file !== undefined) {
            try {
                const kept = JSON.parse(readFileSync(file, "utf8")) as unknown;

                if (kept !== null && typeof kept === "object") {
                    this.#owners = kept as Record<string, Record<string, number>>;
                }
            } catch {
                // None kept yet.
            }
        }
    }

    owner(place: string, tab: string): number | undefined {
        return this.#owners[place]?.[tab];
    }

    set(place: string, tab: string, session: number | undefined): void {
        const owners = { ...this.#owners[place] };

        if (session === undefined) {
            delete owners[tab];
        } else {
            owners[tab] = session;
        }

        this.#owners = { ...this.#owners, [place]: owners };
        this.#save();
    }

    /** Forget tabs the engine no longer has. */
    keepOnly(place: string, tabs: readonly string[]): void {
        const owners = this.#owners[place] ?? {};
        const gone = Object.keys(owners).filter((tab) => !tabs.includes(tab));

        if (gone.length > 0) {
            this.#owners = { ...this.#owners, [place]: Object.fromEntries(Object.entries(owners).filter(([tab]) => tabs.includes(tab))) };
            this.#save();
        }
    }

    #save(): void {
        if (this.#file !== undefined) {
            writeFileSync(this.#file, JSON.stringify(this.#owners));
        }
    }
}

/** The size each session's browser lays pages out at (PP-18), by `<place>#<session>`, kept in a JSON file. */
export class BrowserSizes {
    readonly #file: string | undefined;
    #sizes: Record<string, BrowserSize>;

    /** `file`: where to keep them, or undefined to keep them in memory only (tests). */
    constructor(file: string | undefined) {
        this.#file = file;
        this.#sizes = {};

        if (file !== undefined) {
            try {
                const kept = JSON.parse(readFileSync(file, "utf8")) as unknown;

                if (kept !== null && typeof kept === "object") {
                    this.#sizes = Object.fromEntries(Object.entries(kept).filter(([, size]) => size === "phone" || size === "desktop")) as Record<string, BrowserSize>;
                }
            } catch {
                // None kept yet.
            }
        }
    }

    /** A session's size at a place: the one it picked, else the place's (`defaultSize`). */
    of(key: string): BrowserSize {
        return this.#sizes[key] ?? defaultSize(BrowserSizes.#place(key));
    }

    /** Keep a size (the place's own, the default, is not written down), or forget a session's (`undefined`). */
    set(key: string, size: BrowserSize | undefined): void {
        const sizes = { ...this.#sizes };

        if (size === undefined || size === defaultSize(BrowserSizes.#place(key))) {
            delete sizes[key];
        } else {
            sizes[key] = size;
        }

        if (JSON.stringify(sizes) !== JSON.stringify(this.#sizes)) {
            this.#sizes = sizes;

            if (this.#file !== undefined) {
                writeFileSync(this.#file, JSON.stringify(sizes));
            }
        }
    }

    /** The place of a `<place>#<session>` key. */
    static #place(key: string): string {
        return key.slice(0, key.lastIndexOf("#"));
    }
}

/**
 * The sites each session's browser showed (PP-500, PP-504), by `<place>#<session>`: their origins, kept in a JSON file. A
 * screenshot of such a site renders with that place's sign-in (`signedInRender`). Kept across the browser's tabs closing
 * (the idle sweep, browser_close) and a server restart (an app update: the session's browser came back with one blank
 * tab, and its screenshots rendered without the sign-in), as the sign-ins themselves stay in the place's profile.
 */
export class BrowserSites {
    readonly #file: string | undefined;
    #sites: Record<string, string[]>;

    /** `file`: where to keep them, or undefined to keep them in memory only (tests). */
    constructor(file: string | undefined) {
        this.#file = file;
        this.#sites = {};

        if (file !== undefined) {
            try {
                const kept = JSON.parse(readFileSync(file, "utf8")) as unknown;

                if (kept !== null && typeof kept === "object") {
                    this.#sites = Object.fromEntries(
                        Object.entries(kept).flatMap(([key, origins]) =>
                            Array.isArray(origins) ? [[key, origins.filter((origin): origin is string => typeof origin === "string")]] : [],
                        ),
                    ) as Record<string, string[]>;
                }
            } catch {
                // None kept yet.
            }
        }
    }

    /** Whether the browser `key` showed a page of `origin`. */
    has(key: string, origin: string): boolean {
        return this.#sites[key]?.includes(origin) === true;
    }

    /** Keep that the browser `key` showed a page at `url` (a web page's; others, such as about:blank, are no site). */
    saw(key: string, url: string): void {
        if (!/^https?:/i.test(url) || !URL.canParse(url)) {
            return;
        }

        const origin = new URL(url).origin;

        if (!this.has(key, origin)) {
            this.#sites = { ...this.#sites, [key]: [...(this.#sites[key] ?? []), origin] };
            this.#save();
        }
    }

    /** Forget a browser's sites (its session archived or deleted). */
    forget(key: string): void {
        if (this.#sites[key] !== undefined) {
            const sites = { ...this.#sites };

            delete sites[key];
            this.#sites = sites;
            this.#save();
        }
    }

    #save(): void {
        if (this.#file !== undefined) {
            writeFileSync(this.#file, JSON.stringify(this.#sites));
        }
    }
}

/**
 * Where each session browses when it chose (PP-274): `phone` or `machine:<id>`, by session, kept in a JSON file. A
 * session that did not choose browses where it works (the phone, or its machine). A browser Pi attached to is not kept:
 * it lasts while the server runs.
 */
export class BrowserPlaces {
    readonly #file: string | undefined;
    #places: Record<string, string>;

    /** `file`: where to keep them, or undefined to keep them in memory only (tests). */
    constructor(file: string | undefined) {
        this.#file = file;
        this.#places = {};

        if (file !== undefined) {
            try {
                const kept = JSON.parse(readFileSync(file, "utf8")) as unknown;

                if (kept !== null && typeof kept === "object") {
                    this.#places = Object.fromEntries(
                        Object.entries(kept).filter(([, place]) => typeof place === "string" && (place === "phone" || /^machine:[^:]+$/.test(place))),
                    ) as Record<string, string>;
                }
            } catch {
                // None kept yet.
            }
        }
    }

    of(session: number): string | undefined {
        return this.#places[String(session)];
    }

    /** Every session's choice. */
    all(): Record<string, string> {
        return { ...this.#places };
    }

    /** Keep a session's choice, or forget it (`undefined`: it browses where it works again). */
    set(session: number, place: string | undefined): void {
        const places = { ...this.#places };

        if (place === undefined) {
            delete places[String(session)];
        } else {
            places[String(session)] = place;
        }

        if (JSON.stringify(places) !== JSON.stringify(this.#places)) {
            this.#places = places;

            if (this.#file !== undefined) {
                writeFileSync(this.#file, JSON.stringify(places));
            }
        }
    }
}

/**
 * One session's view of a place's engine: its own tabs only. Closing it closes those, never the engine. Everything else
 * is the engine's own: every member of `BrowserEngine`, the optional ones too (`EveryMember`, so one added there and not
 * here fails the type check). PP-625: `stealth()` and `keepsWindow` were not passed on, so every machine's pages in the
 * app went without stealth (a Pixel 8's identity, no preload, no hand's input), while the tests that used the machine's
 * engine itself passed.
 */
export class SessionEngine implements EveryMember<BrowserEngine> {
    readonly #engine: BrowserEngine;
    readonly #place: string;
    readonly #session: number;
    readonly #owners: TabOwners;

    constructor(engine: BrowserEngine, place: string, session: number, owners: TabOwners) {
        this.#engine = engine;
        this.#place = place;
        this.#session = session;
        this.#owners = owners;
    }

    get label(): string {
        return this.#engine.label;
    }

    get popups(): boolean {
        return this.#engine.popups;
    }

    get asksWindows(): boolean {
        return this.#engine.asksWindows;
    }

    /** Windows the pages of this session's tabs ask to open; the window's tab is this session's too (PP-249). */
    watchWindows(asked: (ask: WindowAsk) => boolean): () => void {
        return this.#engine.watchWindows((ask) => {
            if (this.#owners.owner(this.#place, ask.opener) !== this.#session || !asked(ask)) {
                return false;
            }

            this.#owners.set(this.#place, ask.tab, this.#session);

            return true;
        });
    }

    get local(): boolean {
        return this.#engine.local;
    }

    get actAsPhone(): boolean {
        return this.#engine.actAsPhone;
    }

    get oopif(): boolean {
        return this.#engine.oopif === true;
    }

    get wholePage(): boolean {
        return this.#engine.wholePage === true;
    }

    get grantsPermissions(): boolean {
        return this.#engine.grantsPermissions === true;
    }

    get downloads(): EngineDownloads | undefined {
        return this.#engine.downloads;
    }

    get reopensToResize(): boolean {
        return this.#engine.reopensToResize;
    }

    get visibleOn(): string | undefined {
        return this.#engine.visibleOn;
    }

    get keepsWindow(): boolean {
        return this.#engine.keepsWindow === true;
    }

    /** The engine's stealth for its page `tab`, if it has any (PP-619; per tab on the phone, PP-620): this session's tabs are its pages too. */
    async stealth(tab: string, on?: boolean): Promise<StealthOptions | undefined> {
        return await this.#engine.stealth?.(tab, on);
    }

    /** This session's tabs, oldest first: its own, and any nobody owns (taken now). */
    async tabs(): Promise<string[]> {
        const all = await this.#engine.tabs();

        this.#owners.keepOnly(this.#place, all);

        return all.filter((tab) => {
            const owner = this.#owners.owner(this.#place, tab);

            if (owner === undefined) {
                this.#owners.set(this.#place, tab, this.#session);

                return true;
            }

            return owner === this.#session;
        });
    }

    async newTab(size?: { width: number; height: number }, options?: { stealth?: boolean }): Promise<string> {
        const tab = await this.#engine.newTab(size, options);

        this.#owners.set(this.#place, tab, this.#session);

        return tab;
    }

    connect(id: string): Promise<Cdp> {
        return this.#engine.connect(id);
    }

    async closeTab(id: string): Promise<void> {
        await this.#engine.closeTab(id);
        this.#owners.set(this.#place, id, undefined);
    }

    /** Close this session's tabs; the engine, and other sessions' tabs, stay. */
    async close(): Promise<void> {
        for (const tab of await this.tabs()) {
            await this.closeTab(tab);
        }
    }

    pdf(id: string, page: BrowserPage): Promise<Buffer> {
        return this.#engine.pdf(id, page);
    }

    picture(id: string, page: BrowserPage, quality: number, timeoutMs?: number, options?: PictureOptions): Promise<string> {
        return this.#engine.picture(id, page, quality, timeoutMs, options);
    }

    stage(name: string, bytes: Uint8Array): Promise<string> {
        return this.#engine.stage(name, bytes);
    }
}
