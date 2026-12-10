// The network log of a tab in Pi's browser (PP-635; src/server/browser/network-recorder.ts): DevTools' Network events
// as fixtures, no network. What an entry keeps (masked addresses, header names only, never a cookie or a key), the ring
// and its memory, Network on only while read, the body only when asked, and browser_network behind its setting. Then
// PiBrowser on a fake DevTools: off by default (no Network.enable, no snapshot line), on it records and the tab's close
// takes the log.
import { cleanUp } from "./helpers.ts";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import { WebSocketServer, type WebSocket } from "ws";
import { Cdp } from "../src/server/browser/cdp.ts";
import {
    entryBytes,
    entryWords,
    maskBody,
    maskUrl,
    NETWORK_OFF,
    NETWORK_RING,
    NetworkRecorder,
    networkTable,
    pick,
    secretShaped,
    sensitiveName,
} from "../src/server/browser/network-recorder.ts";
import type { BrowserPage } from "../src/server/browser/page.ts";
import { type BrowserEngine, PiBrowser } from "../src/server/browser/pi-browser.ts";
import createBrowser, { BROWSING, NETWORK_PROMPT } from "../src/server/extensions/browser.ts";
import { DEFERRED_TOOLS } from "../src/server/deferred-tools.ts";
import { BUILT_IN_TOOLS } from "../src/server/reload.ts";

after(() => cleanUp());

/** A page's DevTools connection as the recorder sees it: commands kept, events fired by the test. */
class FakeCdp {
    readonly sent: { method: string; params: Record<string, unknown> }[] = [];
    readonly #listeners = new Map<string, Set<(params: Record<string, unknown>) => void>>();
    bodies = new Map<string, { body: string; base64Encoded: boolean }>();
    failEnable: string | undefined;

    send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
        this.sent.push({ method, params });

        if (method === "Network.enable" && this.failEnable !== undefined) {
            return Promise.reject(new Error(this.failEnable));
        }

        if (method === "Network.getResponseBody") {
            const body = this.bodies.get(String(params.requestId));

            return body === undefined ? Promise.reject(new Error("No resource with given identifier found")) : Promise.resolve(body as T);
        }

        return Promise.resolve({} as T);
    }

    on(method: string, listener: (params: Record<string, unknown>) => void): () => void {
        const set = this.#listeners.get(method) ?? new Set();

        set.add(listener);
        this.#listeners.set(method, set);

        return () => set.delete(listener);
    }

    fire(method: string, params: Record<string, unknown>): void {
        for (const listener of this.#listeners.get(method) ?? []) {
            listener(params);
        }
    }

    listening(): number {
        return [...this.#listeners.values()].reduce((sum, set) => sum + set.size, 0);
    }

    count(method: string): number {
        return this.sent.filter((each) => each.method === method).length;
    }
}

/** A request's life as Chrome tells it: sent, answered, finished (CDP timestamps in seconds). */
function life(cdp: FakeCdp, id: string, request: Record<string, unknown>, response: Record<string, unknown>, more: { type?: string; at?: number; took?: number; size?: number } = {}): void {
    const at = more.at ?? 1000;

    cdp.fire("Network.requestWillBeSent", { requestId: id, request: { method: "GET", headers: {}, ...request }, timestamp: at, wallTime: 1_765_000_000 + at, type: more.type ?? "Fetch" });
    cdp.fire("Network.responseReceived", { requestId: id, type: more.type ?? "Fetch", response: { status: 200, mimeType: "application/json", headers: {}, ...response } });
    cdp.fire("Network.loadingFinished", { requestId: id, timestamp: at + (more.took ?? 0.143), encodedDataLength: more.size ?? 4200 });
}

const SECRET = "sk-live-0123456789abcdefSECRET";
const hideSecret = (text: string) => text.split(SECRET).join("[secret SHOP_KEY]");

