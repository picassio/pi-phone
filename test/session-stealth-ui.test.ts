// The session menu's "Pi's browser stealth" row in a real browser (PP-665): it says what the session gets (the setting
// for all, or its own); a tap turns it the other way, kept as the session's own (browser.sessionStealth), and a tap back
// to the setting for all's value lets it follow that again; only the owner sees it. The layout check the screenshot tool
// runs, at 390, 1280 and 1920 px, finds nothing on the row. With MENU_SHOTS, screenshots go there.
import { type App, cleanUp, cleanUpAll, newSession, openApp, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { layoutCheck, parseLayout } from "../src/server/layout-check.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.MENU_SHOTS;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);

before(async () => {
    if (real.skip !== false) {
        return;
    }

    app = await openApp(scriptedModel(() => fauxAssistantMessage([fauxText("ok")])));
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "session-stealth-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, "signed in");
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

/** The row's two lines, or null. */
const row = () =>
    inPage<{ title: string; detail: string } | null>(`
        const row = document.querySelector('[data-part="session-stealth"]');
        return JSON.stringify(row ? { title: row.children[0].innerText, detail: row.children[1].innerText } : null);`);

for (const [width, viewport] of [
    [390, VIEWPORTS.mobile],
    [1280, VIEWPORTS.desktop],
    [1920, { ...VIEWPORTS.desktop, width: 1920, height: 1080 }],
] as const) {
    test(`Menu › Pi's browser stealth at ${width} px: the setting for all, then off in this session and back; the layout check finds nothing on the row (PP-665)`, real, async () => {
        app.config.browserStealth = true;

        const id = await newSession(app);

        await page.setViewport(viewport);
        await page.navigate(`${base}/s/${id}`);
        await see(`return JSON.stringify(document.querySelector(".composer textarea") !== null)`, "the session");
        await page.evaluate(`(await import("/store.js")).openSheet({ type: "menu" }); return "true";`);
        await until(async () => (await row()) !== null, "the row", 20_000);
        assert.deepEqual(await row(), { title: "Pi's browser stealth", detail: "on, as in Settings › Pi's browser" });

        // The layout check the screenshot tool runs: nothing of it on the row.
        await page.evaluate(`document.querySelector('[data-part="session-stealth"]').scrollIntoView({ block: "center" }); return "true";`);
        await new Promise((resolve) => setTimeout(resolve, 300));
        // Measured at rest (PP-682): 300 ms in, the menu still rises (sheet-up, 410 ms), and its fractional translate
        // made the 44 px row measure 43.99997 or 44.00003 (30 of 105 frames), CI's build #633.
        await page.still('[data-part="session-stealth"]');

        const report = parseLayout(await page.evaluate(`return ${layoutCheck(width)}`), width);
        const box = await inPage<{ x: number; y: number; w: number; h: number }>(
            `const r = document.querySelector('[data-part="session-stealth"]').getBoundingClientRect(); return JSON.stringify({ x: r.x, y: r.y, w: r.width, h: r.height });`,
        );

        assert.ok(report !== undefined, "the layout check answered");
        console.log(`layout ${width}: issues ${report.issues.length}, ${JSON.stringify(report.totals)}; the row ${JSON.stringify(box)}`);
        console.log(JSON.stringify(report.found.map((each) => [each.kind, each.what, each.count])));

        // The row is the menu's other rows' size (a finger's 44 px on a phone).
        const rows = await inPage<number[]>(
            `return JSON.stringify([...document.querySelectorAll('.menu-session > .list-item')].map((each) => Math.round(each.getBoundingClientRect().height)));`,
        );

        assert.equal(report.issues.length, 0);
        assert.ok(rows.every((each) => Math.abs(each - box.h) <= 1), `the rows: ${rows.join(", ")}`);
        assert.ok(width > 400 || box.h >= 44, `the row is ${box.h} px tall: a finger's target`);

        if (SHOTS !== undefined) {
            mkdirSync(SHOTS, { recursive: true });
            writeFileSync(join(SHOTS, `session-stealth-${width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }

        // A tap: off in this session, kept as its own.
        await page.evaluate(`document.querySelector('[data-part="session-stealth"]').click(); return "true";`);
        await until(() => app.sessionMeta(id)?.browserStealth === false, "kept as the session's own, off");
        await until(async () => (await row())?.detail === "off in this session", "said off in this session");
        assert.equal(app.browserStealthOf(id), false);
        assert.equal(app.config.browserStealth, true, "the setting for all is not touched");

        // Back: the same as the setting for all, so it follows that again.
        await page.evaluate(`document.querySelector('[data-part="session-stealth"]').click(); return "true";`);
        await until(() => app.sessionMeta(id)?.browserStealth === undefined, "inherit again");
        await until(async () => (await row())?.detail === "on, as in Settings › Pi's browser", "said as the setting");
        assert.equal(app.config.browserStealth, true);
    });
}
