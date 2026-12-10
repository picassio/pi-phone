// The guard on DevTools commands that wipe a profile's stored data (PP-637; src/server/browser/cdp.ts `wipeOf`): on
// 2026-12-10 Storage.clearCookies and then Storage.setCookies wiped the 220 cookies of Pi's browser's profile on
// tualh-laptop (PP-630). Each such command is refused by `Cdp.send` and never reaches the browser (a fake DevTools
// records every message it gets), on a connection and on a page's session alike; the commands pi-phone needs still go.
// Every engine talks DevTools only through `Cdp` (no other file opens a DevTools socket). In a real Chrome (a profile
// of its own, removed after), a cookie outlives a refused Storage.clearCookies.
import { cleanUp } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { WebSocketServer } from "ws";
import { Cdp, WipeRefused, wipeOf } from "../src/server/browser/cdp.ts";
import { ChromeEngine } from "../src/server/browser/pi-browser.ts";

after(() => cleanUp());

const ORIGIN = "https://g2.com";
const STORAGE_ID = { securityOrigin: ORIGIN, isLocalStorage: true };

/** Every command that deletes stored data, with parameters as a caller would give them. */
const WIPING: [string, Record<string, unknown>][] = [
    ["Storage.clearCookies", {}],
    ["Storage.clearCookies", { browserContextId: "ctx" }],
    ["Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "all" }],
    ["Storage.clearDataForOrigin", { origin: ORIGIN, storageTypes: "cookies" }],
    ["Storage.clearDataForStorageKey", { storageKey: `${ORIGIN}/`, storageTypes: "all" }],
    ["Storage.clearSharedStorageEntries", { ownerOrigin: ORIGIN }],
    ["Storage.deleteSharedStorageEntry", { ownerOrigin: ORIGIN, key: "k" }],
    ["Storage.deleteStorageBucket", { bucket: { storageKey: `${ORIGIN}/`, name: "b" } }],
    ["Storage.clearTrustTokens", { issuerOrigin: ORIGIN }],
    ["Storage.setCookies", { cookies: [] }],
    ["Storage.setCookies", {}],
    ["Network.clearBrowserCookies", {}],
    ["Network.clearBrowserCache", {}],
    ["Network.deleteCookies", { domain: ".g2.com" }],
    ["Network.deleteCookies", { name: "", url: `${ORIGIN}/` }],
    ["Network.deleteCookies", { name: "cf_clearance" }],
    ["DOMStorage.clear", { storageId: STORAGE_ID }],
    ["IndexedDB.clearObjectStore", { securityOrigin: ORIGIN, databaseName: "db", objectStoreName: "s" }],
    ["IndexedDB.deleteDatabase", { securityOrigin: ORIGIN, databaseName: "db" }],
    ["IndexedDB.deleteObjectStoreEntries", { securityOrigin: ORIGIN, databaseName: "db", objectStoreName: "s", keyRange: {} }],
    ["CacheStorage.deleteCache", { cacheId: "c" }],
    ["CacheStorage.deleteEntry", { cacheId: "c", request: `${ORIGIN}/` }],
    ["Target.disposeBrowserContext", { browserContextId: "ctx" }],
];

/** Commands that read or write without deleting a profile's data, and those pi-phone sends: they go. */
const ALLOWED: [string, Record<string, unknown>][] = [
    ["Network.getCookies", { urls: [`${ORIGIN}/`] }],
    ["Storage.getCookies", {}],
    ["Storage.setCookies", { cookies: [{ name: "a", value: "b", domain: "pi.test", path: "/" }] }],
    ["Network.deleteCookies", { name: "cf_clearance", domain: ".nopecha.com", partitionKey: { topLevelSite: "https://nopecha.com", hasCrossSiteAncestor: false } }],
    ["Network.deleteCookies", { name: "a", url: "https://pi.test/" }],
    ["DOMStorage.getDOMStorageItems", { storageId: STORAGE_ID }],
    ["Network.setCacheDisabled", { cacheDisabled: true }],
    ["Page.navigate", { url: "https://example.org/" }],
];

/** A DevTools that answers every command with an empty result (a session for Target.attachToTarget), noting each. */
async function fakeDevtools(): Promise<{ url: string; got: { method: string; sessionId?: string }[]; close: () => void }> {
    const server = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    const got: { method: string; sessionId?: string }[] = [];

    server.on("connection", (socket) => {
        socket.on("message", (raw) => {
            const { id, method, sessionId } = JSON.parse(String(raw)) as { id: number; method: string; sessionId?: string };

            got.push({ method, ...(sessionId === undefined ? {} : { sessionId }) });
            socket.send(JSON.stringify({ id, result: method === "Target.attachToTarget" ? { sessionId: "page-1" } : {}, ...(sessionId === undefined ? {} : { sessionId }) }));
        });
    });
    await new Promise((resolve) => server.once("listening", resolve));

    return { url: `ws://127.0.0.1:${(server.address() as AddressInfo).port}/devtools/browser/x`, got, close: () => server.close() };
}

test("each DevTools command that deletes a profile's stored data says so; the ones pi-phone sends do not (PP-637)", () => {
    for (const [method, params] of WIPING) {
        assert.ok(wipeOf(method, params) !== undefined, `${method} ${JSON.stringify(params)} wipes`);
    }

    for (const [method, params] of ALLOWED) {
        assert.equal(wipeOf(method, params), undefined, `${method} ${JSON.stringify(params)} deletes nothing`);
    }

    assert.equal(wipeOf("Storage.clearCookies"), "every cookie of the profile");
});

test("a command that wipes stored data is refused and never sent, on a connection and on a page's session; the others go (PP-637)", async () => {
    const devtools = await fakeDevtools();
    const browser = await Cdp.connect({ url: devtools.url });

    try {
        const page = await browser.attach("target-1");

        for (const cdp of [browser, page]) {
            for (const [method, params] of WIPING) {
                const before = devtools.got.length;

                await assert.rejects(cdp.send(method, params), (error: unknown) => {
                    assert.ok(error instanceof WipeRefused, `${method}: ${String(error)}`);
                    assert.match((error as Error).message, new RegExp(`^pi-phone does not send ${method.replace(".", "\\.")}: it deletes .+ Nothing was sent \\(PP-637\\)\\.$`));

                    return true;
                });
                assert.equal(devtools.got.length, before, `${method} was not sent`);
            }

            for (const [method, params] of ALLOWED) {
                await cdp.send(method, params);
            }
        }

        // Only the attach and the allowed commands reached DevTools, twice: on the connection, then on the session.
        assert.deepEqual(
            devtools.got.map((each) => each.method),
            ["Target.attachToTarget", ...ALLOWED.map(([method]) => method), ...ALLOWED.map(([method]) => method)],
        );
        assert.deepEqual(
            devtools.got.slice(1 + ALLOWED.length).map((each) => each.sessionId),
            ALLOWED.map(() => "page-1"),
        );
        assert.ok(!browser.closed && !page.closed, "a refusal leaves the connection as it was");
    } finally {
        browser.close();
        devtools.close();
    }
});

test("every engine talks DevTools only through Cdp: no other file of the app opens a DevTools socket or writes a command itself (PP-637)", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
        for (const name of readdirSync(dir)) {
            const path = join(dir, name);

            if (statSync(path).isDirectory()) {
                walk(path);
            } else if (/\.(ts|js|mjs)$/.test(name)) {
                files.push(path);
            }
        }
    };

    walk(new URL("../src", import.meta.url).pathname);

    const sockets = files.filter((path) => /new WebSocket\(/.test(readFileSync(path, "utf8")));
    const relative = (path: string) => path.slice(path.lastIndexOf("/src/") + 1);

    // The others are OpenAI's realtime voice and transcription sockets.
    assert.deepEqual(sockets.map(relative).sort(), ["src/server/audio.ts", "src/server/browser/cdp.ts", "src/server/voice-bridge.ts"]);

    for (const path of sockets.filter((each) => !each.endsWith("cdp.ts"))) {
        assert.doesNotMatch(readFileSync(path, "utf8"), /devtools|webSocketDebuggerUrl|Storage\.|Network\./i, relative(path));
    }

    // A DevTools command is a message with an id and a method: only cdp.ts writes one.
    const writers = files.filter((path) => /JSON\.stringify\(\{\s*id[,:][^}]*\bmethod\b/.test(readFileSync(path, "utf8")));

    assert.deepEqual(writers.map(relative), ["src/server/browser/cdp.ts"]);
});

const chrome = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].find((name) => {
    try {
        execFileSync("which", [name], { stdio: "ignore" });

        return true;
    } catch {
        return false;
    }
});

