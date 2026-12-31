// A fast session list with hundreds of sessions (PP-491, from pi-pocket 0.28: 28aecb15, d932290f): it draws a screenful
// first and the rest in the next frames; a search key marks matches with the browser's highlight and leaves the rows
// that stay as they were; a session opened and left brings no session list again when it did not change.
import { type App, cleanUp, cleanUpAll, newSession, openApp, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser" : false } as const;
const COUNT = 120;
const ROW = ".home-list .session-row";
const ids: number[] = [];
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const inPage = async <T>(script: string): Promise<T> =>
    JSON.parse(await page.evaluate(script, { timeoutMs: 60_000 })) as T;

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel());

    for (let n = 0; n < COUNT; n++) {
        const id = await newSession(app);

        await say(app, id, n % 2 === 0 ? `fix the build ${n}` : `plan the release ${n}`);
        ids.push(Number(id));
    }

    const handler = createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} });

    server = createServer((request, response) => {
        void handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: join(root, "session-list-fast-ui"), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await until(
        async () => (await inPage<number>(`return JSON.stringify(document.querySelectorAll(${JSON.stringify(ROW)}).length)`)) === COUNT,
        "the whole list",
        30_000,
    );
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

test("back to the list draws a screenful first, then the rest in the next frames", real, async () => {
    await page.evaluate(`
        const { navigate } = await import("/store.js");

        navigate(${ids[0]});
        await new Promise((resolve) => setTimeout(resolve, 1000));
        "0";
    `);
    // Rows in each frame from Back on, until the list is whole.
    const frames = await inPage<number[]>(`
        const counts = [];

        history.back();

        while (counts.length < 300 && counts.at(-1) !== ${COUNT}) {
            await new Promise((resolve) => requestAnimationFrame(resolve));
            counts.push(document.querySelectorAll(${JSON.stringify(ROW)}).length);
        }

        return JSON.stringify(counts.filter((count) => count > 0));
    `);
    const screenful = Math.ceil(VIEWPORTS.mobile.height / 28);

    assert.ok(frames.length > 1, `the list came in ${frames.length} frame: ${frames.join(", ")}`);
    assert.ok(frames[0]! <= screenful, `its first frame drew ${frames[0]} rows`);
    assert.equal(frames.at(-1), COUNT);
});

test("a search key marks matches with the browser's highlight, and leaves the rows that stay as they were", real, async () => {
    const field = `document.querySelector('[data-part="session-search"] input')`;
    const type = (text: string) =>
        page.evaluate(`
            const field = ${field};

            field.value = ${JSON.stringify(text)};
            field.dispatchEvent(new Event("input", { bubbles: true }));
            await new Promise((resolve) => setTimeout(resolve, 600));
            "0";
        `);

    await type("fix");
    await until(
        async () =>
            await inPage<boolean>(
                `return JSON.stringify([...document.querySelectorAll(${JSON.stringify(ROW)})].length === ${COUNT / 2})`,
            ),
        "the matches",
    );
    assert.ok(await inPage<number>(`return JSON.stringify(CSS.highlights.get("session-search")?.size ?? 0)`) > 0);
    assert.equal(await inPage<number>(`return JSON.stringify(document.querySelectorAll(".session-row mark").length)`), 0);
    // The next key keeps the row of a session that still matches as it was: nothing in it changes.
    await page.evaluate(`
        window.changes = 0;
        window.kept = document.querySelector('${ROW}[data-id="${ids[0]}"]');
        new MutationObserver((records) => (window.changes += records.length)).observe(window.kept, {
            subtree: true,
            childList: true,
            characterData: true,
            attributes: true,
        });
        "0";
    `);
    await type("fix ");
    await until(
        async () => await inPage<boolean>(`return JSON.stringify(window.kept.isConnected)`),
        "the row kept",
    );
    assert.equal(await inPage<number>(`return JSON.stringify(window.changes)`), 0);
    await type("");
});

test("a session opened and left brings no session list again when it did not change", real, async () => {
    const lists = await inPage<(number | string)[]>(`
        const sizes = [];
        const add = EventSource.prototype.addEventListener;

        EventSource.prototype.addEventListener = function (name, listener, options) {
            return add.call(
                this,
                name,
                name === "sessions" ? (event) => (sizes.push(JSON.parse(event.data).held === true ? "held" : event.data.length), listener(event)) : listener,
                options,
            );
        };

        const { navigate, store } = await import("/store.js");
        const shown = store.state.sessions;

        navigate(${ids[1]});
        await new Promise((resolve) => setTimeout(resolve, 1500));
        history.back();
        await new Promise((resolve) => setTimeout(resolve, 1500));
        EventSource.prototype.addEventListener = add;

        return JSON.stringify(store.state.sessions === shown ? sizes : [-1]);
    `);

    // Each new connection names the snapshot it holds (`sl`, PP-728): it gets only the number, not the list.
    assert.deepEqual(lists, ["held", "held"], `the session list events: ${lists.join(", ")}`);
});
