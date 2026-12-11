// The Chrome relay (PP-636): pi-phone's MV3 extension (`native/chrome-relay/relay.js`) with a fake `chrome.debugger`
// and a fake WebSocket; the relay host (`native/chrome-relay-host/relay-host.mjs`) on this computer's loopback; and the
// whole chain as pi-phone uses it: `RelayHost` (its launch standing in for ssh), the real `Cdp`, the host, and the
// extension with a fake Chrome behind it. Nothing reaches a network or a real Chrome.
//
// Chrome profiles (PP-642): several profiles' extensions on one host at once (no 409), the one pi-phone chooses, an
// extension of before profiles (1.0.0), the popup's Profile name, the backoff after a refused connection, and
// browser_relay's card that asks the owner to choose a profile, through the app.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, until as waitUntil } from "./helpers.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer as netServer } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import WebSocket from "ws";
import { AUDIT_MAX as EXTENSION_AUDIT_MAX, BACKOFF_MAX_MS, createRelay, refusalOf, usable } from "../native/chrome-relay/relay.js";
import { EXTENSION_ID, frame, profileLabel, reader, startHost, VERSION as HOST_VERSION } from "../native/chrome-relay-host/relay-host.mjs";
import { CdpError, WipeRefused } from "../src/server/browser/cdp.ts";
import { findProfile, hostSaid, launchCommand, openFolderScript, PROFILES_SINCE, RelayEngine, RelayHost, relayPlace, relayReport, versionAtLeast } from "../src/server/browser/relay-engine.ts";
import { installScript, RELAY_TOOL, TOOLS, toolsOffered } from "../src/server/machine-tools.ts";
import { BROWSING, RELAY_PROMPT } from "../src/server/extensions/browser.ts";

/** Every relay made, stopped at the end: a tab's idle timer would keep the run alive. */
const relays: { stop(): Promise<void> }[] = [];

