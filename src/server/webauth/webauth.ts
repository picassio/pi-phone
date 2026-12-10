/**
 * Web account providers (PP-631, PP-632; the setting `webauth.providers`, off by default): Pi talks to a site's model
 * through the owner's own account, signed in in a browser profile of its own (`profiles.ts`), as to an OpenAI-compatible
 * provider on 127.0.0.1 (`server.ts`), registered in memory as `webauth-<site>` (`custom-providers.ts`). Off, none of
 * it exists: no server, no provider, no Chrome.
 *
 * Each account answers one request at a time, rests after a 429, and counts its requests per day against the owner's
 * limit (`usage.ts`). Gemini now (`providers/gemini.ts`); ChatGPT and Claude come next (PP-633, PP-634).
 */
import { join } from "node:path";
import type { BrowserEngine } from "../browser/pi-browser.ts";
import { type ShowSignIn, SignIns } from "./login.ts";
import { WebAuthProfiles } from "./profiles.ts";
import { GeminiSite } from "./providers/gemini.ts";
import { type Backend, LoopbackServer } from "./server.ts";
import { type AuthState, type ChatEvent, type ChatMessage, type ChatTool, type SiteModel, WebAuthError, type WebSite } from "./types.ts";
import { WebAuthUsage } from "./usage.ts";

/** The provider id of a site in Pi: `webauth-gemini`. */
export const providerId = (site: string): string => `webauth-${site}`;

/** The sites there are, by id. */
export const SITES = ["gemini"] as const;

/** The default daily limit of requests per account (`webauth.dailyLimit`). */
export const DEFAULT_DAILY_LIMIT = 200;

/** How the app gives Pi a site's provider (`CustomProviders.registerLoopback`), and takes it away. */
export type Registrar = {
    register(id: string, options: { name: string; baseUrl: string; token: string; models: SiteModel[] }): Promise<void>;
    unregister(id: string): Promise<void>;
};

export type WebAuthOptions = {
    dataDir: string;
    /** A site's browser: a machine's Chrome in `webauthDir(site)` (the app's `MachineEngine`). */
    engine: (site: string) => BrowserEngine;
    /** The machine's name its browser runs on, for messages; throws when `webauth.machine` names none. */
    machineName: () => string;
    registrar: Registrar;
    /** The token hidden from what Pi and people read (`Secrets.hidden`): how to stop hiding it. */
    hide: (token: string) => () => void;
    show: ShowSignIn;
    placesChanged: () => void;
    dailyLimit: () => number;
    log: (line: string) => void;
    now?: () => number;
};

export class WebAuth implements Backend {
    readonly #options: WebAuthOptions;
    readonly profiles: WebAuthProfiles;
    readonly signIns: SignIns;
    readonly usage: WebAuthUsage;
    readonly #sites = new Map<string, WebSite>();
    #server: LoopbackServer | undefined;
    #unhide: (() => void) | undefined;

    constructor(options: WebAuthOptions) {
        this.#options = options;
        this.profiles = new WebAuthProfiles(options.engine);
        this.signIns = new SignIns(this.profiles, options.show, options.placesChanged);
        this.usage = new WebAuthUsage({ file: join(options.dataDir, "webauth-usage.json"), limit: options.dailyLimit, ...(options.now === undefined ? {} : { now: options.now }) });
        this.#sites.set("gemini", new GeminiSite(() => this.profiles.workTab("gemini"), options.now));
    }

    get running(): boolean {
        return this.#server !== undefined;
    }

    site(id: string): WebSite {
        const site = this.#sites.get(id.trim().toLowerCase());

        if (site === undefined) {
            throw new WebAuthError("request", `There is no web account site ${id}: ${[...this.#sites.keys()].join(", ")}.`);
        }

        return site;
    }