test("a fetch's life is one entry: seq, time, method, masked address, status, mime, type, size, duration, cache; header names only", async () => {
    const cdp = new FakeCdp();
    const recorder = new NetworkRecorder(cdp, { hide: hideSecret });

    await recorder.start();
    assert.deepEqual(cdp.sent.map((each) => each.method), ["Network.enable"], "Network is on only once recording starts");
    assert.ok(Number(cdp.sent[0]!.params.maxTotalBufferSize) <= 8 * 1024 * 1024, "the browser keeps little of bodies");

    life(
        cdp,
        "r1",
        {
            url: "https://shop.test/api/items?page=2&q=shoes&access_token=abc123&sig=zz#top",
            method: "POST",
            hasPostData: true,
            postData: '{"password":"hunter2"}',
            headers: { Authorization: "Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl", Cookie: "sid=cookie-value-1", "x-api-key": SECRET, Accept: "application/json" },
        },
        { headers: { "Set-Cookie": "sid=set-cookie-value", "Content-Type": "application/json" }, fromDiskCache: true },
    );

    const [entry] = recorder.entries();

    assert.equal(entry!.seq, 1);
    assert.equal(entry!.ts, (1_765_000_000 + 1000) * 1000);
    assert.equal(entry!.method, "POST");
    assert.equal(entry!.url, "https://shop.test/api/items?page=2&q=shoes&access_token=[masked]&sig=[masked]");
    assert.equal(entry!.status, 200);
    assert.equal(entry!.mime, "application/json");
    assert.equal(entry!.type, "Fetch");
    assert.equal(entry!.size, 4200);
    assert.equal(entry!.ms, 143);
    assert.equal(entry!.fromCache, true);
    assert.equal(entry!.postData, true);
    assert.deepEqual(entry!.requestHeaders, ["authorization", "cookie", "x-api-key", "accept"]);
    assert.deepEqual(entry!.responseHeaders, ["set-cookie", "content-type"]);

    // Never a value of Authorization, Cookie, Set-Cookie or x-api-key, nor a request body, in anything it gives.
    const everything = JSON.stringify(recorder.entries()) + networkTable(recorder.entries(), "https://shop.test/") + entryWords(entry!);

    for (const value of ["eyJhbGci", "cookie-value-1", "set-cookie-value", SECRET, "hunter2", "abc123", "#top"]) {
        assert.ok(!everything.includes(value), `${value} is not kept`);
    }

    assert.match(networkTable(recorder.entries(), "https://shop.test/"), /^seq \| method \| path \| status \| ms \| size \| mime\n1 \| POST \| \/api\/items\?page=2&q=shoes&access_token=\[masked\]&sig=\[masked\] \| 200 \(cache\) \| 143 \| 4\.1 KB \| application\/json$/);
    recorder.dispose();
});

test("addresses: no user or fragment, sensitive names and secret-shaped values masked, secrets and card values hidden, data: kept short", () => {
    assert.equal(maskUrl("https://user:pw@api.test/v1/users/42?id=7#x"), "https://api.test/v1/users/42?id=7");
    assert.equal(maskUrl("https://api.test/cb?code=4/0Ab&state=xyz&clientSecret=s&X-Amz-Signature=f00&apiKey=k&redirect_uri=https%3A%2F%2Fa.test"), "https://api.test/cb?code=[masked]&state=[masked]&clientSecret=[masked]&X-Amz-Signature=[masked]&apiKey=[masked]&redirect_uri=https%3A%2F%2Fa.test");
    assert.equal(maskUrl("https://api.test/reset/eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl/done"), "https://api.test/reset/[masked]/done");
    assert.equal(maskUrl("https://api.test/x?cursor=a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8"), "https://api.test/x?cursor=[masked]", "a long random value is masked by its shape");
    assert.equal(maskUrl(`https://api.test/x?q=${SECRET}`, hideSecret), "https://api.test/x?q=[masked]", "a secret's value as a query value");
    assert.equal(maskUrl(`https://api.test/${SECRET}/x`, hideSecret), "https://api.test/[secret SHOP_KEY]/x", "a secret's value in the path");
    assert.equal(maskUrl("https://login.test/go?email=tuan%40example.test&next=%2Fhome", (text) => text, ["tuan@example.test"]), "https://login.test/go?email=[masked]&next=%2Fhome", "what the person typed on a card");
    assert.match(maskUrl(`data:image/png;base64,${"A".repeat(5000)}`), /^data:image\/png… \(5,02\d characters\)$/);
    assert.ok(maskUrl(`https://a.test/${"p".repeat(5000)}`).length <= 2048);
    assert.equal(maskUrl(`https://a.test/?note=${"n".repeat(100)}`).length, "https://a.test/?note=".length + 64 + 1, "a long plain value is cut");

    for (const name of ["token", "access_token", "refreshToken", "id-token", "api_key", "X-Api-Key", "password", "sessionid", "SAMLResponse", "csrf_token", "client_secret"]) {
        assert.ok(sensitiveName(name), name);
    }

    for (const name of ["page", "q", "id", "limit", "lang", "redirect_uri", "sort"]) {
        assert.ok(!sensitiveName(name), name);
    }

    assert.ok(secretShaped("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl"));
    assert.ok(!secretShaped("123e4567-e89b-12d3-a456-4266"), "a short id stays");
});

