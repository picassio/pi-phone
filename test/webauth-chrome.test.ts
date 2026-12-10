// Web account providers in a real Chrome (PP-632), against a local stand-in for Gemini (no network): the work tab reads
// the page's tokens and cookies, the request goes from a world the page cannot see with the page's cookies, its answer
// streams, Stop closes its connection at the server, and a sign-in's browser shows only its own tab.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { ChromeEngine, PiBrowser } from "../src/server/browser/pi-browser.ts";
import { SignInEngine } from "../src/server/webauth/login.ts";
import { WebAuthProfiles } from "../src/server/webauth/profiles.ts";
import { GeminiSite } from "../src/server/webauth/providers/gemini.ts";
import type { ChatEvent } from "../src/server/webauth/types.ts";

const chrome = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"].find((name) => {
    try {
        execFileSync("which", [name], { stdio: "ignore" });

        return true;
    } catch {
        return false;
    }
});
const real = { skip: chrome === undefined ? "no Chrome on this machine (CI runs it)" : false } as const;
const FIXTURE = readFileSync(join(import.meta.dirname, "fixtures", "webauth", "gemini-stream.txt"), "utf8");
const ANSWER = 'Xin chào! Đây là câu trả lời từ Gemini.\n\nDòng hai có "ngoặc" và <thẻ>.';

/** What the stand-in saw of each StreamGenerate request: its cookie and form, and whether its connection closed early. */
const requests: { cookie: string; at: string | null; closedEarly: boolean }[] = [];
let mode: "answer" | "long" = "answer";
let server: Server;
let origin = "";
let engine: ChromeEngine;

const frame = (text: string) => {
    const line = JSON.stringify([["wrb.fr", null, JSON.stringify([null, ["c", "r"], null, null, [["rc", [text]]]])]]);

    return `${line.length}\n${line}\n`;
};

async function body(request: IncomingMessage): Promise<string> {
    let text = "";

    for await (const chunk of request) {
        text += String(chunk);
    }

    return text;
}