test("in a real Chrome (a profile of its own), Storage.clearCookies on a tab's connection is refused and the cookie is still there (PP-637)", { skip: chrome === undefined ? "no Chrome on this machine (CI runs it)" : false }, async () => {
    const server: Server = createServer((_request, response) => {
        response.writeHead(200, { "content-type": "text/html", "set-cookie": "kept=yes; Path=/; Max-Age=3600" });
        response.end("<!doctype html><title>Cookie</title>");
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    const engine = new ChromeEngine(chrome!, ["--no-sandbox"]);

    try {
        const tab = await engine.newTab();
        const cdp = await engine.connect(tab);

        await cdp.send("Page.enable");
        await cdp.send("Page.navigate", { url });

        const cookies = async () => (await cdp.send<{ cookies: { name: string }[] }>("Network.getCookies", { urls: [url] })).cookies.map((each) => each.name);

        for (const until = Date.now() + 10_000; Date.now() < until && !(await cookies()).includes("kept"); ) {
            await new Promise((resolve) => setTimeout(resolve, 100));
        }

        assert.deepEqual(await cookies(), ["kept"]);

        for (const [method, params] of [
            ["Storage.clearCookies", {}],
            ["Network.clearBrowserCookies", {}],
            ["Storage.clearDataForOrigin", { origin: url.slice(0, -1), storageTypes: "all" }],
        ] as const) {
            await assert.rejects(cdp.send(method, params), WipeRefused);
        }

        assert.deepEqual(await cookies(), ["kept"], "the cookie outlived them");
        cdp.close();
    } finally {
        await engine.close();
        server.close();
    }
});