test("a redirect is two entries, the first answered by its status; a failed and a canceled request say why", async () => {
    const cdp = new FakeCdp();
    const recorder = new NetworkRecorder(cdp);

    await recorder.start();
    cdp.fire("Network.requestWillBeSent", { requestId: "d1", request: { url: "http://shop.test/", method: "GET", headers: {} }, timestamp: 10, wallTime: 1, type: "Document" });
    cdp.fire("Network.requestWillBeSent", {
        requestId: "d1",
        request: { url: "https://shop.test/", method: "GET", headers: {} },
        timestamp: 10.05,
        wallTime: 1.05,
        type: "Document",
        redirectResponse: { status: 301, mimeType: "text/html", headers: { Location: "https://shop.test/" } },
    });
    cdp.fire("Network.responseReceived", { requestId: "d1", type: "Document", response: { status: 200, mimeType: "text/html", headers: {} } });
    cdp.fire("Network.loadingFinished", { requestId: "d1", timestamp: 10.25, encodedDataLength: 900 });
    cdp.fire("Network.requestWillBeSent", { requestId: "f1", request: { url: "https://cdn.test/a.js", method: "GET", headers: {} }, timestamp: 11, wallTime: 2, type: "Script" });
    cdp.fire("Network.loadingFailed", { requestId: "f1", timestamp: 11.5, errorText: "net::ERR_NAME_NOT_RESOLVED" });
    cdp.fire("Network.requestWillBeSent", { requestId: "c1", request: { url: "https://shop.test/api/slow", method: "GET", headers: {} }, timestamp: 12, wallTime: 3, type: "XHR" });
    cdp.fire("Network.loadingFailed", { requestId: "c1", timestamp: 12.01, errorText: "net::ERR_ABORTED", canceled: true });
    cdp.fire("Network.requestWillBeSent", { requestId: "p1", request: { url: "https://shop.test/api/pending", method: "GET", headers: {} }, timestamp: 13, wallTime: 4, type: "Fetch" });

    const [first, second, failed, canceled, pending] = recorder.entries();

    assert.deepEqual({ status: first!.status, redirected: first!.redirected, ms: first!.ms, url: first!.url }, { status: 301, redirected: true, ms: 50, url: "http://shop.test/" });
    assert.deepEqual({ seq: second!.seq, status: second!.status, ms: second!.ms, size: second!.size }, { seq: 2, status: 200, ms: 200, size: 900 });
    assert.deepEqual({ failed: failed!.failed, ms: failed!.ms }, { failed: "net::ERR_NAME_NOT_RESOLVED", ms: 500 });
    assert.equal(canceled!.failed, "canceled");
    assert.equal(pending!.status, undefined);
    assert.match(networkTable(recorder.entries(), "https://shop.test/"), /\n1 \| GET \| http:\/\/shop\.test\/ \| 301 → \| 50 \|  \| text\/html\n2 \| GET \| \/ \| 200 \| 200 \| 900 B \| text\/html\n3 \| GET \| https:\/\/cdn\.test\/a\.js \| failed \(net::ERR_NAME_NOT_RESOLVED\) \| 500 \|  \| \n/);
    assert.equal(pick(recorder.entries(), { api: true }).matched, 2, "API calls: the XHR and the fetch");
    assert.deepEqual(pick(recorder.entries(), { filter: "CDN" }).shown.map((each) => each.seq), [3]);
    assert.deepEqual(pick(recorder.entries(), { since: 3, limit: 1 }).shown.map((each) => each.seq), [5]);
    recorder.dispose();
});

