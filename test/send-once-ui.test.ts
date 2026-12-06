// A message goes once (PP-484, from pi-pocket 0.28: f5d693ee, 6043bfd0, de882e72, f1782983, a6053e8c): sent again after
// a lost answer, also after a reload, it keeps its request id, so the server gives back the first; a box shown again
// while it goes holds it, read only; changed words are a new message; a queued message taken back during a send waits.
import {
    type App,
    cleanUp,
    cleanUpAll,
    context,
    lastText,
    newSession,
    openApp,
    owner,
    root,
    scriptedModel,
    until,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser" : false } as const;
const BOX = ".composer textarea";
const SEND = ".composer .send-button";
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let one: ConversationId;
let two: ConversationId;

/** "stream a long answer" streams for about 20 s at the scripted model's 2000 tokens a second; the rest echo. */
const route: FauxResponseStep = (request) => {
    const { text } = lastText(request as never);

    return fauxAssistantMessage([
        fauxText(text.includes("stream a long answer") ? "word ".repeat(40_000) : `echo: ${text}`),
    ]);
};

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;

/** The person's messages in session `id` that say `words`, as the model gets them. */
async function messages(id: ConversationId, words: string): Promise<number> {
    const view = await (await app.harness.conversation(id, context))!.context(context);

    return view.messages.filter(
        (message) => message.role === "user" && JSON.stringify(message.content).includes(words),
    ).length;
}

/**
 * The page's sends to `/submit` (and `/shell`) go through this: `window.lose` lets the next one reach the server and
 * loses its answer, as a dropped phone network does; `window.hold` (a promise) keeps it on its way until resolved.
 */
const WATCH_SENDS = `
    window.sends = 0;
    window.requestIds = [];
    const real = window.fetch;

    window.fetch = async (url, init) => {
        if (!/\\/(submit|shell)$/.test(String(url))) {
            return real(url, init);
        }

        window.sends++;
        window.requestIds.push(JSON.parse(init.body).requestId);

        if (window.hold) {
            await window.hold;
        }

        const response = await real(url, init);

        if (window.lose) {
            window.lose = false;
            await response.text();
            throw new TypeError("Failed to fetch");
        }

        return response;
    };
    "0";
`;

/** Session `id` open, its box ready. */
async function open(id: ConversationId): Promise<void> {
    await page.navigate(`${base}/s/${Number(id)}`);
    await until(
        async () =>
            await inPage<boolean>(`
                const { store } = await import("/store.js");

                return JSON.stringify(
                    store.state.view.conversation?.id === ${Number(id)} &&
                        store.state.connection === "open" &&
                        document.querySelector(${JSON.stringify(BOX)}) !== null,
                );
            `),
        `session ${id} open`,
        20_000,
    );
    await page.evaluate(WATCH_SENDS);
}

const box = () =>
    inPage<{ value: string; readOnly: boolean; send: boolean }>(`
        const box = document.querySelector(${JSON.stringify(BOX)});

        return JSON.stringify({
            value: box?.value ?? null,
            readOnly: box?.readOnly ?? null,
            send: !(document.querySelector(${JSON.stringify(SEND)})?.disabled ?? true),
        });
    `);

const boxSays = (value: string, what: string) =>
    until(async () => (await box()).value === value, `${what}: the box says ${JSON.stringify(value)}`, 20_000);

/** Type `words` into an empty box, and send them with their answer lost: they stay, ready to send again. */
async function sendLost(words: string): Promise<void> {
    await page.type({ selector: BOX }, words);
    await page.evaluate(`window.lose = true; "0";`);
    await page.click({ selector: SEND });
    await until(
        async () => (await inPage<number>(`return JSON.stringify(window.sends)`)) === 1,
        "the send",
    );
    await until(async () => (await box()).send, "the send ended, Send on again");
    assert.equal((await box()).value, words, "the words stay after a lost answer");
}

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel(route));
    one = await newSession(app);
    two = await newSession(app);
    const handler = createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} });

    server = createServer((request, response) => {
        void handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: join(root, "send-once-ui"), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

test("a message sent again after a lost answer goes once", real, async () => {
    await open(one);
    await sendLost("only once");
    await page.click({ selector: SEND });
    await boxSays("", "sent");

    const ids = await inPage<string[]>(`return JSON.stringify(window.requestIds)`);

    assert.equal(ids.length, 2);
    assert.equal(ids[0], ids[1], "the same request id");
    await until(async () => (await messages(one, "only once")) > 0, "the message on the server");
    assert.equal(await messages(one, "only once"), 1);
});

test("a message sent again after a lost answer and a reload goes once", real, async () => {
    await open(one);
    await sendLost("through a reload");
    await open(one);
    await boxSays("through a reload", "after the reload");
    await page.click({ selector: SEND });
    await boxSays("", "sent");
    await until(async () => (await messages(one, "through a reload")) > 0, "the message on the server");
    assert.equal(await messages(one, "through a reload"), 1);
});

test("a ! command sent again after a lost answer and a reload runs once", real, async () => {
    await open(one);
    await sendLost("!echo run-once-marker");
    const [first] = await inPage<string[]>(`return JSON.stringify(window.requestIds)`);

    await open(one);
    await page.click({ selector: SEND });
    await boxSays("", "run");

    // The server's shell finds its first run by that id (`ShellRequestsDoc`).
    assert.deepEqual(await inPage<string[]>(`return JSON.stringify(window.requestIds)`), [first]);
});

test("changed words are a new message, also when typed again the same", real, async () => {
    await open(one);
    await sendLost("typed twice");
    await page.type({ selector: BOX }, "");
    await boxSays("", "cleared");
    await page.type({ selector: BOX }, "typed twice");
    await page.click({ selector: SEND });
    await boxSays("", "sent");
    await until(async () => (await messages(one, "typed twice")) === 2, "both messages on the server");
});

test("a box shown again while its message goes holds it, read only, and sends it once", real, async () => {
    await open(one);
    await page.type({ selector: BOX }, "while away");
    await page.evaluate(`window.hold = new Promise((resolve) => (window.release = resolve)); "0";`);
    await page.click({ selector: SEND });
    await until(async () => (await inPage<number>(`return JSON.stringify(window.sends)`)) === 1, "on its way");
    // Another session and back: the box is made again.
    await page.evaluate(`
        const { navigate } = await import("/store.js");

        navigate(${Number(two)});
        await new Promise((resolve) => setTimeout(resolve, 300));
        navigate(${Number(one)});
        await new Promise((resolve) => setTimeout(resolve, 300));
        "0";
    `);
    await until(async () => (await box()).value !== null, "the box again");
    assert.deepEqual(await box(), { value: "while away", readOnly: true, send: false }, "held while it goes");
    await page.press("Enter");
    await page.evaluate(`window.hold = null; window.release(); "0";`);
    await boxSays("", "sent");
    assert.equal(await inPage<number>(`return JSON.stringify(window.sends)`), 1, "one send");
    await until(async () => (await messages(one, "while away")) > 0, "the message on the server");
    assert.equal(await messages(one, "while away"), 1);
});

test("a queued message taken back during a send waits for it, and comes back after it", real, async () => {
    const busy = await newSession(app);

    try {
        await app.commands.submit(busy, owner(app), { text: "stream a long answer", requestId: "busy-1" });
        await until(() => app.isBusy(busy), "the run to start");
        await app.commands.submit(busy, owner(app), { text: "queued words", mode: "followUp", requestId: "busy-2" });
        await open(busy);
        await until(
            async () => await inPage<boolean>(`return JSON.stringify(document.querySelector(".queued-edit") !== null)`),
            "the queued message's Edit",
        );
        await page.type({ selector: BOX }, "going now");
        await page.evaluate(`window.hold = new Promise((resolve) => (window.release = resolve)); "0";`);
        await page.click({ selector: SEND });
        await until(async () => (await inPage<number>(`return JSON.stringify(window.sends)`)) === 1, "on its way");
        await page.click({ selector: ".queued-edit" });
        await new Promise((resolve) => setTimeout(resolve, 500));
        // It waits in the queue while the send goes: the box holds only what goes.
        assert.equal((await box()).value, "going now");
        await page.evaluate(`window.hold = null; window.release(); "0";`);
        await boxSays("queued words", "taken back after the send");
        assert.equal(await inPage<number>(`return JSON.stringify(window.sends)`), 1, "one send");
    } finally {
        await app.commands.abort(busy, owner(app));
    }
});
