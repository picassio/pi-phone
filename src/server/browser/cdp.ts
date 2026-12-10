/**
 * A Chrome DevTools Protocol connection to one page (`browser/pi-browser.ts`): over the app's WebView DevTools socket on
 * the phone (`\0webview_devtools_remote_<pid>`, the APK being debuggable), or to a Chrome's page target elsewhere (tests,
 * a computer). Commands answer by id; events go to listeners by method.
 */
import net from "node:net";
import WebSocket from "ws";

type Pending = { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void; method: string };

/** Where a page's DevTools endpoint is: a socket's name (abstract when it starts with \0) and a path, or a ws:// URL. */
export type CdpEndpoint = { socket: string; path: string } | { url: string };

export class CdpError extends Error {}

/** A command pi-phone never sends: it deletes what a browser profile keeps (`wipeOf`, PP-637). */
export class WipeRefused extends CdpError {}

/**
 * DevTools commands that delete a profile's stored data, whole or by origin (PP-637): never sent (`Cdp.send`). On
 * 2026-12-10 `Storage.clearCookies` and then `Storage.setCookies` (to put back the rest) wiped the 220 cookies of Pi's
 * browser's profile on tualh-laptop for good (PP-630). Every Storage command that clears or deletes is one.
 */
const WIPES: Readonly<Record<string, string>> = {
    "Network.clearBrowserCookies": "every cookie of the profile",
    "Network.clearBrowserCache": "the profile's cache",
    "DOMStorage.clear": "a site's whole local or session storage",
    "IndexedDB.clearObjectStore": "a site's IndexedDB store",
    "IndexedDB.deleteDatabase": "a site's IndexedDB database",
    "IndexedDB.deleteObjectStoreEntries": "entries of a site's IndexedDB store",
    "CacheStorage.deleteCache": "a site's cache",
    "CacheStorage.deleteEntry": "an entry of a site's cache",
    "Target.disposeBrowserContext": "a browser context with what it keeps",
};

/**
 * What a DevTools command would delete of a browser profile's stored data, in words; undefined for one that deletes
 * nothing (PP-637). `Storage.*` that clears or deletes (cookies, a site's data, shared storage, buckets, trust tokens);
 * the `WIPES`; `Storage.setCookies` with no cookie (with `Storage.clearCookies`, how the profile was wiped); and
 * `Network.deleteCookies` that names no cookie, or no site (`url` or `domain`).
 */
export function wipeOf(method: string, params: Record<string, unknown> = {}): string | undefined {
    if (/^Storage\.(clear|delete)/.test(method)) {
        return method === "Storage.clearCookies" ? "every cookie of the profile" : "a site's stored data";
    }

    if (method === "Storage.setCookies" && (!Array.isArray(params.cookies) || params.cookies.length === 0)) {
        return "no cookie (what is left after a profile's cookies are cleared)";
    }

    if (method === "Network.deleteCookies") {
        const named = typeof params.name === "string" && params.name !== "";
        const site = (typeof params.url === "string" && params.url !== "") || (typeof params.domain === "string" && params.domain !== "");

        return named && site ? undefined : "cookies not named by name and site";
    }

    return WIPES[method];
}

type Message = { id?: number; result?: Record<string, unknown>; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };

export class Cdp {
    readonly #ws: WebSocket;
    readonly #pending = new Map<number, Pending>();
    readonly #listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
    /**
     * A page's session on a browser's connection (`attach`, PP-274): its connection and session id; its commands carry
     * the id, and the connection gives it what carries it. Undefined for a connection of its own.
     */
    readonly #on: { root: Cdp; sessionId: string } | undefined;
    /** A browser connection's page sessions, by id. */
    readonly #sessions = new Map<string, Cdp>();
    /** Sessions this one attached by itself (`adopt`: a page's frames in other processes), ended with it. */
    readonly #children = new Set<Cdp>();
    /** The session that attached this one (`adopt`), which detaches it; undefined for one the root attached. */
    #parent: Cdp | undefined;
    #next = 1;
    #closed = false;
    /** Called once when the connection ends, for whatever reason. */
    onClose: (() => void) | undefined;
    /**
     * Told of every command on this connection and its page sessions (a browser connection's; PP-636, the relay's audit):
     * its method, the page session it went on (undefined: the browser's), and why it was refused (PP-637) when it was.
     */
    audit: ((method: string, sessionId: string | undefined, refused?: string) => void) | undefined;

