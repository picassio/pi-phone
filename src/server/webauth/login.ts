/**
 * Signing a web account in (PP-632): the owner does it, in a real tab of the site's own browser shown in the Browser
 * panel of the session that asked (place `webauth:<site>`), by taking it over. The password and the second step go
 * from the owner's fingers to the page: never through a card, a tool, or Pi. Pi's `browser_*` tools keep acting on the
 * session's own browser meanwhile; none of them reaches this tab. When the owner says it is done, the site's work tab
 * checks the sign-in (`auth-check.ts`), the sign-in tab closes, and the profile keeps it.
 */
import type { Cdp } from "../browser/cdp.ts";
import type { BrowserPage, PictureOptions, StealthOptions } from "../browser/page.ts";
import type { BrowserEngine, EngineDownloads } from "../browser/pi-browser.ts";
import type { WebAuthProfiles } from "./profiles.ts";
import type { AuthState, WebSite } from "./types.ts";

/** The place a sign-in shows at in the Browser panel. */
export const signInPlace = (site: string): string => `webauth:${site}`;

/** How long a sign-in tab stays open without being finished. */
export const SIGN_IN_MS = 20 * 60_000;

/**
 * A view of a site's engine that has only the tabs it made: the sign-in's. The work tab, and the engine itself, are
 * never its to list or close.
 */
export class SignInEngine implements BrowserEngine {
    readonly #engine: BrowserEngine;
    readonly #mine = new Set<string>();
    readonly #made: (tab: string, using: boolean) => void;

    constructor(engine: BrowserEngine, made: (tab: string, using: boolean) => void) {
        this.#engine = engine;
        this.#made = made;
    }

    get label(): string {
        return this.#engine.label;
    }

    get popups(): boolean {
        return false;
    }

    get asksWindows(): boolean {
        return false;
    }

    watchWindows(): () => void {
        return () => {};
    }

    get local(): boolean {
        return false;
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

    /** Nothing a sign-in page downloads is kept. */
    get downloads(): EngineDownloads | undefined {
        return undefined;
    }

    get reopensToResize(): boolean {
        return this.#engine.reopensToResize;
    }

    get visibleOn(): string | undefined {
        return this.#engine.visibleOn;
    }

    async stealth(tab: string): Promise<StealthOptions | undefined> {
        return await this.#engine.stealth?.(tab);
    }

    async tabs(): Promise<string[]> {
        const all = await this.#engine.tabs();

        for (const tab of [...this.#mine]) {
            if (!all.includes(tab)) {
                this.#mine.delete(tab);
                this.#made(tab, false);
            }
        }

        return all.filter((tab) => this.#mine.has(tab));
    }

    async newTab(size?: { width: number; height: number }): Promise<string> {
        const tab = await this.#engine.newTab(size);

        this.#mine.add(tab);
        this.#made(tab, true);

        return tab;
    }

    connect(id: string): Promise<Cdp> {
        return this.#engine.connect(id);
    }

    async closeTab(id: string): Promise<void> {
        await this.#engine.closeTab(id);
        this.#mine.delete(id);
        this.#made(id, false);
    }

    /** Close the sign-in's tabs; the site's browser runs on. */
    async close(): Promise<void> {
        for (const tab of [...this.#mine]) {
            await this.closeTab(tab).catch(() => {});
        }
    }

    pdf(id: string, page: BrowserPage): Promise<Buffer> {
        return this.#engine.pdf(id, page);
    }

    picture(id: string, page: BrowserPage, quality: number, timeoutMs?: number, options?: PictureOptions): Promise<string> {
        return this.#engine.picture(id, page, quality, timeoutMs, options);
    }

    stage(): Promise<string> {
        return Promise.reject(new Error("A sign-in tab takes no uploads."));
    }
}

/** What a sign-in shows in: a browser of the Browser panel (the app's `PiBrowser`). */
export interface SignInBrowser {
    open(session: number, url: string): Promise<string>;
    close(): Promise<void>;
}

export type ShowSignIn = (engine: BrowserEngine, place: string, where: string, session: number) => SignInBrowser;

type Open = { site: WebSite; session: number; browser: SignInBrowser; timer: NodeJS.Timeout };

/** The sign-ins open now, one per site. */
export class SignIns {
    readonly #profiles: WebAuthProfiles;
    readonly #show: ShowSignIn;
    readonly #changed: () => void;
    readonly #open = new Map<string, Open>();

    /** `show`: a browser for the panel on `engine` (the app's); `changed`: the places the panel shows changed. */
    constructor(profiles: WebAuthProfiles, show: ShowSignIn, changed: () => void) {
        this.#profiles = profiles;
        this.#show = show;
        this.#changed = changed;
    }

    /** Open `site`'s sign-in page in session `session`'s Browser panel. One open already moves there. */
    async start(site: WebSite, session: number, machine: string): Promise<string> {
        await this.cancel(site.id);

        const engine = new SignInEngine(this.#profiles.engine(site.id), (tab, using) => this.#profiles.signInTab(site.id, tab, using));
        const browser = this.#show(engine, signInPlace(site.id), `${site.name} sign-in on ${machine}`, session);
        const timer = setTimeout(() => void this.cancel(site.id), SIGN_IN_MS);

        timer.unref();
        this.#open.set(site.id, { site, session, browser, timer });

        try {
            await browser.open(session, site.loginUrl);
        } catch (error) {
            await this.cancel(site.id);

            throw error;
        }

        this.#changed();

        return `${site.name}'s sign-in page is open in session ${session}'s Browser panel (Chrome on ${machine}, its own profile).`;
    }

    /** Check the sign-in (in the site's work tab, same profile): signed in, the sign-in tab closes; not, it stays. */
    async finish(siteId: string, check: () => Promise<AuthState>): Promise<AuthState> {
        const state = await check();

        if (state.signedIn) {
            await this.cancel(siteId);
        }

        return state;
    }

    /** Close a site's sign-in tab (its profile stays). */
    async cancel(siteId: string): Promise<void> {
        const open = this.#open.get(siteId);

        if (open === undefined) {
            return;
        }

        this.#open.delete(siteId);
        clearTimeout(open.timer);
        await open.browser.close().catch(() => {});
        this.#changed();
    }

    async cancelAll(): Promise<void> {
        for (const site of [...this.#open.keys()]) {
            await this.cancel(site);
        }
    }

    /** The browser a session's panel shows at `place`, while its sign-in is open there. */
    browserAt(place: string, session: number): SignInBrowser | undefined {
        const open = [...this.#open.values()].find((each) => signInPlace(each.site.id) === place && each.session === session);

        return open?.browser;
    }

    /** Each session showing a sign-in: its place. */
    places(): Record<string, string> {
        return Object.fromEntries([...this.#open.values()].map((open) => [String(open.session), signInPlace(open.site.id)]));
    }

    isOpen(siteId: string): boolean {
        return this.#open.has(siteId);
    }
}
