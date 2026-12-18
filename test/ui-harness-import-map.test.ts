// The UI tests' page (test/support/browser/page.ts) in a real Chromium: a script that imports one of the app's modules,
// sent while a page has only begun to load, waits for the page's import map (PP-663). Sent before it, as port-028-ui's
// checks after a sign-out were (`location.href = "/"`), the import failed with "Failed to resolve module specifier
// "preact/hooks"", and the app itself then did not start in that page. Here the stylesheet the head waits for is held
// back, as on a busy runner, so the parser stands before the import map while the script comes.
import { type App, cleanUp, cleanUpAll, openApp, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel(), join(root, "ui-harness-import-map-data"));
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "ui-harness-import-map-browser-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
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

test("a script that imports the app's store, sent while the page has only begun, waits for its import map (PP-663)", real, async () => {
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    const role = `return JSON.stringify((await import("/store.js")).store.state.me?.role ?? null)`;

    await until(async () => JSON.parse(await page.evaluate(role)) === "owner", "signed in");
    const before = JSON.parse(await page.evaluate(`return JSON.stringify(performance.timeOrigin)`)) as number;

    // style.css held back: the head's first script, and the import map after it, wait for it.
    let held = 0;

    page.onCdpEvent = (method, params) => {
        if (method === "Fetch.requestPaused") {
            held++;
            setTimeout(() => void page.cdp("Fetch.continueRequest", { requestId: params.requestId }).catch(() => {}), 1500);
        }
    };
    await page.cdp("Fetch.enable", { patterns: [{ urlPattern: "*/style.css*", requestStage: "Request" }] });

    try {
        await page.navigate(`${base}/`, { wait: false });
        // The new page, still parsing (a script with no import is safe there).
        await until(
            async () => {
                const now = JSON.parse(await page.evaluate(`return JSON.stringify({ origin: performance.timeOrigin, loading: document.readyState === "loading", map: document.querySelector("script[type=importmap]") !== null })`)) as {
                    origin: number;
                    loading: boolean;
                    map: boolean;
                };

                return now.origin !== before && now.loading && !now.map;
            },
            "the new page, before its import map",
        );
        assert.equal(JSON.parse(await page.evaluate(role)), "owner", "the store, once the map is in");
        assert.ok(held > 0, "style.css was held back");
        // And the app started in that page.
        await until(async () => JSON.parse(await page.evaluate(`return JSON.stringify(document.querySelector("[data-part=boot]") === null && !document.body.innerText.includes("could not start"))`)) === true, "the app started");
    } finally {
        page.onCdpEvent = undefined;
        await page.cdp("Fetch.disable");
    }
});