before(async () => {
    server = createServer(async (request, response) => {
        const path = (request.url ?? "/").split("?")[0]!;

        if (path === "/app") {
            // Google's session cookie (Secure: localhost is a secure context), and the page's tokens in a script.
            response.writeHead(200, { "content-type": "text/html", "set-cookie": "__Secure-1PSID=session-of-the-test; Secure; Path=/; Max-Age=3600" });
            response.end('<!doctype html><title>Gemini</title><script>window.WIZ_global_data = {"cfb2h":"boq_test_1","SNlM0e":"AT:9"};</script><p>app</p>');

            return;
        }

        if (path === "/signin") {
            response.writeHead(200, { "content-type": "text/html" });
            response.end("<!doctype html><title>Sign in</title><input type=password>");

            return;
        }

        if (path.endsWith("/StreamGenerate") && request.method === "POST") {
            const form = new URLSearchParams(await body(request));
            const seen = { cookie: request.headers.cookie ?? "", at: form.get("at"), closedEarly: false };

            requests.push(seen);
            response.writeHead(200, { "content-type": "application/json+protobuf; charset=UTF-8" });
            response.on("close", () => {
                if (!response.writableFinished) {
                    seen.closedEarly = true;
                }
            });

            const parts = mode === "answer" ? FIXTURE.match(/[\s\S]{1,120}/g)! : [")]}'\n\n", ...Array.from({ length: 100 }, (_, n) => frame(`word `.repeat(n + 1)))];

            for (const part of parts) {
                if (response.destroyed) {
                    return;
                }

                response.write(part);
                await new Promise((resolve) => setTimeout(resolve, mode === "answer" ? 30 : 100));
            }

            response.end();

            return;
        }

        response.writeHead(404);
        response.end();
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://localhost:${(server.address() as AddressInfo).port}`;

    if (chrome !== undefined) {
        // A sign-in page under a name of its own: Pi's browser opens no local address.
        engine = new ChromeEngine(chrome, ["--no-sandbox", `--host-resolver-rules=MAP signin.test 127.0.0.1:${(server.address() as AddressInfo).port}`]);
    }
});

after(async () => {
    await engine?.close();
    server.close();
});

async function collect(events: AsyncGenerator<ChatEvent>): Promise<string[]> {
    const texts: string[] = [];

    for await (const event of events) {
        if (event.type === "text") {
            texts.push(event.text);
        }
    }

    return texts;
}

test("in Chrome: the page's tokens and cookie, the request from a world of its own with the page's cookie, streamed", real, async () => {
    const profiles = new WebAuthProfiles(() => engine);
    const site = new GeminiSite(() => profiles.workTab("gemini"), Date.now, { origin, cookieDomain: "localhost" });

    assert.deepEqual(await site.check(), { signedIn: true });

    const texts = await collect(site.chat([{ role: "user", content: "hi" }], { tools: [], signal: new AbortController().signal }));

    assert.equal(texts.join(""), ANSWER);
    assert.ok(texts.length >= 2, `streamed in ${texts.length} parts`);
    assert.equal(requests.at(-1)!.at, "AT:9");
    assert.match(requests.at(-1)!.cookie, /__Secure-1PSID=session-of-the-test/, "the page's cookie went with it");
});

test("in Chrome: Stop aborts the request in the tab, and its connection closes at the server", real, async () => {
    mode = "long";

    try {
        const profiles = new WebAuthProfiles(() => engine);
        const site = new GeminiSite(() => profiles.workTab("gemini"), Date.now, { origin, cookieDomain: "localhost" });
        const stop = new AbortController();
        const chat = site.chat([{ role: "user", content: "long" }], { tools: [], signal: stop.signal });
        const first = await chat.next();

        assert.equal(first.done, false);
        stop.abort(new Error("stopped"));
        await assert.rejects(async () => {
            for (;;) {
                if ((await chat.next()).done) {
                    return;
                }
            }
        }, /stopped/);

        const seen = requests.at(-1)!;

        for (let n = 0; n < 50 && !seen.closedEarly; n++) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }

        assert.equal(seen.closedEarly, true, "the server saw the request's connection close before its end");

        // Nothing of it is left in the tab, and the page's world never had it.
        const tab = await profiles.workTab("gemini");

        assert.deepEqual(await tab.evaluate("Object.keys(globalThis).filter((key) => key.startsWith('__piWebAuth'))"), []);

        const main = await engine.connect((await engine.tabs())[0]!);

        try {
            const seenByPage = await main.send<{ result: { value: unknown } }>("Runtime.evaluate", { expression: "Object.keys(window).filter((key) => key.startsWith('__piWebAuth')).length", returnByValue: true });

            assert.equal(seenByPage.result.value, 0);
        } finally {
            main.close();
        }
    } finally {
        mode = "answer";
    }
});

test("in Chrome: a sign-in's browser shows only its own tab; closing it leaves the work tab", real, async () => {
    const profiles = new WebAuthProfiles(() => engine);
    const work = await profiles.workTab("gemini");
    const before = await engine.tabs();
    const view = new SignInEngine(engine, (tab, using) => profiles.signInTab("gemini", tab, using));
    const browser = new PiBrowser({ engine: view, place: "webauth:gemini", where: "Gemini sign-in", session: 3, changed: () => {}, frame: () => {}, log: () => {} });

    await browser.open(3, "http://signin.test/signin");

    const state = browser.state();

    assert.equal(state.place, "webauth:gemini");
    assert.equal(state.tabs.length, 1);
    assert.equal(state.tabs[0]!.title, "Sign in");
    assert.equal((await engine.tabs()).length, before.length + 1);
    // The work tab is still the work tab, not the sign-in's.
    assert.equal(await profiles.workTab("gemini"), work);

    await browser.close();
    assert.deepEqual(await engine.tabs(), before);
});