    private constructor(ws: WebSocket, on?: { root: Cdp; sessionId: string }) {
        this.#ws = ws;
        this.#on = on;

        if (on !== undefined) {
            return;
        }

        ws.on("message", (raw) => this.#message(String(raw)));
        ws.on("close", () => this.#ended(new CdpError("The browser's connection closed.")));
        ws.on("error", (error) => this.#ended(new CdpError(`The browser's connection failed: ${error.message}`)));
        this.on("Target.detachedFromTarget", (params) => {
            const session = this.#sessions.get(String(params.sessionId));

            if (session !== undefined) {
                session.#ended(new CdpError("The page's session ended."));
            }
        });
    }

    /**
     * A page of this browser connection as a connection of its own (`Target.attachToTarget`, flattened): what a
     * browser's DevTools give when only its browser endpoint is open, as Chrome's `chrome://inspect/#remote-debugging`
     * opt-in does (PP-274). Closing it detaches; it ends with the page or the connection.
     */
    async attach(targetId: string): Promise<Cdp> {
        const { sessionId } = await this.send<{ sessionId: string }>("Target.attachToTarget", { targetId, flatten: true });
        const session = new Cdp(this.#ws, { root: this, sessionId });

        this.#sessions.set(sessionId, session);

        return session;
    }

    /**
     * A session this connection attached by itself (`Target.setAutoAttach`, flattened: `Target.attachedToTarget`), as a
     * connection of its own: a frame of the page in another process (PP-376). Its messages come on the same WebSocket;
     * it ends when it is detached, or with this one.
     */
    adopt(sessionId: string): Cdp {
        const root = this.#on?.root ?? this;
        const session = new Cdp(this.#ws, { root, sessionId });

        session.#parent = this;
        root.#sessions.set(sessionId, session);
        this.#children.add(session);
        // A child of a page session is detached on that session (not the root's): its event comes there.
        const off = this.on("Target.detachedFromTarget", (params) => {
            if (String(params.sessionId) === sessionId) {
                off();
                session.#ended(new CdpError("The frame's session ended."));
            }
        });

        return session;
    }

    /** Connect to a page's DevTools endpoint; rejects with why it could not. */
    static connect(endpoint: CdpEndpoint, timeoutMs = 10_000): Promise<Cdp> {
        const ws =
            "url" in endpoint
                ? new WebSocket(endpoint.url, { perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 })
                : new WebSocket(`ws://localhost${endpoint.path}`, {
                      perMessageDeflate: false,
                      maxPayload: 64 * 1024 * 1024,
                      createConnection: () => net.connect(endpoint.socket),
                  });

        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                ws.terminate();
                reject(new CdpError("The browser did not answer within 10 seconds."));
            }, timeoutMs);

            ws.once("open", () => {
                clearTimeout(timer);
                resolve(new Cdp(ws));
            });
            ws.once("error", (error) => {
                clearTimeout(timer);
                reject(new CdpError(`Could not reach the browser: ${error.message}`));
            });
        });
    }

    get closed(): boolean {
        return this.#closed;
    }

    /** A page session's id on its browser connection (`attach`, `adopt`); undefined for a connection of its own. */
    get sessionId(): string | undefined {
        return this.#on?.sessionId;
    }

    /** Send a command; resolves with its result, or rejects with the protocol's error. */
    send<T extends Record<string, unknown> = Record<string, unknown>>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
        if (this.#closed) {
            return Promise.reject(new CdpError("The browser's connection is closed."));
        }

        // Every command pi-phone sends comes here, on every engine (the phone's WebView, a machine's Chrome, one
        // attached, a page session or a frame's): one that deletes a profile's stored data never goes (PP-637).
        const wipe = wipeOf(method, params);
        const root = this.#on?.root ?? this;

        root.audit?.(method, this.#on?.sessionId, wipe);

        if (wipe !== undefined) {
            return Promise.reject(new WipeRefused(`pi-phone does not send ${method}: it deletes ${wipe}, which cannot be undone. Nothing was sent (PP-637).`));
        }

        const id = this.#id();

        return new Promise<T>((resolve, reject) => {
            const timer = setTimeout(() => {
                this.#pending.delete(id);
                reject(new CdpError(`${method} took longer than ${Math.round(timeoutMs / 1000)} seconds.`));
            }, timeoutMs);

            this.#pending.set(id, {
                method,
                resolve: (value) => {
                    clearTimeout(timer);
                    resolve(value as T);
                },
                reject: (error) => {
                    clearTimeout(timer);
                    reject(error);
                },
            });
            this.#ws.send(JSON.stringify({ id, method, params, ...(this.#on === undefined ? {} : { sessionId: this.#on.sessionId }) }));
        });
    }

    /** A command's number, unique on the connection (a page session's are its browser connection's). */
    #id(): number {
        return this.#on === undefined ? this.#next++ : this.#on.root.#id();
    }

    /** Hear an event; returns how to stop. */
    on(method: string, listener: (params: Record<string, unknown>) => void): () => void {
        const set = this.#listeners.get(method) ?? new Set();

        set.add(listener);
        this.#listeners.set(method, set);

        return () => set.delete(listener);
    }

    close(): void {
        if (this.#closed) {
            return;
        }

        if (this.#on === undefined) {
            this.#ws.close();
        } else {
            // A page session: the page and the browser stay. One a session attached by itself is detached there.
            void (this.#parent ?? this.#on.root).send("Target.detachFromTarget", { sessionId: this.#on.sessionId }).catch(() => {});
        }

        this.#ended(new CdpError("The browser's connection closed."));
    }

    #message(raw: string): void {
        let message: Message;

        try {
            message = JSON.parse(raw) as Message;
        } catch {
            return;
        }

        this.#deliver(message);
    }

    #deliver(message: Message): void {
        // A page session's answer or event, on its browser's connection.
        if (this.#on === undefined && typeof message.sessionId === "string") {
            const session = this.#sessions.get(message.sessionId);

            if (session !== undefined) {
                session.#deliver({ ...message, sessionId: undefined });
            }

            return;
        }

        if (typeof message.id === "number") {
            const pending = this.#pending.get(message.id);

            if (pending !== undefined) {
                this.#pending.delete(message.id);

                if (message.error !== undefined) {
                    pending.reject(new CdpError(`${pending.method}: ${message.error.message ?? "failed"}`));
                } else {
                    pending.resolve(message.result ?? {});
                }
            }

            return;
        }

        if (typeof message.method === "string") {
            for (const listener of this.#listeners.get(message.method) ?? []) {
                listener(message.params ?? {});
            }
        }
    }

    #ended(error: Error): void {
        if (this.#closed) {
            return;
        }

        this.#closed = true;

        for (const pending of this.#pending.values()) {
            pending.reject(error);
        }

        this.#pending.clear();
        if (this.#on !== undefined) {
            this.#on.root.#sessions.delete(this.#on.sessionId);
        }

        if (this.#parent !== undefined) {
            this.#parent.#children.delete(this);
        }

        // A browser connection's end is its page sessions' too, and a session's end its frames' sessions'.
        for (const session of [...this.#sessions.values(), ...this.#children]) {
            session.#ended(error);
        }

        this.onClose?.();
    }
}