after(async () => {
    for (const relay of relays) {
        await relay.stop();
    }

    cleanUp();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(check: () => boolean, ms = 3000): Promise<void> {
    const end = Date.now() + ms;

    while (!check()) {
        if (Date.now() > end) {
            throw new Error("timed out");
        }

        await sleep(5);
    }
}

type Tab = { id: number; url: string; title: string; active?: boolean; windowId: number; openerTabId?: number };

/** Chrome's APIs the extension uses, in memory: tabs, windows, storage, the action's badge, and the debugger. */
function fakeChrome(tabs: Tab[] = [], session: Record<string, unknown> = {}) {
    const local: Record<string, unknown> = {};
    const calls: { attach: number[]; detach: number[]; sent: { tabId: number; sessionId?: string; method: string; params: unknown }[] } = { attach: [], detach: [], sent: [] };
    let nextTab = 100;
    const area = (store: Record<string, unknown>) => ({
        get: async (keys: string[]) => Object.fromEntries(keys.filter((key) => key in store).map((key) => [key, structuredClone(store[key])])),
        set: async (values: Record<string, unknown>) => void Object.assign(store, structuredClone(values)),
    });
    const chrome = {
        storage: { session: area(session), local: area(local) },
        tabs: {
            query: async (filter: { active?: boolean }) => tabs.filter((tab) => filter.active !== true || tab.active === true),
            get: async (id: number) => {
                const tab = tabs.find((each) => each.id === id);

                if (tab === undefined) {
                    throw new Error(`No tab with id: ${id}.`);
                }

                return tab;
            },
            create: async ({ url, active }: { url: string; active: boolean }) => {
                const tab = { id: nextTab++, url, title: "", active, windowId: 1 };

                tabs.push(tab);

                return tab;
            },
            remove: async (id: number) => void tabs.splice(tabs.findIndex((each) => each.id === id), 1),
            update: async (id: number) => tabs.find((each) => each.id === id)!,
        },
        windows: { update: async () => ({}) },
        action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
        debugger: {
            attach: async ({ tabId }: { tabId: number }) => void calls.attach.push(tabId),
            detach: async ({ tabId }: { tabId: number }) => void calls.detach.push(tabId),
            sendCommand: async ({ tabId, sessionId }: { tabId: number; sessionId?: string }, method: string, params: unknown) => {
                calls.sent.push({ tabId, ...(sessionId === undefined ? {} : { sessionId }), method, params });

                return method === "Runtime.evaluate" ? { result: { type: "number", value: 2 } } : method === "Page.getFrameTree" ? { frameTree: { frame: { id: "F" } } } : {};
            },
        },
    };

    return { chrome, calls, tabs, local, session };
}

/** A WebSocket as Chrome gives a service worker: what the extension sends, and a way to send it a message. */
class FakeSocket {
    static last: FakeSocket | undefined;
    readyState = 0;
    sent: Record<string, unknown>[] = [];
    onopen: (() => void) | undefined;
    onmessage: ((event: { data: string }) => void) | undefined;
    onclose: (() => void) | undefined;
    onerror: (() => void) | undefined;
    readonly url: string;
    constructor(url: string) {
        this.url = url;
        FakeSocket.last = this;
        queueMicrotask(() => {
            this.readyState = 1;
            this.onopen?.();
        });
    }
    send(text: string) {
        this.sent.push(JSON.parse(text) as Record<string, unknown>);
    }
    close() {
        this.readyState = 3;
        this.onclose?.();
    }
    /** pi-phone's command, through the host: resolves with the extension's answer. */
    async ask(id: number, method: string, params: Record<string, unknown> = {}, sessionId?: string): Promise<Record<string, unknown>> {
        this.onmessage?.({ data: JSON.stringify({ id, method, params, ...(sessionId === undefined ? {} : { sessionId }) }) });
        await until(() => this.sent.some((each) => each.id === id));

        return this.sent.find((each) => each.id === id)!;
    }
}

const relayFetch = async () => ({ json: async () => ({ relay: "pi-phone" }) });

async function connected(tabs: Tab[], options: { idleMs?: number; session?: Record<string, unknown> } = {}) {
    const fake = fakeChrome(tabs, options.session);
    const relay = createRelay({ chrome: fake.chrome, WebSocket: FakeSocket, fetch: relayFetch, userAgent: "Mozilla/5.0 Chrome/157.0.0.0 Safari/537.36", idleMs: options.idleMs ?? 60_000 });

    relays.push(relay);

    await relay.connect();

    const socket = FakeSocket.last!;

    await until(() => socket.sent.some((each) => each.method === "Relay.hello"));

    return { ...fake, relay, socket };
}

const TABS = (): Tab[] => [
    { id: 1, url: "https://mail.example/inbox", title: "Inbox", active: false, windowId: 1 },
    { id: 2, url: "https://shop.example/cart", title: "Cart", active: true, windowId: 1 },
    { id: 3, url: "chrome://settings", title: "Settings", active: false, windowId: 1 },
];

test("the extension's manifest asks only for debugger, tabs, storage and alarms, on 127.0.0.1, and its key gives the id the host lets in (PP-636)", () => {
    const manifest = JSON.parse(readFileSync(new URL("../native/chrome-relay/manifest.json", import.meta.url), "utf8")) as Record<string, unknown>;

    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.permissions, ["debugger", "tabs", "storage", "alarms"]);
    assert.deepEqual(manifest.host_permissions, ["http://127.0.0.1/*"]);
    assert.equal(manifest.content_scripts, undefined);
    assert.equal(manifest.externally_connectable, undefined);

    const der = Buffer.from(String(manifest.key), "base64");
    const id = [...createHash("sha256").update(der).digest("hex").slice(0, 32)].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");

    assert.equal(id, EXTENSION_ID);
});

test("tabs are announced without the debugger: Chrome's bar shows only from a tab's first command, Pi sees only the tab it was given (PP-636)", async () => {
    const { calls, socket } = await connected(TABS());
    const hello = socket.sent.find((each) => each.method === "Relay.hello")!.params as Record<string, unknown>;

    assert.equal(hello.browser, "Chrome/157.0.0.0");
    assert.equal(hello.tabs, 3);
    assert.deepEqual(calls.attach, [], "announcing attaches no debugger");

    // Before the card: Pi sees no tab of the person's, and may attach to none.
    assert.deepEqual((await socket.ask(1, "Target.getTargets")).result, { targetInfos: [] });

    const front = (await socket.ask(2, "Relay.activeTab")).result as { targetId: string; title: string; url: string };

    assert.equal(front.title, "Cart");
    assert.equal(front.url, "https://shop.example/cart");

    const inbox = (await socket.ask(3, "Target.attachToTarget", { targetId: "nope", flatten: true })).error as { message: string };

    assert.match(inbox.message, /No tab nope/);

    // The card allowed the tab in front: it alone is Pi's.
    await socket.ask(4, "Relay.grant", { targetId: front.targetId });

    const listed = (await socket.ask(5, "Target.getTargets")).result as { targetInfos: { targetId: string; url: string }[] };

    assert.deepEqual(listed.targetInfos.map((each) => each.url), ["https://shop.example/cart"]);

    const { sessionId } = (await socket.ask(6, "Target.attachToTarget", { targetId: front.targetId, flatten: true })).result as { sessionId: string };

    assert.deepEqual(calls.attach, [], "a session is not the debugger yet");

    const evaluated = await socket.ask(7, "Runtime.evaluate", { expression: "1 + 1" }, sessionId);

    assert.deepEqual(evaluated.result, { result: { type: "number", value: 2 } });
    assert.equal(evaluated.sessionId, sessionId);
    assert.deepEqual(calls.attach, [2], "attached at the first command, to that tab only");
    assert.deepEqual(
        calls.sent.map((each) => each.method),
        ["Page.getFrameTree", "Runtime.evaluate"],
        "the probe, then the command",
    );

    // A second command attaches nothing more.
    await socket.ask(8, "Page.navigate", { url: "https://shop.example/" }, sessionId);
    assert.deepEqual(calls.attach, [2]);
});

test("another tab of the person's is refused by name, and so is a session that is not Pi's (PP-636)", async () => {
    const { calls, socket, relay } = await connected(TABS());
    const front = (await socket.ask(1, "Relay.activeTab")).result as { targetId: string };

    await socket.ask(2, "Relay.grant", { targetId: front.targetId });

    // The inbox's target id, as Chrome would know it: Pi has no way to it.
    const all = (await relay.status()).tabs;

    assert.equal(all.length, 1);

    const refused = (await socket.ask(3, "Runtime.evaluate", { expression: "document.cookie" }, "relay-99")).error as { message: string };

    assert.match(refused.message, /No session relay-99/);
    assert.deepEqual(calls.sent, []);
});

test("commands that delete stored data or read cookies and storage never reach Chrome's debugger (PP-636, PP-637)", async () => {
    const { calls, socket } = await connected(TABS());
    const front = (await socket.ask(1, "Relay.activeTab")).result as { targetId: string };

    await socket.ask(2, "Relay.grant", { targetId: front.targetId });

    const { sessionId } = (await socket.ask(3, "Target.attachToTarget", { targetId: front.targetId, flatten: true })).result as { sessionId: string };
    const refusedMethods: [string, Record<string, unknown>][] = [
        ["Storage.clearCookies", {}],
        ["Storage.clearDataForOrigin", { origin: "https://shop.example", storageTypes: "all" }],
        ["Storage.setCookies", { cookies: [] }],
        ["Network.clearBrowserCookies", {}],
        ["Network.deleteCookies", { domain: ".shop.example" }],
        ["DOMStorage.clear", {}],
        ["IndexedDB.deleteDatabase", {}],
        ["CacheStorage.deleteCache", {}],
        ["Network.getCookies", { urls: ["https://shop.example/"] }],
        ["Network.getAllCookies", {}],
        ["Storage.getCookies", {}],
        ["DOMStorage.getDOMStorageItems", {}],
        ["IndexedDB.requestData", {}],
        ["CacheStorage.requestEntries", {}],
    ];
    let id = 10;

    for (const [method, params] of refusedMethods) {
        assert.ok(refusalOf(method, params) !== undefined, method);

        const answer = await socket.ask(id++, method, params, sessionId);

        assert.match((answer.error as { message: string }).message, /does not send/, method);
    }

    assert.deepEqual(calls.attach, [], "nothing refused attached the debugger");
    assert.deepEqual(calls.sent, []);
    assert.equal(refusalOf("Network.deleteCookies", { name: "a", url: "https://shop.example/" }), undefined, "deleting one named cookie of a site goes");
});

test("a tab unused for the idle time is let go: its debugger detaches and pi-phone hears its session end; the next command attaches again (PP-636)", async () => {
    const { calls, socket } = await connected(TABS(), { idleMs: 40 });
    const front = (await socket.ask(1, "Relay.activeTab")).result as { targetId: string };

    await socket.ask(2, "Relay.grant", { targetId: front.targetId });

    const { sessionId } = (await socket.ask(3, "Target.attachToTarget", { targetId: front.targetId, flatten: true })).result as { sessionId: string };

    await socket.ask(4, "Runtime.evaluate", { expression: "1" }, sessionId);
    await until(() => calls.detach.length === 1);
    assert.deepEqual(calls.detach, [2]);
    assert.ok(socket.sent.some((each) => each.method === "Target.detachedFromTarget" && (each.params as { sessionId: string }).sessionId === sessionId));

    // pi-phone attaches again (its tab reconnects): a new session, the debugger at its first command.
    const again = (await socket.ask(5, "Target.attachToTarget", { targetId: front.targetId, flatten: true })).result as { sessionId: string };

    assert.notEqual(again.sessionId, sessionId);
    await socket.ask(6, "Runtime.evaluate", { expression: "1" }, again.sessionId);
    assert.deepEqual(calls.attach, [2, 2]);
});

test("a tab keeps its target id across the service worker's restart (storage.session) (PP-636)", async () => {
    const first = await connected(TABS());
    const id = ((await first.socket.ask(1, "Relay.activeTab")).result as { targetId: string }).targetId;
    const second = await connected(first.tabs, { session: first.session });
    const again = ((await second.socket.ask(1, "Relay.activeTab")).result as { targetId: string }).targetId;

    assert.equal(again, id);
});

test("pi-phone's events reach its sessions; a frame's own session is routed to its tab; Target.getTargetInfo names the opener (PP-636)", async () => {
    const { calls, socket, relay, tabs } = await connected(TABS());
    const created = (await socket.ask(1, "Target.createTarget", { url: "https://pi.example/", background: true })).result as { targetId: string };
    const { sessionId } = (await socket.ask(2, "Target.attachToTarget", { targetId: created.targetId, flatten: true })).result as { sessionId: string };
    const tabId = tabs.at(-1)!.id;

    await socket.ask(3, "Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: true, flatten: true }, sessionId);
    relay.onEvent({ tabId }, "Page.frameNavigated", { frame: { id: "F", url: "https://pi.example/" } });
    relay.onEvent({ tabId }, "Target.attachedToTarget", { sessionId: "CHILD", targetInfo: { type: "iframe", targetId: "T2" } });
    relay.onEvent({ tabId, sessionId: "CHILD" }, "Runtime.executionContextCreated", { context: { id: 1 } });

    const events = socket.sent.filter((each) => typeof each.method === "string" && !String(each.method).startsWith("Relay."));

    assert.deepEqual(
        events.map((each) => [each.method, each.sessionId]),
        [
            ["Page.frameNavigated", sessionId],
            ["Target.attachedToTarget", sessionId],
            ["Runtime.executionContextCreated", "CHILD"],
        ],
    );

    // The frame's commands go to its session in the tab's debugger.
    await socket.ask(4, "Runtime.runIfWaitingForDebugger", {}, "CHILD");
    assert.deepEqual(calls.sent.at(-1), { tabId, sessionId: "CHILD", method: "Runtime.runIfWaitingForDebugger", params: {} });

    // A window its page opened is Pi's too, and knows its opener.
    relay.onCreated({ id: 200, url: "https://pi.example/popup", title: "Popup", windowId: 1, openerTabId: tabId });
    tabs.push({ id: 200, url: "https://pi.example/popup", title: "Popup", windowId: 1, openerTabId: tabId });

    const listed = (await socket.ask(5, "Target.getTargets")).result as { targetInfos: { targetId: string; openerId?: string }[] };

    assert.equal(listed.targetInfos.length, 2);
    assert.equal(listed.targetInfos[1]!.openerId, created.targetId);

    const popup = listed.targetInfos[1]!.targetId;
    const popupSession = ((await socket.ask(6, "Target.attachToTarget", { targetId: popup, flatten: true })).result as { sessionId: string }).sessionId;
    const info = (await socket.ask(7, "Target.getTargetInfo", {}, popupSession)).result as { targetInfo: { targetId: string; openerId: string } };

    assert.equal(info.targetInfo.targetId, popup);
    assert.equal(info.targetInfo.openerId, created.targetId);
});

test("Cancel on Chrome's bar takes the tab back; Stop takes every tab back, detaches and disconnects until Resume (PP-636)", async () => {
    const { calls, socket, relay } = await connected(TABS());
    const front = (await socket.ask(1, "Relay.activeTab")).result as { targetId: string };

    await socket.ask(2, "Relay.grant", { targetId: front.targetId });

    const { sessionId } = (await socket.ask(3, "Target.attachToTarget", { targetId: front.targetId, flatten: true })).result as { sessionId: string };

    await socket.ask(4, "Runtime.evaluate", { expression: "1" }, sessionId);
    relay.onDetach({ tabId: 2 }, "canceled_by_user");
    assert.ok(socket.sent.some((each) => each.method === "Target.detachedFromTarget"));
    assert.match(((await socket.ask(5, "Target.attachToTarget", { targetId: front.targetId, flatten: true })).error as { message: string }).message, /not Pi's/);

    // Given again, used, then Stop.
    await socket.ask(6, "Relay.grant", { targetId: front.targetId });

    const second = ((await socket.ask(7, "Target.attachToTarget", { targetId: front.targetId, flatten: true })).result as { sessionId: string }).sessionId;

    await socket.ask(8, "Runtime.evaluate", { expression: "1" }, second);
    await relay.stop();
    assert.ok(socket.sent.some((each) => each.method === "Relay.stopped"));
    assert.equal(socket.readyState, 3);
    assert.deepEqual(calls.detach, [2], "the debugger it had is detached");

    const status = await relay.status();

    assert.equal(status.stopped, true);
    assert.deepEqual(status.tabs, []);
    assert.ok(status.audit.length > 0 && status.audit.length <= EXTENSION_AUDIT_MAX);
    assert.ok(status.audit.every((each: { who: string; method: string; at: number }) => each.who === "pi-phone" && typeof each.method === "string" && each.at > 0));
    assert.ok(usable("about:blank") && usable("https://a.b/") && !usable("chrome://settings") && !usable("chrome-extension://x/popup.html"));
});

test("the host's WebSocket frames: masked from a client, unmasked from it, long ones, a ping answered (PP-636)", () => {
    const got: string[] = [];
    const pongs: Buffer[] = [];
    const push = reader({ onMessage: (text: string) => got.push(text), onPing: (payload: Buffer) => pongs.push(payload), onClose: () => got.push("close") });
    const masked = (opcode: number, text: string, fin = true) => {
        const payload = Buffer.from(text);
        const key = Buffer.from([1, 2, 3, 4]);
        const head = payload.length < 126 ? Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | payload.length]) : Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | 126, payload.length >> 8, payload.length & 255]);

        return Buffer.concat([head, key, Buffer.from(payload.map((byte, i) => byte ^ key[i & 3]!))]);
    };
    const long = "x".repeat(70_000);
    const whole = Buffer.concat([masked(1, "hello"), masked(9, "p"), masked(1, "par", false), masked(0, "ts"), masked(1, "y".repeat(300))]);

    // In pieces, as a socket gives them.
    for (let i = 0; i < whole.length; i += 7) {
        push(whole.subarray(i, i + 7));
    }

    assert.deepEqual(got, ["hello", "parts", "y".repeat(300)]);
    assert.equal(pongs[0]!.toString(), "p");
    assert.throws(() => push(frame(1, Buffer.from("unmasked"))), /not masked/);

    const out = frame(1, Buffer.from(long));

    assert.equal(out[1], 127);
    assert.equal(Number(out.readBigUInt64BE(2)), long.length);
});