test(`a ring of ${NETWORK_RING} with its memory counted; clear forgets them, their numbers are not reused`, async () => {
    const cdp = new FakeCdp();
    const recorder = new NetworkRecorder(cdp);

    await recorder.start();

    for (let at = 1; at <= NETWORK_RING + 20; at++) {
        life(cdp, `r${at}`, { url: `https://shop.test/api/items/${at}?long=${"v".repeat(500)}` }, {}, { at });
    }

    const entries = recorder.entries();

    assert.equal(entries.length, NETWORK_RING);
    assert.equal(entries[0]!.seq, 21, "the oldest went first");
    assert.equal(recorder.seen, NETWORK_RING + 20);
    assert.equal(recorder.bytes, entries.reduce((sum, entry) => sum + entryBytes(entry), 0), "memory counted as they change and go");
    assert.ok(recorder.bytes < 1024 * 1024, `500 entries with long addresses take ${recorder.bytes} bytes`);
    assert.equal(recorder.clear(), NETWORK_RING);
    assert.equal(recorder.bytes, 0);
    life(cdp, "again", { url: "https://shop.test/" }, {});
    assert.equal(recorder.entries()[0]!.seq, NETWORK_RING + 21);
    recorder.dispose();
});

test("Network is on only while read: unread, it turns off (Network.disable) and hears nothing; a read starts it again", async () => {
    const cdp = new FakeCdp();
    const recorder = new NetworkRecorder(cdp, { idleMs: 40 });

    await recorder.start();
    life(cdp, "a", { url: "https://shop.test/a" }, {});
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(await recorder.read(), false, "a read keeps it on");
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(recorder.state.recording, true, "read 25 ms ago: still on");
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.deepEqual(recorder.state, { recording: false, why: "unread" });
    assert.equal(cdp.count("Network.disable"), 1);
    assert.equal(cdp.listening(), 0, "no listener left");
    life(cdp, "b", { url: "https://shop.test/b" }, {});
    assert.equal(recorder.entries().length, 1, "the log stays, nothing new is heard");
    await assert.rejects(recorder.body(1), /Recording is off/);
    assert.equal(await recorder.read(), true, "a read starts it again");
    assert.equal(cdp.count("Network.enable"), 2);
    life(cdp, "c", { url: "https://shop.test/c" }, {});
    assert.equal(recorder.entries().length, 2);
    recorder.dispose();
});

test("a failed start says why; dispose sends nothing (the tab is gone), close turns Network off and forgets", async () => {
    const failing = new FakeCdp();

    failing.failEnable = "'Network.enable' wasn't found";

    const broken = new NetworkRecorder(failing);

    await broken.start();
    assert.deepEqual(broken.state, { recording: false, why: { error: "'Network.enable' wasn't found" } });
    assert.equal(failing.listening(), 0);

    const cdp = new FakeCdp();
    const gone = new NetworkRecorder(cdp);

    await gone.start();
    life(cdp, "a", { url: "https://shop.test/a" }, {});
    gone.dispose();
    assert.equal(cdp.count("Network.disable"), 0, "a closed tab's connection is not asked");
    assert.equal(cdp.listening(), 0);
    assert.equal(gone.entries().length, 0);
    assert.equal(await gone.read(), false, "a disposed recorder never starts again");
    assert.equal(cdp.count("Network.enable"), 1);

    const live = new FakeCdp();
    const off = new NetworkRecorder(live);

    await off.start();
    life(live, "a", { url: "https://shop.test/a" }, {});
    await off.close();
    assert.equal(live.count("Network.disable"), 1);
    assert.equal(off.entries().length, 0);
});

