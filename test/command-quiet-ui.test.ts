// Menu › Machines in a real browser (PP-569): the owner's quiet limit of commands under the machines, 15 min by default;
// a tap on another time sets it. With PHONE_SHOTS set to a folder, screenshots at 390 and 1280 px go there
// (command-quiet-*.jpg).
import { type App, cleanUp, cleanUpAll, openApp, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { createHandler } from "../src/server/http.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const picked = () => inPage<string | null>(`return JSON.stringify(document.querySelector('[data-part="command-quiet"] .segmented .on')?.textContent.trim() ?? null)`);

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel());
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "command-quiet-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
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

for (const [size, viewport] of [["390", VIEWPORTS.mobile], ["1280", VIEWPORTS.desktop]] as const) {
    test(`at ${size} px, Menu › Machines sets how long a command may print nothing`, real, async () => {
        app.config.commandQuietMinutes = 15;
        await page.setViewport(viewport);
        await page.navigate(`${base}/`);
        await page.evaluate(`(await import("/store.js")).openSheet({ type: "machines" }); return "1"`);
        await until(async () => (await picked()) !== null, "the quiet limit in the sheet", 20_000);
        assert.equal(await picked(), "15 min");

        await page.evaluate(`[...document.querySelectorAll('[data-part="command-quiet"] .segmented button')].find((each) => each.textContent.trim() === "30 min").click(); return "1"`);
        await until(() => app.config.commandQuietMinutes === 30, "the limit to change");
        await until(async () => (await picked()) === "30 min", "the sheet to show it");

        if (SHOTS !== undefined) {
            mkdirSync(SHOTS, { recursive: true });
            await page.evaluate(`document.querySelector('[data-part="command-quiet"]').scrollIntoView({ block: "center" }); return "1"`);
            await new Promise((resolve) => setTimeout(resolve, 500));
            writeFileSync(join(SHOTS, `command-quiet-${size}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }
    });
}