/** A WebSocket as the extension's, from its own origin, to the host. */
const extensionSocket = (origin: string) =>
    class extends WebSocket {
        constructor(url: string) {
            super(url, { origin });
        }
    };

test("the host: a token per start, the extension only from its own origin, one pi-phone, commands through and answered, and it ends with pi-phone's connection (PP-636)", async () => {
    const lines: string[] = [];
    const host = await startHost({ port: 0, graceMs: 60_000, log: (line: string) => lines.push(line) });
    const other = await startHost({ port: 0, graceMs: 60_000, log: () => {} });

    assert.match(host.token, /^[0-9a-f]{64}$/);
    assert.notEqual(host.token, other.token, "a new token at each start");
    other.stop();

    const refusedAs = (url: string, options: WebSocket.ClientOptions = {}) =>
        new Promise<number>((resolve) => {
            const ws = new WebSocket(url, options);

            ws.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
            ws.on("open", () => resolve(101));
            ws.on("error", () => {});
        });

    assert.equal(await refusedAs(`ws://127.0.0.1:${host.port}/pi?token=${"0".repeat(64)}`), 403, "a wrong token");
    assert.equal(await refusedAs(`ws://127.0.0.1:${host.port}/extension`, { origin: "https://evil.example" }), 403, "a page is not the extension");
    assert.equal(await refusedAs(`ws://127.0.0.1:${host.port}/extension`, { origin: "chrome-extension://abcdefghijklmnopabcdefghijklmnop" }), 403, "another extension");

    const pi = new WebSocket(`ws://127.0.0.1:${host.port}/pi?token=${host.token}`);
    const heard: Record<string, unknown>[] = [];

    pi.on("message", (raw) => heard.push(JSON.parse(String(raw)) as Record<string, unknown>));
    await new Promise((resolve) => pi.once("open", resolve));
    assert.equal(await refusedAs(`ws://127.0.0.1:${host.port}/pi?token=${host.token}`), 409, "one pi-phone at a time");

    // No extension yet: a command is answered with what to do, at once.
    pi.send(JSON.stringify({ id: 1, method: "Target.getTargets" }));
    await until(() => heard.some((each) => each.id === 1));
    assert.match(String((heard.find((each) => each.id === 1)!.error as { message: string }).message), /extension is not connected/);

    // The extension (fake Chrome behind it) connects through its real socket.
    const fake = fakeChrome(TABS());
    const relay = createRelay({ chrome: fake.chrome, WebSocket: extensionSocket(`chrome-extension://${EXTENSION_ID}`), fetch: (url: string, init: RequestInit) => fetch(url, init), userAgent: "Chrome/157.0.0.0", port: host.port });

    await relay.connect();
    await until(() => heard.some((each) => each.method === "Relay.extension" && (each.params as { connected: boolean }).connected));
    pi.send(JSON.stringify({ id: 2, method: "Relay.status" }));
    await until(() => heard.some((each) => each.id === 2));
    assert.equal((heard.find((each) => each.id === 2)!.result as { extension: { browser: string } }).extension.browser, "Chrome/157.0.0.0");
    pi.send(JSON.stringify({ id: 3, method: "Relay.activeTab" }));
    await until(() => heard.some((each) => each.id === 3));
    assert.equal((heard.find((each) => each.id === 3)!.result as { title: string }).title, "Cart");

    // pi-phone goes: the host ends, and the extension gives every tab back.
    pi.close();
    assert.match(await host.closed, /pi-phone's connection closed/);
    relays.push(relay);

    for (const end = Date.now() + 3000; (await relay.status()).connected && Date.now() < end; ) {
        await sleep(10);
    }

    assert.equal((await relay.status()).connected, false);
});

test("the host ends when pi-phone's side goes without a word (its process killed: only the socket's end comes) (PP-636)", async () => {
    const host = await startHost({ port: 0, log: () => {} });
    const pi = new WebSocket(`ws://127.0.0.1:${host.port}/pi?token=${host.token}`);

    await new Promise((resolve) => pi.once("open", resolve));
    // No close frame: the TCP connection just ends, as when pi-phone's server (or its ssh forward) dies.
    pi.terminate();
    assert.match(await Promise.race([host.closed, sleep(3000).then(() => "still running")]), /pi-phone's connection closed/);
});

test("the host ends when pi-phone does not connect within its grace (pi-phone's server stopped) (PP-636)", async () => {
    const host = await startHost({ port: 0, graceMs: 30, log: () => {} });

    assert.match(await host.closed, /did not connect within a minute/);
});

test("the whole chain: pi-phone's Cdp through the host to the extension; the tab given is Pi's, Cdp's wipe guard holds, every command is audited, letting go gives the tab back (PP-636)", async () => {
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    const lines: string[] = [];
    const access = {
        name: "laptop",
        home: "/home/me",
        windows: false,
        run: async () => ({ code: 0, out: "" }),
        writeFile: async () => {},
        forward: async (port: number) => ({ port, close: () => {} }),
        // ssh's stand-in: the host starts here, and says its port and token as its first line.
        launch: (command: string, onOutput: (text: string) => void) => {
            assert.match(command, /pi-relay-host/);

            let end: (value: { code: number; out: string }) => void = () => {};
            const ended = new Promise<{ code: number; out: string }>((resolve) => (end = resolve));

            void startHost({ port: 0, log: () => {} }).then((started) => {
                host = started;
                onOutput(`${JSON.stringify({ port: started.port, token: started.token })}\n`);
                void started.closed.then(() => end({ code: 0, out: "" }));
            });

            return { ended, stop: () => host?.stop() };
        },
    };
    const relayHost = await RelayHost.start(access, (line) => lines.push(line));
    const fake = fakeChrome(TABS());
    const relay = createRelay({ chrome: fake.chrome, WebSocket: extensionSocket(`chrome-extension://${EXTENSION_ID}`), fetch: (url: string, init: RequestInit) => fetch(url, init), userAgent: "Chrome/157.0.0.0", port: host!.port });

    relays.push(relay);
    await relay.connect();

    const extension = await relayHost.extensionReady(3000);

    assert.equal(extension.connected, true);

    const front = await relayHost.cdp.send<{ targetId: string }>("Relay.activeTab");

    relayHost.who = "session 7";
    await relayHost.cdp.send("Relay.who", { who: relayHost.who });
    await relayHost.cdp.send("Relay.grant", { targetId: front.targetId });

    const owners = new Map<string, number | undefined>();
    const engine = new RelayEngine(
        {
            own: false,
            name: "laptop",
            home: "/home/me",
            writeFile: async () => {},
            forward: { port: relayHost.port, close: () => {} },
            endpoint: { cdp: relayHost.cdp, id: "x", browser: "Chrome/157", userAgent: "", headless: false },
            remotePort: relayHost.port,
            label: "Your Chrome (relay)",
            session: 7,
            owners: {
                owner: (_place, tab) => owners.get(tab),
                set: (_place, tab, session) => void owners.set(tab, session),
                keepOnly: (_place, tabs) => {
                    for (const tab of [...owners.keys()]) {
                        if (!tabs.includes(tab)) {
                            owners.delete(tab);
                        }
                    }
                },
            },
            ownerKey: "relay:laptop:x",
        },
        relayHost,
    );

    owners.set(front.targetId, 7);
    assert.equal(engine.grantsPermissions, false);
    assert.equal(engine.keepsWindow, true, "the person's window, identity and flags stay as they are");
    assert.deepEqual(await engine.tabs(), [front.targetId], "the tab given, not the person's others");

    const page = await engine.connect(front.targetId);
    const value = await page.send<{ result: { value: number } }>("Runtime.evaluate", { expression: "1 + 1", returnByValue: true });

    assert.equal(value.result.value, 2);
    assert.deepEqual(fake.calls.attach, [2]);

    // Cdp's own guard: refused before it leaves pi-phone; the fake debugger never hears it.
    await assert.rejects(page.send("Storage.clearCookies"), WipeRefused);
    // The extension's: cookies are not read through it.
    await assert.rejects(page.send("Network.getCookies", { urls: ["https://shop.example/"] }), (error: Error) => error instanceof CdpError && /does not send/.test(error.message));
    assert.ok(!fake.calls.sent.some((each) => /Cookies/.test(each.method)));

    // A tab Pi opens is Pi's.
    const opened = await engine.newTab();

    assert.deepEqual((await engine.tabs()).sort(), [front.targetId, opened].sort());

    // The audit: who, which tab, which method, when; refusals named.
    const audit = relayHost.audit(100);
    const evaluate = audit.find((each) => each.method === "Runtime.evaluate")!;

    assert.equal(evaluate.who, "session 7");
    assert.equal(evaluate.tab, front.targetId);
    assert.ok(evaluate.at > 0);
    assert.ok(audit.some((each) => each.method === "Storage.clearCookies" && each.refused !== undefined));
    assert.ok(lines.some((line) => /refused/.test(line)));
    assert.match(relayReport({ machine: "laptop", platform: "linux", installed: "1.0.0", extensionFolder: "/home/me/x", running: true, port: relayHost.port, startedAt: relayHost.startedAt, extension, audit, session: 7 }), /session 7 .* Runtime\.evaluate/);

    // Letting go: the person's tabs are theirs again, debuggers detached; then the host stops, and ends there.
    engine.release();
    await until(() => fake.calls.detach.includes(2));
    assert.equal(owners.size, 0);
    relayHost.stop("test done");
    assert.match(await host!.closed, /closed|stopped/);
    assert.equal(relayHost.ended, true);
});

test("RelayHost.start says what is wrong: not installed, or the host ended (PP-636)", async () => {
    const launching = (out: string, code: number) => ({
        name: "laptop",
        home: "/home/me",
        windows: false,
        run: async () => ({ code: 0, out: "" }),
        writeFile: async () => {},
        forward: async (port: number) => ({ port, close: () => {} }),
        launch: (_command: string, onOutput: (text: string) => void) => {
            onOutput(out);

            return { ended: Promise.resolve({ code, out }), stop: () => {} };
        },
    });

    await assert.rejects(RelayHost.start(launching("norelay\n", 9), () => {}), /not installed on laptop: install it there/);
    await assert.rejects(RelayHost.start(launching("Port 47913 on 127.0.0.1 is in use\n", 3), () => {}), /ended \(exit 3\): Port 47913/);
    assert.equal(hostSaid('relay host: x\n{"port":47913,"token":"' + "a".repeat(64) + '"}\n')?.port, 47913);
    assert.equal(hostSaid('{"port":47913,"token":"short"}'), undefined);
    assert.match(launchCommand(), /\.pi\/mobile\/tools\/bin\/pi-relay-host/);
    assert.equal(relayPlace("m1"), "attach:m1:relay");
});

test("the relay machine tool: Node of its own on every system with the host and the extension beside it, offered only while browser.relay is on (PP-636)", () => {
    assert.ok(!toolsOffered(false).some((tool) => tool.id === "relay"));
    assert.ok(toolsOffered(true).some((tool) => tool.id === "relay"));
    assert.equal(TOOLS.at(-1), RELAY_TOOL);

    const linux = installScript(RELAY_TOOL, RELAY_TOOL.assets["linux-x64"]!, "/home/me");

    assert.match(linux, /node-v24\.22\.2-linux-x64\.tar\.gz/);
    assert.match(linux, /exec '\/home\/me\/\.pi\/mobile\/tools\/relay\/1\.1\.0\/files\/node-v24\.22\.2-linux-x64\/bin\/node' '\/home\/me\/\.pi\/mobile\/tools\/relay\/1\.1\.0\/app\/relay-host\.mjs' "\$@"/);
    assert.match(linux, /relay-host\.mjs is not in/);

    const windows = installScript(RELAY_TOOL, RELAY_TOOL.assets["windows-x64"]!, "C:/Users/me", true);

    assert.match(windows, /node-v24\.22\.2-win-x64\.zip/);
    assert.match(windows, /files\/node-v24\.22\.2-win-x64\/node\.exe' 'C:\/Users\/me\/\.pi\/mobile\/tools\/relay\/1\.1\.0\/app\/relay-host\.mjs'/);
    // The tool, the host and the extension move together (Settings › Machines offers the update).
    const manifest = JSON.parse(readFileSync(new URL("../native/chrome-relay/manifest.json", import.meta.url), "utf8")) as { version: string };
    const hostPackage = JSON.parse(readFileSync(new URL("../native/chrome-relay-host/package.json", import.meta.url), "utf8")) as { version: string };

    assert.equal(RELAY_TOOL.version, "1.1.0");
    assert.equal(HOST_VERSION, RELAY_TOOL.version);
    assert.equal(hostPackage.version, RELAY_TOOL.version);
    assert.equal(manifest.version, RELAY_TOOL.version);
    assert.deepEqual(RELAY_TOOL.script, { dir: "native/chrome-relay-host", main: "relay-host.mjs", with: { dir: "native/chrome-relay", name: "extension" } });
});

test("Open folder: Windows in the signed-in desktop through a one-shot task, Linux with xdg-open after the desktop line (PP-636)", () => {
    const windows = openFolderScript("C:/Users/me/.pi/mobile/tools/relay/1.0.0/extension", "windows");
    const ps = Buffer.from(/-EncodedCommand (\S+)/.exec(windows)![1]!, "base64").toString("utf16le");

    assert.match(ps, /explorer\.exe/);
    assert.match(ps, /C:\\Users\\me\\\.pi\\mobile\\tools\\relay\\1\.0\.0\\extension/);
    assert.match(ps, /Unregister-ScheduledTask/);
    assert.match(openFolderScript("/home/me/x", "linux", "export DISPLAY=:0"), /^export DISPLAY=:0\n[\s\S]*xdg-open '\/home\/me\/x'/);
    assert.throws(() => openFolderScript("/home/me/x'; rm -rf ~", "linux"), /cannot carry/);
});

test("with browser.relay off the prompt is as before; on, it names browser_relay (PP-636)", () => {
    assert.ok(!BROWSING.includes("browser_relay"));
    assert.match(RELAY_PROMPT, /browser_relay/);
});

/** pi-phone's side of a host, as a test drives it: its messages heard, and a command answered. */
async function controller(port: number, token: string) {
    const pi = new WebSocket(`ws://127.0.0.1:${port}/pi?token=${token}`);
    const heard: Record<string, unknown>[] = [];
    let next = 1;

    pi.on("message", (raw) => heard.push(JSON.parse(String(raw)) as Record<string, unknown>));
    await new Promise((resolve) => pi.once("open", resolve));

    return {
        pi,
        heard,
        async send(method: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
            const id = next++;

            pi.send(JSON.stringify({ id, method, params }));
            await until(() => heard.some((each) => each.id === id));

            return heard.find((each) => each.id === id)!;
        },
        profiles: () => {
            const last = heard.filter((each) => each.method === "Relay.extension").at(-1);

            return ((last?.params as { profiles?: { profile: string; label: string }[] } | undefined)?.profiles ?? []).map((each) => each.label);
        },
    };
}

const WORK_TABS = (): Tab[] => [{ id: 1, url: "https://mail.example/inbox", title: "Inbox", active: true, windowId: 1 }];
const HOME_TABS = (): Tab[] => [{ id: 7, url: "https://shop.example/cart", title: "Cart", active: true, windowId: 1 }];

test("the host keeps every Chrome profile's extension connected (no 409), sends pi-phone's commands to the profile it chose, and tells each profile whether it is used (PP-642)", async () => {
    const lines: string[] = [];
    const host = await startHost({ port: 0, log: (line: string) => lines.push(line) });
    const pi = await controller(host.port, host.token);
    const ws = extensionSocket(`chrome-extension://${EXTENSION_ID}`);
    const make = (tabs: Tab[]) => {
        const fake = fakeChrome(tabs);
        const relay = createRelay({ chrome: fake.chrome, WebSocket: ws, fetch: (url: string, init: RequestInit) => fetch(url, init), userAgent: "Chrome/158.0.0.0", port: host.port });

        relays.push(relay);

        return { fake, relay };
    };
    const work = make(WORK_TABS());
    const home = make(HOME_TABS());

    // The person named one profile in its popup; the other keeps its default name.
    await work.relay.setLabel("Work");
    await work.relay.connect();
    await home.relay.connect();
    await until(() => pi.profiles().length === 2);

    const homeId = (await home.relay.status()).profile;
    const homeLabel = `Profile ${homeId.slice(0, 4)}`;

    assert.deepEqual(pi.profiles().sort(), [homeLabel, "Work"].sort());
    assert.equal((await work.relay.status()).connected, true);
    assert.equal((await home.relay.status()).connected, true, "the second profile is let in too");
    assert.ok(!lines.some((line) => /409|refused/.test(line)));

    const status = (await pi.send("Relay.status")).result as { version: string; extension: { connected: boolean; profile?: string; profiles: { label: string }[] } };

    assert.equal(status.version, HOST_VERSION);
    assert.equal(status.extension.connected, true);
    assert.equal(status.extension.profile, undefined, "none chosen with two connected");
    assert.equal(status.extension.profiles.length, 2);

    // Two profiles and none chosen: a command says to choose, and reaches neither.
    assert.match(String(((await pi.send("Relay.activeTab")).error as { message: string }).message), /Several Chrome profiles are connected \(.*Work.*\): pi-phone chooses one first/);

    // Each profile with its tab in front, for the card.
    const listed = ((await pi.send("Relay.profiles")).result as { profiles: { profile: string; label: string; front: { title: string; url: string } | null }[] }).profiles;

    assert.deepEqual(listed.map((each) => [each.label, each.front?.title]).sort(), [[homeLabel, "Cart"], ["Work", "Inbox"]].sort());

    // pi-phone chooses Home: its commands go there, and only there.
    assert.deepEqual((await pi.send("Relay.select", { profile: homeId })).result, { profile: homeId, label: homeLabel });
    assert.equal(((await pi.send("Relay.activeTab")).result as { title: string }).title, "Cart");
    await pi.send("Relay.who", { who: "session 3" });
    await until(() => pi.heard.some((each) => each.method === "Relay.extension" && (each.params as { selected?: string }).selected === homeId));
    await waitUntil(async () => (await work.relay.status()).use.who === "session 3" && (await home.relay.status()).use.who === "session 3", "each profile told", 3000);

    const homeState = await home.relay.status();
    const workState = await work.relay.status();

    assert.deepEqual(homeState.use, { selected: true, who: "session 3", using: homeLabel });
    assert.equal(homeState.who, "session 3");
    assert.deepEqual(workState.use, { selected: false, who: "session 3", using: homeLabel }, "the other profile's popup says which one Pi uses");
    assert.equal(workState.who, "pi-phone");
    assert.equal((await pi.send("Relay.select", { profile: "nope" })).error !== undefined, true);

    // Named again in its popup: pi-phone hears the new name.
    await work.relay.setLabel("Work laptop");
    await until(() => pi.profiles().includes("Work laptop"));

    // The profile not used goes (Stop, or its Chrome closes): the one used goes on.
    await work.relay.stop();
    await until(() => pi.profiles().length === 1);
    assert.equal(((await pi.send("Relay.activeTab")).result as { title: string }).title, "Cart");

    // The one used is stopped by the person: pi-phone's commands are told why, not sent elsewhere.
    await home.relay.stop();
    await until(() => pi.profiles().length === 0);
    assert.match(String(((await pi.send("Relay.activeTab")).error as { message: string }).message), /The person stopped Pi in their Chrome/);
    assert.equal(((await pi.send("Relay.status")).result as { extension: { stopped: boolean; connected: boolean } }).extension.stopped, true);
    await work.relay.resume();
    await home.relay.resume();
    pi.pi.close();
    await host.closed;
});

test("an extension of before profiles (1.0.0: no profile in its hello) is a profile too, by its instance id; events reach pi-phone only from the profile chosen (PP-642)", async () => {
    const host = await startHost({ port: 0, log: () => {} });
    const pi = await controller(host.port, host.token);
    // The 1.0.0 extension's messages, as it sent them: its hello, and its answers.
    const old = new WebSocket(`ws://127.0.0.1:${host.port}/extension`, { origin: `chrome-extension://${EXTENSION_ID}` });
    const oldHeard: Record<string, unknown>[] = [];

    old.on("message", (raw) => {
        const message = JSON.parse(String(raw)) as { id?: number; method: string };

        oldHeard.push(message);

        if (typeof message.id === "number") {
            old.send(JSON.stringify({ id: message.id, result: message.method === "Relay.activeTab" ? { targetId: "OLD1", title: "Old tab", url: "https://old.example/" } : {} }));
        }
    });
    await new Promise((resolve) => old.once("open", resolve));
    old.send(JSON.stringify({ method: "Relay.hello", params: { version: "1", browser: "Chrome/150.0.0.0", userAgent: "", instance: "ABCDEF0123456789", tabs: 1 } }));

    const fake = fakeChrome(HOME_TABS());
    const relay = createRelay({ chrome: fake.chrome, WebSocket: extensionSocket(`chrome-extension://${EXTENSION_ID}`), fetch: (url: string, init: RequestInit) => fetch(url, init), userAgent: "Chrome/158.0.0.0", port: host.port });

    relays.push(relay);
    await relay.connect();
    await until(() => pi.profiles().length === 2);

    const listed = ((await pi.send("Relay.profiles")).result as { profiles: { profile: string; label: string; legacy?: boolean; front: { title: string } | null }[] }).profiles;
    const legacy = listed.find((each) => each.legacy === true)!;

    assert.equal(legacy.profile, "ABCDEF0123456789");
    assert.equal(legacy.label, "Profile ABCD");
    assert.equal(legacy.front?.title, "Old tab");

    // Before a choice, its events go nowhere; chosen, they reach pi-phone, and its commands go to it.
    old.send(JSON.stringify({ method: "Page.loadEventFired", params: { timestamp: 1 }, sessionId: "relay-1" }));
    await sleep(100);
    assert.ok(!pi.heard.some((each) => each.method === "Page.loadEventFired"));
    await pi.send("Relay.select", { profile: legacy.profile });
    old.send(JSON.stringify({ method: "Page.loadEventFired", params: { timestamp: 2 }, sessionId: "relay-1" }));
    await until(() => pi.heard.some((each) => each.method === "Page.loadEventFired"));
    assert.equal(((await pi.send("Relay.activeTab")).result as { title: string }).title, "Old tab");
    await pi.send("Relay.who", { who: "session 4" });
    assert.ok(oldHeard.some((each) => each.method === "Relay.who"), "an old extension still hears Relay.who, as before");
    assert.ok(!oldHeard.some((each) => each.method === "Relay.state"), "and nothing it does not know");
    assert.equal(profileLabel("  Work\n laptop ", "x"), "Work laptop");
    assert.equal(profileLabel("", "1234abcd"), "Profile 1234");
    old.close();
    pi.pi.close();
    await host.closed;
});

test("the extension names its profile (popup's Profile name, kept in this profile) and, refused by a host, tries again later and later (PP-642)", async () => {
    let clock = 1_000_000;
    let tries = 0;

    /** A host that refuses (as 1.0.0 refused a second profile with 409): the socket closes before it opens. */
    class Refused {
        readyState = 0;
        onopen: (() => void) | undefined;
        onmessage: (() => void) | undefined;
        onclose: (() => void) | undefined;
        onerror: (() => void) | undefined;
        constructor() {
            tries++;
            queueMicrotask(() => {
                this.readyState = 3;
                this.onerror?.();
                this.onclose?.();
            });
        }
        send() {}
        close() {}
    }

    const fake = fakeChrome(TABS());
    const relay = createRelay({ chrome: fake.chrome, WebSocket: Refused, fetch: relayFetch, backoffMs: 1000, now: () => clock });

    relays.push(relay);
    await relay.connect();
    await sleep(0);
    assert.equal(tries, 1);
    assert.equal((await relay.status()).retryAt, clock + 1000);

    // Not before its time: neither connect nor the 30-second alarm's watch tries.
    await relay.connect();
    await relay.watch(1, 5);
    assert.equal(tries, 1);

    clock += 1000;
    await relay.connect();
    await sleep(0);
    assert.equal(tries, 2);
    assert.equal((await relay.status()).retryAt, clock + 2000, "twice as long");
    clock += 1999;
    await relay.connect();
    assert.equal(tries, 2);
    clock += 1;
    await relay.connect();
    await sleep(0);
    assert.equal((await relay.status()).retryAt, clock + 4000);

    for (let i = 0; i < 20; i++) {
        clock = (await relay.status()).retryAt ?? clock;
        await relay.connect();
        await sleep(0);
    }

    assert.equal((await relay.status()).retryAt, clock + BACKOFF_MAX_MS, "at most 5 minutes apart");

    // Resume (the person) tries at once.
    await relay.resume();
    await sleep(0);
    assert.equal((await relay.status()).retryAt, clock + 1000);

    // With a host that lets it in: its profile id (kept in this profile) and its name in its hello.
    const named = await connected(TABS());
    const hello = named.socket.sent.find((each) => each.method === "Relay.hello")!.params as { profile: string; instance: string; label: string };

    assert.match(hello.profile, /^[0-9A-F]{16}$/);
    assert.equal(hello.profile, hello.instance);
    assert.equal(named.local.instance, hello.profile);
    assert.equal(hello.label, `Profile ${hello.profile.slice(0, 4)}`);
    await named.relay.setLabel("  Home\n PC ");
    assert.equal(named.local.label, "Home PC");
    assert.deepEqual(named.socket.sent.at(-1), { method: "Relay.profile", params: { label: "Home PC" } });
    assert.equal((await named.relay.status()).named, true);
    await named.relay.setLabel("");
    assert.equal((await named.relay.status()).label, `Profile ${hello.profile.slice(0, 4)}`);
    assert.equal((await named.relay.status()).named, false);
    assert.equal((await named.relay.status()).retryAt, null);
});

test("the relay's helpers: host versions compared, a profile found by its name or id (PP-642)", () => {
    assert.ok(versionAtLeast("1.1.0", PROFILES_SINCE));
    assert.ok(versionAtLeast("1.10.0", "1.9.9"));
    assert.ok(!versionAtLeast("1.0.0", PROFILES_SINCE));
    assert.ok(!versionAtLeast(undefined, PROFILES_SINCE));

    const profiles = [
        { profile: "AAAA111122223333", label: "Work", stopped: false },
        { profile: "BBBB111122223333", label: "Home", stopped: false },
    ];

    assert.equal(findProfile(profiles, " home ")?.profile, "BBBB111122223333");
    assert.equal(findProfile(profiles, "AAAA111122223333")?.label, "Work");
    assert.equal(findProfile(profiles, "Personal"), undefined);
});

/** browser_relay through the app with two Chrome profiles of fake Chrome behind real hosts on loopback. */
test("browser_relay with two Chrome profiles: the card asks the owner to choose, naming each with its tab in front; Pi gets that profile's tab, the audit names it; a profile named needs no choice (PP-642)", { timeout: 120_000 }, async () => {
    const port = await new Promise<number>((resolve) => {
        const probe = netServer();

        probe.listen(0, "127.0.0.1", () => {
            const { port: free } = probe.address() as { port: number };

            probe.close(() => resolve(free));
        });
    });
    const ws = extensionSocket(`chrome-extension://${EXTENSION_ID}`);
    const make = (tabs: Tab[], label: string) => {
        const fake = fakeChrome(tabs);
        const relay = createRelay({ chrome: fake.chrome, WebSocket: ws, fetch: (url: string, init: RequestInit) => fetch(url, init), userAgent: "Chrome/158.0.0.0", port });

        relays.push(relay);
        void relay.setLabel(label);

        return { fake, relay };
    };
    const work = make(WORK_TABS(), "Work");
    const home = make(HOME_TABS(), "Home");
    let host: Awaited<ReturnType<typeof startHost>> | undefined;
    const access = {
        name: "laptop",
        home: "/home/me",
        run: async () => ({ code: 0, out: "" }),
        writeFile: async () => {},
        forward: async (remote: number) => ({ port: remote, close: () => {} }),
        // ssh's stand-in: the host starts here on the extension's port; each profile finds it on its own (Work first).
        launch: (_command: string, onOutput: (text: string) => void) => {
            let end: (value: { code: number; out: string }) => void = () => {};
            const ended = new Promise<{ code: number; out: string }>((resolve) => (end = resolve));

            void startHost({ port, log: () => {} }).then((started) => {
                host = started;
                onOutput(`${JSON.stringify({ port: started.port, token: started.token })}\n`);
                void started.closed.then(() => end({ code: 0, out: "" }));
                void work.relay.connect().then(() => sleep(300)).then(() => home.relay.connect());
            });

            return { ended, stop: () => host?.stop() };
        },
    };
    const calls: Record<string, [string, Record<string, unknown>]> = {};
    const route: FauxResponseStep = (request) => {
        const { role, text } = lastText(request as never);

        for (const [said, [tool, args]] of Object.entries(calls)) {
            if (role === "user" && text.endsWith(said)) {
                return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
            }
        }

        return fauxAssistantMessage([fauxText(role === "toolResult" ? `told: ${text}` : "ok")]);
    };
    const app: App = await openApp(scriptedModel(route), join(root, "chrome-relay-profiles"), undefined, {
        browserMachines: {
            list: () => [{ id: "m1", name: "laptop", connected: true, platform: "linux", relay: "1.1.0" }],
            access: () => access as never,
        },
    });

    try {
        app.setBrowserRelay(owner(app), true);

        const id = await newSession(app);
        const turn = async (text: string, answer?: (card: ReturnType<App["approvals"]["all"]>[number]) => Promise<unknown>) => {
            const { submissionId } = await app.commands.submit(id as never, owner(app), { text, requestId: crypto.randomUUID() });
            let card: ReturnType<App["approvals"]["all"]>[number] | undefined;

            if (answer !== undefined) {
                await waitUntil(() => app.approvals.forConversation(id as never).length > 0, "the card", 60_000);
                card = app.approvals.forConversation(id as never)[0]!;
                await answer(card);
            }

            await (await app.harness.submission(submissionId, context))!.wait(context);

            // What the model was told, its JSON escapes undone (quotes and new lines as Pi reads them).
            return { said: (await modelTexts(app, id as never)).at(-1)!.replace(/\\"/g, '"').replace(/\\n/g, "\n"), card };
        };

        // Two profiles, none named: the card asks which, each with its tab in front.
        calls["use my chrome"] = ["browser_relay", { machine: "laptop" }];

        const chose = await turn("use my chrome", async (card) => {
            const form = card.form as { type: string; profiles: { id: string; label: string; browser: string; front: { title: string; url: string } | null }[] };

            assert.equal(form?.type, "relay-profile", `the card: ${card.tool} ${card.subject}`);
            assert.deepEqual(form.profiles.map((each) => [each.label, each.browser, each.front?.title, each.front?.url]).sort(), [
                ["Home", "Chrome/158.0.0.0", "Cart", "https://shop.example/cart"],
                ["Work", "Chrome/158.0.0.0", "Inbox", "https://mail.example/inbox"],
            ]);
            assert.match(card.subject, /choose the profile\nMachine: laptop\nChrome profiles connected \(2\):\n1\. "(Work|Home)" \(Chrome\/158\.0\.0\.0\); tab in front: (Inbox|Cart)/);

            // Approve needs one of the card's profiles, and is the owner's.
            await assert.rejects(app.answerApproval(card.id, true, owner(app)), /Choose one of the card's Chrome profiles/);
            await assert.rejects(app.answerApproval(card.id, true, owner(app), false, { profile: "nope" }), /Choose one of the card's Chrome profiles/);
            await app.answerApproval(card.id, true, owner(app), false, { profile: form.profiles.find((each) => each.label === "Home")!.id });
        });

        assert.match(chose.said, /uses your Chrome on laptop through the relay, in the profile "Home"/);
        assert.deepEqual((await home.relay.status()).tabs.map((each) => each.title), ["Cart"], "Home's tab in front is Pi's");
        assert.deepEqual((await work.relay.status()).tabs, [], "Work's tabs stay the person's");
        assert.deepEqual((await work.relay.status()).use, { selected: false, who: `session ${id}`, using: "Home" });
        assert.equal((await home.relay.status()).use.selected, true);

        const status = app.relayStatus("laptop");

        assert.equal(status.profile, "Home");
        assert.ok(status.audit!.some((each) => each.method === "Relay.who" && each.profile === "Home"), "the audit names the profile");

        calls["relay status"] = ["browser_relay", { machine: "laptop", op: "status" }];

        const report = (await turn("relay status")).said;

        assert.match(report, /Chrome profiles connected \(2\):/);
        assert.match(report, /- "Work" \(Chrome\/158\.0\.0\.0\); tab in front: Inbox — https:\/\/mail\.example\/inbox/);
        assert.match(report, new RegExp(`Session ${id} uses it, in the profile "Home"`));
        assert.match(report, new RegExp(`session ${id} "Home" browser Relay\\.who`));

        calls["let go"] = ["browser_detach", {}];
        assert.match((await turn("let go")).said, /the relay stopped/);
        await waitUntil(async () => (await home.relay.status()).tabs.length === 0, "Home's tab given back", 10_000);

        // A profile named (any case): no choice on the card, which names it; its tab in front is Pi's.
        calls["use work"] = ["browser_relay", { machine: "laptop", profile: "work" }];

        const named = await turn("use work", async (card) => {
            assert.equal(card.form, undefined);
            assert.match(card.subject, /Browser: Chrome\/158\.0\.0\.0 \(pi-phone's relay extension\)\nProfile: Work( \(of 2 connected\))?\nTab: Inbox — https:\/\/mail\.example\/inbox, and those Pi opens there/);
            await app.answerApproval(card.id, true, owner(app));
        });

        assert.match(named.said, /in the profile "Work"/);
        assert.deepEqual((await work.relay.status()).tabs.map((each) => each.title), ["Inbox"]);
        assert.deepEqual((await home.relay.status()).tabs, []);
        assert.match((await turn("let go")).said, /the relay stopped/);

        // A profile that is not connected: what is, by name.
        calls["use personal"] = ["browser_relay", { machine: "laptop", profile: "Personal" }];
        assert.match((await turn("use personal")).said, /No Chrome profile "Personal" is connected on laptop; connected: "(Work|Home)", "(Work|Home)"/);
    } finally {
        await app.close();
        host?.stop();
    }
});
