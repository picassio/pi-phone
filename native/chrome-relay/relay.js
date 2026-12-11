/**
 * pi-phone's Chrome relay (PP-636): the extension's core, without Chrome's globals, so tests drive it with a fake
 * `chrome.debugger` and a fake WebSocket. `background.js` wires it to the real ones.
 *
 * It speaks DevTools' own messages with pi-phone, through the relay host on this machine (127.0.0.1 only): pi-phone's
 * `Cdp` sees a browser's connection, with tabs as page sessions (`Target.attachToTarget`, flattened). The rules:
 * - Every tab is announced (a stable target id of its own) without the debugger: Chrome's "started debugging" bar shows
 *   only on a tab Pi is using, from its first command, and goes after `IDLE_MS` without one (the debugger detached).
 * - Pi sees and drives only its tabs: those it opened, the one the person gave it (after pi-phone's card), and windows
 *   their pages opened. Any other tab is refused by name.
 * - Commands that delete a profile's stored data, or read its cookies or storage, are refused here too (PP-637).
 * - Cancel on Chrome's bar takes that tab back from Pi; Stop (the popup) takes every tab back and disconnects.
 * - Every command is noted (who, which tab, which method, when): the popup shows the newest.
 * - Each Chrome profile it is loaded in is a profile of its own to the host (PP-642): a random id kept in this profile's
 *   `chrome.storage.local` (`instance`) and the name the person gives it in the popup (`label`; Chrome tells an extension
 *   no profile's name, and an email would need `identity.email`, which it does not ask for). The host keeps every
 *   profile connected and tells each whether pi-phone uses it (`Relay.state`).
 * - A connection the host refuses is tried again later and later (`BACKOFF_MS`, doubled up to `BACKOFF_MAX_MS`):
 *   Chrome logs each refused WebSocket in chrome://extensions, so it does not try every 2 seconds.
 */

/** Where the relay host listens on this machine: pi-phone's relay machine tool starts it there (`relay-engine.ts`). */
export const RELAY_PORT = 47913;
/** A tab unused this long is let go: its debugger detaches, and Chrome's bar goes. */
export const IDLE_MS = 120_000;
/** The notes kept for the popup. */
export const AUDIT_MAX = 200;
/** After a connection the host refused (or that closed before it opened): wait this long, doubled each time, before the next. */
export const BACKOFF_MS = 4000;
export const BACKOFF_MAX_MS = 300_000;
/** The profile's name, at most. */
export const LABEL_MAX = 60;
const VERSION = "2";
const CONTEXT = "pi-relay";

/** What a page's DevTools may never be asked through the relay: deleting stored data (PP-637) or reading it. */
const REFUSED = {
    "Network.clearBrowserCookies": "deletes every cookie",
    "Network.clearBrowserCache": "deletes the cache",
    "DOMStorage.clear": "deletes a site's storage",
    "IndexedDB.clearObjectStore": "deletes a site's data",
    "IndexedDB.deleteDatabase": "deletes a site's data",
    "IndexedDB.deleteObjectStoreEntries": "deletes a site's data",
    "CacheStorage.deleteCache": "deletes a site's cache",
    "CacheStorage.deleteEntry": "deletes a site's cache",
    "Target.disposeBrowserContext": "deletes a browser context",
    "Network.getCookies": "reads cookies",
    "Network.getAllCookies": "reads cookies",
    "Storage.getCookies": "reads cookies",
    "Page.getCookies": "reads cookies",
    "DOMStorage.getDOMStorageItems": "reads a site's storage",
    "IndexedDB.requestData": "reads a site's storage",
    "IndexedDB.requestDatabase": "reads a site's storage",
    "IndexedDB.requestDatabaseNames": "reads a site's storage",
    "IndexedDB.getMetadata": "reads a site's storage",
    "CacheStorage.requestEntries": "reads a site's cache",
    "CacheStorage.requestCachedResponse": "reads a site's cache",
    "CacheStorage.requestCacheNames": "reads a site's cache",
    "Storage.getSharedStorageEntries": "reads a site's storage",
};