    /** Start the server and give Pi each site's provider. */
    async start(): Promise<void> {
        if (this.#server !== undefined) {
            return;
        }

        const server = new LoopbackServer(this, { log: this.#options.log });

        await server.start();
        this.#server = server;
        this.#unhide = this.#options.hide(server.token);

        for (const site of this.#sites.values()) {
            await this.#options.registrar.register(providerId(site.id), { name: `${site.name} (web account)`, baseUrl: server.baseUrl, token: server.token, models: site.models() });
        }

        this.#options.log(`webauth: serving ${[...this.#sites.keys()].join(", ")} on 127.0.0.1:${server.port}`);
    }

    /**
     * Take the providers away, stop the server, close the sign-ins, and stop the sites' Chromes (profiles stay), unless
     * `browsers` is false (the app stopping: they run on, as Pi's browser's do).
     */
    async stop({ browsers = true }: { browsers?: boolean } = {}): Promise<void> {
        const server = this.#server;

        this.#server = undefined;

        for (const site of this.#sites.values()) {
            await this.#options.registrar.unregister(providerId(site.id)).catch(() => {});
        }

        await server?.stop();
        this.#unhide?.();
        this.#unhide = undefined;
        await this.signIns.cancelAll();

        if (!browsers) {
            return;
        }

        await this.profiles.close([...this.#sites.keys()]).catch((error: unknown) => this.#options.log(`webauth: stopping its browsers: ${error instanceof Error ? error.message : String(error)}`));
    }

    models(): { id: string; owner: string }[] {
        return [...this.#sites.values()].flatMap((site) => site.models().map((model) => ({ id: model.id, owner: providerId(site.id) })));
    }

    #siteOfModel(model: string): WebSite {
        // Pi sends the model's id within its provider; a full `webauth-<site>/<id>` is taken too.
        const id = model.includes("/") ? model.slice(model.indexOf("/") + 1) : model;
        const site = [...this.#sites.values()].find((each) => each.models().some((one) => one.id === id));

        if (site === undefined) {
            throw new WebAuthError("request", `No web account model ${model}: ${this.models().map((each) => each.id).join(", ")}.`);
        }

        return site;
    }

    async *chat(model: string, messages: readonly ChatMessage[], options: { tools: readonly ChatTool[]; signal: AbortSignal }): AsyncGenerator<ChatEvent> {
        const site = this.#siteOfModel(model);

        if (this.signIns.isOpen(site.id)) {
            throw new WebAuthError("signin", `${site.name} is being signed in now: finish it first (app_action webauth.signInDone, site ${site.id}).`);
        }

        const release = await this.usage.acquire(site.id, options.signal);

        try {
            yield* site.chat(messages, options);
            this.usage.worked(site.id);
        } catch (error) {
            // The site's own 429 (the queue's refusals come before `try`): the account rests.
            if (error instanceof WebAuthError && error.kind === "limit") {
                const ms = this.usage.limited(site.id);

                throw new WebAuthError("limit", `${error.message} The ${site.name} account rests for ${Math.round(ms / 1000)} s.`, ms / 1000);
            }

            throw error;
        } finally {
            release();
        }
    }

    /** Open a site's sign-in in a session's Browser panel, for the owner to sign in there. */
    async signIn(siteId: string, session: number): Promise<string> {
        const site = this.site(siteId);
        const machine = this.#options.machineName();
        const opened = await this.signIns.start(site, session, machine);

        return [
            opened,
            "The owner signs in there: open the Browser panel of that session, tap Take over, and sign in to the Google account in the page (password and second step typed there, never in the chat).",
            `Then ask Pi to finish it: app_action webauth.signInDone with site ${site.id}.`,
        ].join(" ");
    }

    /** Check a site's sign-in now; signed in, its sign-in tab closes. */
    async signInDone(siteId: string): Promise<AuthState> {
        const site = this.site(siteId);

        return this.signIns.finish(site.id, () => site.check());
    }

    /** Whether each site is signed in, and its count today. */
    async status(): Promise<string> {
        const lines: string[] = [];

        for (const site of this.#sites.values()) {
            let state: string;

            try {
                const auth = await site.check();

                state = auth.signedIn ? "signed in" : `not signed in (${auth.why})`;
            } catch (error) {
                state = `not checked: ${error instanceof Error ? error.message : String(error)}`;
            }

            const rest = this.usage.resting(site.id);

            lines.push(
                `${site.name} (${providerId(site.id)}): ${state}; ${this.usage.today(site.id)} of ${this.#options.dailyLimit()} requests today${rest > 0 ? `; resting ${Math.ceil(rest / 1000)} s after a 429` : ""}${this.signIns.isOpen(site.id) ? "; its sign-in is open" : ""}.`,
            );
        }

        return lines.join("\n");
    }
}
