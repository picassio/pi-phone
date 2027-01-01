// The UI tests' page (test/support/browser/page.ts) in a real Chromium: an address asked for loads only once the app on
// the page owes history nothing (`window.piBackQuiet`, web/back.js), PP-751. A sheet closed a moment before takes its
// entry back off with `history.go(-1)`; on CI's slower runners that step reached Chromium while the grid tests' next
// load waited for the busy page to take it, so Chromium took the step after that load, from the new page's entry, back
// to the app's list ("Timed out waiting for the grid with its cards", the page at `/` 100 to 140 ms after the grid's
// load: `test/grid-ui.test.ts`, `grid-act-ui`, `grid-sectors-ui` at CPU 4 on 2de0b62b). Here a page plays the app's
// part: it owes a step for 500 ms.
import { cleanUp, cleanUpAll, root } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;

/** How long the page owes its step: what the next load must wait for. */
const OWED_MS = 500;
const QUIET = {
    /** As back.js's, once its step is taken: it says when, where the next page of this tab reads it. */
    owed: `() => new Promise((done) => setTimeout(() => { sessionStorage.setItem("quietAt", String(Date.now())); done(); }, ${OWED_MS}))`,
    /** A back stack that never comes to rest. */
    never: "() => new Promise(() => {})",
};
const page = (quiet: string) => `<!doctype html><title>app</title><script>globalThis.piBackQuiet = ${quiet};</script>`;

let server: Server;
let browsers: Browsers;
let tab: BrowserPage;
let base = "";

before(async () => {
    if (real.skip) {
        return;
    }

    server = createServer((request, response) => {
        const path = request.url ?? "";

        response.writeHead(200, { "content-type": "text/html" });
        response.end(path.startsWith("/owed") ? page(QUIET.owed) : path.startsWith("/never") ? page(QUIET.never) : "<!doctype html><title>next</title>");
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "ui-harness-back-quiet-")), load: async () => undefined, save: () => {} });
    tab = await browsers.open(1);
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => cleanUp(),
    ),
);

const read = async <T>(script: string): Promise<T> => JSON.parse(await tab.evaluate(script)) as T;

test("an address asked for while the app owes history a step loads once the step is taken (PP-751)", real, async () => {
    await tab.navigate(`${base}/owed`);
    const asked = Date.now();

    await tab.navigate(`${base}/next`);

    const next = await read<{ path: string; quietAt: number; startedAt: number }>(
        `return JSON.stringify({ path: location.pathname, quietAt: Number(sessionStorage.getItem("quietAt")), startedAt: performance.timeOrigin })`,
    );

    assert.equal(next.path, "/next");
    assert.ok(next.quietAt >= asked + OWED_MS - 50, `the step was taken ${next.quietAt - asked} ms after the load was asked for`);
    assert.ok(next.startedAt >= next.quietAt - 5, `the next page began ${next.startedAt - next.quietAt} ms after the step`);
});

test("a page whose back stack never comes to rest fails the load, saying so; one without the app loads at once", real, async () => {
    await tab.navigate(`${base}/never`);
    await assert.rejects(tab.navigate(`${base}/next`), /back stack still owed history a step 5000 ms after/);
    assert.equal(await read<string>(`return JSON.stringify(location.pathname)`), "/never");

    // Gone to rest after all: the page can be left.
    await tab.evaluate(`globalThis.piBackQuiet = undefined; return "true";`);
    await tab.navigate("about:blank");
    const started = Date.now();

    await tab.navigate(`${base}/next`);
    assert.equal(await read<string>(`return JSON.stringify(location.pathname)`), "/next");
    assert.ok(Date.now() - started < 3000, "no wait for a page without the app");
});