/** Why the relay does not pass a command on, or undefined when it may go. */
export function refusalOf(method, params = {}) {
    if (/^Storage\.(clear|delete)/.test(method)) {
        return "deletes stored data";
    }

    if (method === "Storage.setCookies" && (!Array.isArray(params.cookies) || params.cookies.length === 0)) {
        return "deletes cookies";
    }

    if (method === "Network.deleteCookies" && !(typeof params.name === "string" && params.name !== "" && ((typeof params.url === "string" && params.url !== "") || (typeof params.domain === "string" && params.domain !== "")))) {
        return "deletes cookies not named by name and site";
    }

    return REFUSED[method];
}

/** Whether Pi may use a tab at this address: a web page or a blank one, never Chrome's own pages or an extension's. */
export const usable = (url) => url === undefined || url === "" || /^(https?|file):|^about:blank/.test(url);

const hex = (bytes) => [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/**
 * The relay. `chrome`: the extension APIs it uses (debugger, tabs, windows, storage, action); `WebSocket` and `fetch`;
 * `userAgent`: the browser's. Returns its controls (`start`, `stop`, `resume`, `status`) and its handlers, which
 * `background.js` gives Chrome's events.
 */
export function createRelay({ chrome, WebSocket, fetch, userAgent = "", random = () => crypto.getRandomValues(new Uint8Array(8)), port = RELAY_PORT, idleMs = IDLE_MS, backoffMs = BACKOFF_MS, now = () => Date.now(), log = () => {} }) {
    /** tabId → { targetId, attached, attaching, sessions: Set, idle } */
    const tabs = new Map();
    /** A page session pi-phone attached (`Target.attachToTarget`) → its tab. */
    const sessions = new Map();
    /** Chrome's own sessions of a tab's frames and workers (auto-attached) → the tab. */
    const children = new Map();
    /** The tabs Pi may use. */
    const pi = new Set();
    const audit = [];
    let socket;
    let stopped = false;
    let who = "pi-phone";
    let nextSession = 1;
    let instance = "";
    /** The name the person gave this profile in the popup, or "" (its default then: "Profile " and 4 of its id). */
    let label = "";
    /** What the host said of pi-phone's use (`Relay.state`): whether this profile is the one, who uses it, which one is. */
    let use = { selected: false, who: null, using: null };
    /** Connections refused in a row, and when the next may be tried. */
    let failures = 0;
    let notBefore = 0;
    let ready;

    const newId = () => hex(random()).toUpperCase().padEnd(16, "0");

    /** The tab ids that stay a tab's for its life, kept across the worker's restarts (`storage.session`). */
    async function load() {
        const kept = await chrome.storage.session.get(["targets", "pi"]);
        const local = await chrome.storage.local.get(["stopped", "instance", "label"]);

        stopped = local.stopped === true;
        instance = typeof local.instance === "string" ? local.instance : newId();
        label = typeof local.label === "string" ? cleanLabel(local.label) : "";

        if (local.instance !== instance) {
            await chrome.storage.local.set({ instance });
        }

        for (const [tabId, targetId] of Object.entries(kept.targets ?? {})) {
            tabs.set(Number(tabId), { targetId, attached: false, sessions: new Set() });
        }

        for (const tabId of kept.pi ?? []) {
            pi.add(Number(tabId));
        }

        for (const tab of await chrome.tabs.query({})) {
            announce(tab.id);
        }

        // A tab kept from before that is gone now.
        const open = new Set((await chrome.tabs.query({})).map((tab) => tab.id));

        for (const tabId of [...tabs.keys()]) {
            if (!open.has(tabId)) {
                tabs.delete(tabId);
                pi.delete(tabId);
            }
        }

        await keep();
    }

    function keep() {
        return chrome.storage.session.set({ targets: Object.fromEntries([...tabs].map(([tabId, tab]) => [tabId, tab.targetId])), pi: [...pi] });
    }

    /** A tab's entry, its target id given the first time it is seen. */
    function announce(tabId) {
        let tab = tabs.get(tabId);

        if (tab === undefined) {
            tab = { targetId: newId(), attached: false, sessions: new Set() };
            tabs.set(tabId, tab);
        }

        return tab;
    }

    const tabOfTarget = (targetId) => [...tabs].find(([, tab]) => tab.targetId === targetId)?.[0];
    const cleanLabel = (text) => String(text).replace(/[\u0000-\u001f\u007f\s]+/g, " ").trim().slice(0, LABEL_MAX);
    /** This profile's name as pi-phone shows it. */
    const shownLabel = () => (label === "" ? `Profile ${instance.slice(0, 4)}` : label);

    function send(message) {
        if (socket !== undefined && socket.readyState === 1) {
            socket.send(JSON.stringify(message));
        }
    }

    function note(tabId, method, refused) {
        const info = tabs.get(tabId);

        audit.push({ at: Date.now(), who, tab: info?.targetId ?? "", url: info?.url ?? "", method, ...(refused === undefined ? {} : { refused }) });
        audit.splice(0, Math.max(0, audit.length - AUDIT_MAX));
    }

    function badge(tabId) {
        const tab = tabs.get(tabId);
        const on = tab !== undefined && tab.attached;

        void chrome.action.setBadgeText({ tabId, text: on ? "Pi" : "" }).catch(() => {});

        if (on) {
            void chrome.action.setBadgeBackgroundColor({ tabId, color: "#C2410C" }).catch(() => {});
        }
    }

    /** A tab's sessions end (it closed, Pi let it go, the person took it back): pi-phone hears it of each. */
    function endSessions(tabId, reason) {
        const tab = tabs.get(tabId);

        if (tab === undefined) {
            return;
        }

        for (const sessionId of tab.sessions) {
            sessions.delete(sessionId);
            send({ method: "Target.detachedFromTarget", params: { sessionId, targetId: tab.targetId, reason } });
        }

        tab.sessions.clear();

        for (const [child, owner] of [...children]) {
            if (owner === tabId) {
                children.delete(child);
            }
        }
    }

    async function detach(tabId, reason) {
        const tab = tabs.get(tabId);

        if (tab === undefined) {
            return;
        }

        clearTimeout(tab.idle);
        tab.idle = undefined;
        endSessions(tabId, reason);

        if (tab.attached) {
            tab.attached = false;
            await chrome.debugger.detach({ tabId }).catch(() => {});
        }

        badge(tabId);
    }

    /** The debugger on a tab, at its first command: attached and checked (its frame tree answers). */
    async function attached(tabId) {
        const tab = announce(tabId);

        if (tab.attached) {
            return;
        }

        tab.attaching ??= (async () => {
            try {
                await chrome.debugger.attach({ tabId }, "1.3");
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);

                throw new Error(/already attached|Another debugger/i.test(message) ? "Another debugger (DevTools, or another extension) is attached to that tab: close it there, then try again." : `Chrome would not let the relay debug that tab: ${message}`);
            }

            try {
                // The probe: a debugger that does not answer is no debugger.
                await chrome.debugger.sendCommand({ tabId }, "Page.getFrameTree", {});
            } catch (error) {
                await chrome.debugger.detach({ tabId }).catch(() => {});

                throw new Error(`The tab's debugger did not answer: ${error instanceof Error ? error.message : String(error)}`);
            }

            tab.attached = true;
            badge(tabId);
        })().finally(() => {
            tab.attaching = undefined;
        });

        await tab.attaching;
    }

    function used(tabId) {
        const tab = tabs.get(tabId);

        clearTimeout(tab.idle);
        tab.idle = setTimeout(() => {
            tab.idle = undefined;
            log(`tab ${tabId}: unused for ${idleMs / 1000} s, let go`);
            void detach(tabId, "idle");
        }, idleMs);
    }

    async function info(tabId) {
        const tab = tabs.get(tabId);
        const chromeTab = await chrome.tabs.get(tabId);

        tab.url = chromeTab.url ?? "";

        const opener = chromeTab.openerTabId === undefined ? undefined : tabs.get(chromeTab.openerTabId)?.targetId;

        return { targetId: tab.targetId, type: "page", title: chromeTab.title ?? "", url: chromeTab.url ?? "", attached: tab.attached, browserContextId: CONTEXT, ...(opener === undefined ? {} : { openerId: opener }) };
    }

    function pis(targetId) {
        const tabId = tabOfTarget(targetId);

        if (tabId === undefined) {
            throw new Error(`No tab ${String(targetId)} in this Chrome.`);
        }

        if (!pi.has(tabId)) {
            throw new Error("That tab is not Pi's: the person did not give it to Pi.");
        }

        return tabId;
    }

    /** A command with no session: the browser's, as Chrome's own browser connection answers it. */
    async function browserCommand(method, params) {
        switch (method) {
            case "Browser.getVersion": {
                const version = /Chrome\/([\d.]+)/.exec(userAgent)?.[1] ?? "";

                return { protocolVersion: "1.3", product: `Chrome/${version}`, revision: "", userAgent, jsVersion: "" };
            }

            case "Target.getTargets": {
                const infos = [];

                for (const tabId of pi) {
                    infos.push(await info(tabId).catch(() => undefined));
                }

                return { targetInfos: infos.filter((each) => each !== undefined && usable(each.url)) };
            }

            case "Target.createTarget": {
                const created = await chrome.tabs.create({ url: typeof params.url === "string" && params.url !== "" ? params.url : "about:blank", active: params.background !== true });
                const tab = announce(created.id);

                pi.add(created.id);
                await keep();

                return { targetId: tab.targetId };
            }

            case "Target.closeTarget": {
                const tabId = pis(params.targetId);

                await chrome.tabs.remove(tabId);

                return { success: true };
            }

            case "Target.activateTarget": {
                const tabId = pis(params.targetId);
                const tab = await chrome.tabs.update(tabId, { active: true });

                await chrome.windows.update(tab.windowId, { focused: true }).catch(() => {});

                return {};
            }

            case "Target.attachToTarget": {
                const tabId = pis(params.targetId);

                if (params.flatten !== true) {
                    throw new Error("The relay gives flattened sessions only (flatten: true).");
                }

                const sessionId = `relay-${nextSession++}`;

                sessions.set(sessionId, tabId);
                tabs.get(tabId).sessions.add(sessionId);

                return { sessionId };
            }

            case "Target.detachFromTarget": {
                const tabId = sessions.get(params.sessionId);

                if (tabId !== undefined) {
                    sessions.delete(params.sessionId);
                    tabs.get(tabId)?.sessions.delete(params.sessionId);

                    // Its last session gone: the debugger goes with it, and Chrome's bar.
                    if (tabs.get(tabId)?.sessions.size === 0) {
                        await detach(tabId, "detached");
                    }
                }

                return {};
            }

            // pi-phone's own: the tab in front, for its card (its title and address, nothing of the others).
            case "Relay.activeTab": {
                const [front] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });

                if (front === undefined || !usable(front.url)) {
                    return {};
                }

                const tab = announce(front.id);

                return { targetId: tab.targetId, title: front.title ?? "", url: front.url ?? "" };
            }

            // The person allowed it on pi-phone's card: that tab is Pi's.
            case "Relay.grant": {
                const tabId = tabOfTarget(params.targetId);

                if (tabId === undefined) {
                    throw new Error(`No tab ${String(params.targetId)} in this Chrome.`);
                }

                pi.add(tabId);
                await keep();

                return {};
            }

            // Pi let go (browser_detach): every tab goes back to the person, its debugger detached.
            case "Relay.release": {
                for (const tabId of [...pi]) {
                    await detach(tabId, "released");
                }

                pi.clear();
                await keep();

                return {};
            }

            case "Relay.who": {
                who = String(params.who ?? "pi-phone").slice(0, 80);

                return {};
            }

            default:
                throw new Error(`${method} is not available over the relay.`);
        }
    }

    /** A command of a tab's session, or of a frame's in it: to the tab's debugger, attached at the first. */
    async function sessionCommand(sessionId, method, params) {
        const tabId = sessions.get(sessionId) ?? children.get(sessionId);

        if (tabId === undefined || !pi.has(tabId)) {
            throw new Error(`No session ${sessionId}.`);
        }

        const refused = refusalOf(method, params);

        if (refused !== undefined) {
            note(tabId, method, refused);

            throw new Error(`The relay does not send ${method}: it ${refused} (PP-637).`);
        }

        note(tabId, method);

        if (method === "Target.getTargetInfo" && sessions.has(sessionId) && (params.targetId === undefined || params.targetId === tabs.get(tabId).targetId)) {
            return { targetInfo: await info(tabId) };
        }

        await attached(tabId);
        used(tabId);

        return chrome.debugger.sendCommand(children.has(sessionId) ? { tabId, sessionId } : { tabId }, method, params);
    }

    async function command(message) {
        const { id, method, params = {}, sessionId } = message;

        try {
            if (stopped) {
                throw new Error("The person stopped Pi in this Chrome (the relay's Stop).");
            }

            const result = sessionId === undefined ? await browserCommand(method, params) : await sessionCommand(sessionId, method, params);

            send({ id, result: result ?? {}, ...(sessionId === undefined ? {} : { sessionId }) });
        } catch (error) {
            send({ id, error: { message: error instanceof Error ? error.message : String(error) }, ...(sessionId === undefined ? {} : { sessionId }) });
        }
    }

    function heard(raw) {
        let message;

        try {
            message = JSON.parse(String(raw));
        } catch {
            return;
        }

        if (message.method === "Relay.ping") {
            send({ method: "Relay.pong" });

            return;
        }

        // The host says whether pi-phone uses this profile, and by whom (its popup shows it).
        if (message.method === "Relay.state") {
            const params = message.params ?? {};

            use = { selected: params.selected === true, who: typeof params.who === "string" ? params.who : null, using: typeof params.using === "string" ? params.using : null };

            if (use.selected && use.who !== null) {
                who = use.who;
            }

            return;
        }

        if (typeof message.id === "number" && typeof message.method === "string") {
            void command(message);
        }
    }

    /** Connect to the relay host, unless stopped or connected: only when it answers on 127.0.0.1. */
    let connecting = false;

    async function connect() {
        await ready;

        // One attempt at a time: the alarm's watch, a socket's close and Resume may all ask at once.
        if (stopped || connecting || (socket !== undefined && socket.readyState <= 1) || now() < notBefore) {
            return;
        }

        connecting = true;

        try {
            const answer = await fetch(`http://127.0.0.1:${port}/relay`, { signal: AbortSignal.timeout(2000) });
            const said = await answer.json();

            if (said.relay !== "pi-phone" || stopped || (socket !== undefined && socket.readyState <= 1)) {
                return;
            }
        } catch {
            return;
        } finally {
            connecting = false;
        }

        const ws = new WebSocket(`ws://127.0.0.1:${port}/extension`);
        let opened = false;

        socket = ws;
        ws.onmessage = (event) => heard(event.data);
        ws.onopen = () => {
            const version = /Chrome\/([\d.]+)/.exec(userAgent)?.[1] ?? "";

            opened = true;
            failures = 0;
            notBefore = 0;
            send({ method: "Relay.hello", params: { version: VERSION, browser: `Chrome/${version}`, userAgent, instance, profile: instance, label: shownLabel(), tabs: tabs.size } });
            log(`connected to the relay host as ${shownLabel()}`);
        };
        ws.onclose = () => {
            if (socket !== ws) {
                return;
            }

            socket = undefined;
            use = { selected: false, who: null, using: null };

            if (!opened) {
                // Refused (an older host that takes one profile, or another program on the port): later, and later.
                failures++;
                notBefore = now() + Math.min(backoffMs * 2 ** (failures - 1), BACKOFF_MAX_MS);
                log(`the relay host refused the connection: next try in ${Math.round((notBefore - now()) / 1000)} s`);

                return;
            }

            // pi-phone is gone: every tab goes back to the person; it may start the host again soon.
            void release("relay closed").then(() => watch());
        };
        ws.onerror = () => {};
    }

    /**
     * Connect, and while it is not, try again every `retryMs` for a minute: pi-phone starts the host when Pi needs it,
     * so the extension finds it within seconds while the worker is awake (the 30-second alarm wakes it after).
     */
    let trying = false;

    async function watch(retryMs = 2000, tries = 30) {
        if (trying) {
            return;
        }

        trying = true;

        try {
            for (let i = 0; i < tries && !stopped; i++) {
                await connect();

                if (socket !== undefined || now() < notBefore) {
                    return;
                }

                await new Promise((resolve) => setTimeout(resolve, retryMs));
            }
        } finally {
            trying = false;
        }
    }

    async function release(reason) {
        for (const tabId of [...tabs.keys()]) {
            await detach(tabId, reason);
        }

        pi.clear();
        await keep();
    }

    ready = load();

    return {
        ready,
        connect,
        watch,
        /** Stop (the popup): every tab back to the person, debuggers detached, disconnected until Resume. */
        async stop() {
            await ready;
            stopped = true;
            await chrome.storage.local.set({ stopped: true });
            send({ method: "Relay.stopped", params: {} });
            await release("stopped");

            const ws = socket;

            socket = undefined;
            ws?.close();
        },
        async resume() {
            await ready;
            stopped = false;
            failures = 0;
            notBefore = 0;
            await chrome.storage.local.set({ stopped: false });
            await connect();
        },
        /** The popup's Profile name: kept in this profile, and told to the host while connected. Empty: the default. */
        async setLabel(text) {
            await ready;
            label = cleanLabel(text ?? "");
            await chrome.storage.local.set({ label });
            send({ method: "Relay.profile", params: { label: shownLabel() } });
        },
        async status() {
            await ready;

            const mine = [];

            for (const tabId of pi) {
                const tab = await chrome.tabs.get(tabId).catch(() => undefined);

                if (tab !== undefined && usable(tab.url)) {
                    mine.push({ title: tab.title ?? "", url: tab.url ?? "", debugging: tabs.get(tabId)?.attached === true });
                }
            }

            const connected = socket?.readyState === 1;

            return {
                connected,
                stopped,
                port,
                who,
                profile: instance,
                label: shownLabel(),
                named: label !== "",
                use: connected ? use : { selected: false, who: null, using: null },
                retryAt: notBefore > now() ? notBefore : null,
                tabs: mine,
                audit: audit.slice(-30).reverse(),
            };
        },
        /** Chrome's events. */
        onEvent(source, method, params) {
            const tabId = source.tabId;
            const tab = tabs.get(tabId);

            if (tab === undefined || !tab.attached) {
                return;
            }

            if (method === "Target.attachedToTarget" && typeof params?.sessionId === "string") {
                children.set(params.sessionId, tabId);
            }

            if (method === "Target.detachedFromTarget" && typeof params?.sessionId === "string") {
                children.delete(params.sessionId);
            }

            if (source.sessionId !== undefined) {
                send({ method, params, sessionId: source.sessionId });

                return;
            }

            for (const sessionId of tab.sessions) {
                send({ method, params, sessionId });
            }
        },
        onDetach(source, reason) {
            const tabId = source.tabId;
            const tab = tabs.get(tabId);

            if (tab === undefined) {
                return;
            }

            tab.attached = false;
            clearTimeout(tab.idle);
            endSessions(tabId, reason);

            // Cancel on Chrome's bar: the person took the tab back from Pi.
            if (reason === "canceled_by_user") {
                pi.delete(tabId);
                void keep();
            }

            badge(tabId);
        },
        onCreated(created) {
            announce(created.id);

            // A window a page of Pi's opened is Pi's too.
            if (created.openerTabId !== undefined && pi.has(created.openerTabId)) {
                pi.add(created.id);
            }

            void keep();
        },
        onRemoved(tabId) {
            endSessions(tabId, "closed");
            clearTimeout(tabs.get(tabId)?.idle);
            tabs.delete(tabId);
            pi.delete(tabId);
            void keep();
        },
        onReplaced(added, removed) {
            const tab = tabs.get(removed);

            if (tab === undefined) {
                return;
            }

            tabs.delete(removed);
            tabs.set(added, tab);

            if (pi.delete(removed)) {
                pi.add(added);
            }

            for (const map of [sessions, children]) {
                for (const [sessionId, owner] of map) {
                    if (owner === removed) {
                        map.set(sessionId, added);
                    }
                }
            }

            void keep();
        },
    };
}