test("a body only when asked: from the browser, sensitive values masked, cut; binary described; not for a redirect or a failure", async () => {
    const cdp = new FakeCdp();
    const recorder = new NetworkRecorder(cdp, { hide: hideSecret });

    await recorder.start();
    life(cdp, "j1", { url: "https://shop.test/api/session" }, {});
    life(cdp, "i1", { url: "https://shop.test/logo.png" }, { mimeType: "image/png" }, { type: "Image" });
    life(cdp, "big", { url: "https://shop.test/api/big" }, {});
    cdp.fire("Network.requestWillBeSent", { requestId: "x1", request: { url: "https://shop.test/api/x", method: "GET", headers: {} }, timestamp: 1, wallTime: 1, type: "Fetch" });
    cdp.fire("Network.loadingFailed", { requestId: "x1", timestamp: 2, errorText: "net::ERR_FAILED" });
    assert.equal(cdp.count("Network.getResponseBody"), 0, "no body is read while recording");

    cdp.bodies.set("j1", { body: JSON.stringify({ user: "tuan", access_token: "tok-123", nested: { refresh_token: "r-456" }, key: SECRET, jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.c2lnbmF0dXJlc2lnbmF0dXJl" }), base64Encoded: false });
    cdp.bodies.set("i1", { body: "iVBORw0KGgo=", base64Encoded: true });
    cdp.bodies.set("big", { body: "x".repeat(70_000), base64Encoded: false });

    const json = await recorder.body(1);

    assert.ok("text" in json);
    assert.equal(json.text, '{"user":"tuan","access_token":"[masked]","nested":{"refresh_token":"[masked]"},"key":"[masked]","jwt":"[masked]"}');
    assert.deepEqual(cdp.sent.at(-1), { method: "Network.getResponseBody", params: { requestId: "j1" } });
    assert.deepEqual(await recorder.body(2), { binary: 9 });

    const big = await recorder.body(3, 1000);

    assert.ok("text" in big && big.cut && big.text.length === 1000 && big.length === 70_000);
    await assert.rejects(recorder.body(4), /failed \(net::ERR_FAILED\): it has no body/);
    await assert.rejects(recorder.body(99), /There is no request 99/);
    assert.equal(maskBody("grant_type=password&password=hunter2&username=tuan"), "grant_type=password&password=[masked]&username=tuan");
    recorder.dispose();
});

test("the snapshot's count: requests since the last mark", async () => {
    const cdp = new FakeCdp();
    const recorder = new NetworkRecorder(cdp);

    await recorder.start();
    life(cdp, "a", { url: "https://shop.test/a" }, {});
    life(cdp, "b", { url: "https://shop.test/b" }, {});
    assert.equal(recorder.sinceMark(), 2);
    assert.equal(recorder.sinceMark(), 0);
    life(cdp, "c", { url: "https://shop.test/c" }, {});
    assert.equal(recorder.sinceMark(), 1);
    recorder.dispose();
});

type Tool = { name: string; description: string; execute(args: unknown, api: unknown, context: unknown): Promise<{ output: { text: string }[]; isError?: boolean }> };

/** browser_network as the app has it, with a host whose setting and browser are given. */
function networkTool(on: boolean) {
    const asked: unknown[][] = [];
    const host = {
        browserNetwork: () => on,
        requesterOf: () => "owner-1",
        people: () => [{ id: "owner-1", role: "owner" }],
        browserFor: () => ({
            windowAsks: () => [],
            permissionAsks: () => [],
            network: async (...args: unknown[]) => {
                asked.push(args.slice(1));

                return "seq | method | path | status | ms | size | mime\n1 | GET | /api/items | 200 | 12 | 1.0 KB | application/json";
            },
        }),
    };
    const extension = createBrowser(host as never) as unknown as { tools: Tool[] };
    const tool = extension.tools.find((each) => each.name === "browser_network");

    assert.ok(tool, "browser_network is a tool");

    const api = { conversationId: 7, taskId: 1, callId: "c1", agent: async () => ({ cwd: "/work" }), snapshot: async () => undefined, getTask: async () => ({ input: { kind: "model", assistant: 1, callId: "c1" } }) };

    return { tool, asked, call: (args: Record<string, unknown>) => tool.execute(args, api, {}) };
}

test("browser_network: off until the owner turns browser.network on, naming the setting and the stealth cost; on, it reads through act, fenced", async () => {
    const off = networkTool(false);
    const refused = await off.call({ op: "list" });

    assert.equal(refused.isError, true);
    assert.equal(refused.output[0]!.text, NETWORK_OFF);
    assert.match(NETWORK_OFF, /browser\.network/);
    assert.match(NETWORK_OFF, /bot check/);
    assert.deepEqual(off.asked, [], "nothing ran");

    const on = networkTool(true);
    const listed = await on.call({ op: "list", api: true, limit: 20 });

    assert.equal(listed.isError, undefined);
    assert.match(listed.output[0]!.text, /1 \| GET \| \/api\/items \| 200/);
    assert.match(listed.output[0]!.text, /<page>\n[^]*\n<\/page>$/, "the page's words are fenced as its data");
    assert.deepEqual(on.asked, [["list", { api: true, limit: 20 }]]);

    const noSeq = await on.call({ op: "get" });

    assert.equal(noSeq.isError, true);
    assert.match(noSeq.output[0]!.text, /get needs seq/);
    await on.call({ op: "get", seq: 4, body: true });
    assert.deepEqual(on.asked.at(-1), ["get", { seq: 4, body: true }]);

    assert.match(on.tool.description, /bot check may notice/, "the description says Network is a surface a site may notice");

    // The prompt names it only while the setting is on: off, the browsing section is as before (the prompt budget).
    const browsing = (setting: boolean) =>
        (createBrowser({ browserNetwork: () => setting } as never) as unknown as { sections: { key: string; render(): string }[] }).sections.find((each) => each.key === "browsing")!.render();

    assert.equal(browsing(false), BROWSING);
    assert.equal(browsing(true), `${BROWSING} ${NETWORK_PROMPT}`);
    assert.doesNotMatch(BROWSING, /browser_network/);
    assert.ok(DEFERRED_TOOLS.includes("browser_network"), "deferred: loaded by tool_search");
    assert.ok(BUILT_IN_TOOLS.has("browser_network"));
});

/** A DevTools for PiBrowser's tab: answers its setup, keeps what it was asked, and sends Network events on demand. */
class FakeDevtools {
    readonly #server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    asked: string[] = [];
    #socket: WebSocket | undefined;

    constructor() {
        this.#server.on("connection", (socket) => {
            this.#socket = socket;
            socket.on("message", (raw) => {
                const { id, method, params } = JSON.parse(String(raw)) as { id: number; method: string; params?: Record<string, unknown> };

                this.asked.push(method);

                if (method === "Page.getFrameTree") {
                    return socket.send(JSON.stringify({ id, result: { frameTree: { frame: { id: "main" } } } }));
                }

                if (method === "Runtime.evaluate") {
                    const expression = String(params?.expression);
                    // The snapshot script (long) reads a page with nothing on it; its address and title; nothing else.
                    const value =
                        expression.length > 2000
                            ? { url: "https://shop.test/", title: "Shop", w: 1280, h: 800, text: "Shop", scroll: { y: 0, height: 800 }, actions: [], marker: 1, page_key: [1, 1], guards: {}, omitted: 0 }
                            : expression === "location.href"
                              ? "https://shop.test/"
                              : expression === "document.title"
                                ? "Shop"
                                : null;

                    return socket.send(JSON.stringify({ id, result: { result: value === null ? { type: "object", subtype: "null", value: null } : { type: typeof value === "string" ? "string" : "object", value } } }));
                }

                socket.send(JSON.stringify({ id, result: {} }));
            });
        });
    }

    get url(): string {
        return `ws://127.0.0.1:${(this.#server.address() as AddressInfo).port}/devtools/page/t1`;
    }

    listening(): Promise<void> {
        return this.#server.address() === null ? new Promise((resolve) => this.#server.once("listening", () => resolve())) : Promise.resolve();
    }

    event(method: string, params: Record<string, unknown>): void {
        this.#socket?.send(JSON.stringify({ method, params }));
    }

    count(method: string): number {
        return this.asked.filter((each) => each === method).length;
    }

    drop(): void {
        this.#socket?.terminate();
    }

    close(): Promise<void> {
        for (const client of this.#server.clients) {
            client.terminate();
        }

        return new Promise((resolve) => this.#server.close(() => resolve()));
    }
}

async function browserOn(devtools: FakeDevtools, network: () => boolean) {
    await devtools.listening();

    const engine: BrowserEngine = {
        label: "the fake Chrome",
        popups: false,
        asksWindows: false,
        watchWindows: () => () => {},
        local: true,
        actAsPhone: false,
        reopensToResize: false,
        tabs: async () => [],
        newTab: async () => "t1",
        connect: () => Cdp.connect({ url: devtools.url }),
        closeTab: async () => {},
        close: async () => {},
        pdf: async () => Buffer.alloc(0),
        picture: (_id: string, page: BrowserPage, quality: number) => page.screenshot(quality),
        stage: async (name: string) => name,
    };

    return new PiBrowser({ engine, session: 1, size: "desktop", changed: () => {}, frame: () => {}, log: () => {}, network, redact: hideSecret });
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

test("Pi's browser with the setting off: no Network.enable, no Network line, browser_network refuses (PP-635)", async () => {
    const devtools = new FakeDevtools();
    const browser = await browserOn(devtools, () => false);

    try {
        const page = await browser.snapshot(1);

        assert.equal(devtools.count("Network.enable"), 0, "the tab never turned Network on");
        assert.doesNotMatch(page, /Network:/);
        assert.equal(browser.state().network, undefined);
        await assert.rejects(browser.network(1, "list"), (error: Error) => error.message === NETWORK_OFF);
        await assert.rejects(browser.networkView(), (error: Error) => error.message === NETWORK_OFF);
    } finally {
        await browser.close();
        await devtools.close();
    }
});

test("Pi's browser with the setting on: the tab records from its start, the snapshot adds one line, list reads it, the setting off turns it off", async () => {
    const devtools = new FakeDevtools();
    let on = true;
    const browser = await browserOn(devtools, () => on);

    try {
        const first = await browser.snapshot(1);

        assert.equal(devtools.count("Network.enable"), 1);
        assert.match(first, /\nNetwork: 0 requests since the last snapshot \(browser_network list shows them\)\.$/);
        assert.equal(browser.state().network, true, "the panel offers its Network view");

        devtools.event("Network.requestWillBeSent", { requestId: "r1", request: { url: `https://shop.test/api/cart?key=${SECRET}`, method: "GET", headers: { Cookie: "sid=1" } }, timestamp: 5, wallTime: 1_765_000_000, type: "XHR" });
        devtools.event("Network.responseReceived", { requestId: "r1", type: "XHR", response: { status: 200, mimeType: "application/json", headers: {} } });
        devtools.event("Network.loadingFinished", { requestId: "r1", timestamp: 5.08, encodedDataLength: 321 });
        devtools.event("Network.requestWillBeSent", { requestId: "r2", request: { url: "https://shop.test/app.js", method: "GET", headers: {} }, timestamp: 5, wallTime: 1_765_000_000, type: "Script" });
        await settle();

        const second = await browser.snapshot(1);

        assert.match(second, /\nNetwork: 2 requests since the last snapshot/);
        assert.equal(second.split("\n").filter((line) => line.startsWith("Network:")).length, 1, "one line");

        const list = await browser.network(1, "list", { api: true });

        assert.match(list, /Network log of tab 1 \(https:\/\/shop\.test\/\): 2 requests seen, 2 kept/);
        assert.match(list, /\n1 \| GET \| \/api\/cart\?key=\[masked\] \| 200 \| 80 \| 321 B \| application\/json$/);
        assert.ok(!list.includes(SECRET) && !list.includes("sid=1"));
        assert.match(await browser.network(1, "get", { seq: 1 }), /Request header names: cookie\.\nResponse header names: none\.\nHeader values are never kept\./);

        const view = await browser.networkView();

        assert.equal(view.recording, true);
        assert.deepEqual(view.entries.map((each) => each.seq), [1, 2]);
        assert.match(await browser.network(1, "clear"), /Cleared 2 requests/);

        on = false;
        await browser.networkChanged();
        assert.equal(devtools.count("Network.disable"), 1, "off turns Network off in the tab");
        assert.equal(browser.state().network, undefined);
        assert.doesNotMatch(await browser.snapshot(1), /Network:/);
    } finally {
        await browser.close();
        await devtools.close();
    }
});

test("a tab whose connection ends takes its log with it", async () => {
    const devtools = new FakeDevtools();
    const browser = await browserOn(devtools, () => true);

    try {
        await browser.snapshot(1);
        devtools.event("Network.requestWillBeSent", { requestId: "r1", request: { url: "https://shop.test/a", method: "GET", headers: {} }, timestamp: 5, wallTime: 1, type: "Fetch" });
        await settle();
        assert.equal((await browser.networkView()).entries.length, 1);
        devtools.drop();
        await settle();
        assert.equal(browser.state().open, false, "the tab is gone");
        assert.deepEqual((await browser.networkView()).entries, [], "and its log");
    } finally {
        await browser.close();
        await devtools.close();
    }
});
