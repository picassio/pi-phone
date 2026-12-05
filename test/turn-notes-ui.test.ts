// A turn note in a real browser (PP-579): the transcript shows an extension's note for Pi after the person's message,
// with its source, its first 3 lines, and all of it on a tap. With PHONE_SHOTS set to a folder, screenshots at 390 and
// 1280 and 1920 px go there (turn-note-*.jpg).
import { type App, cleanUp, cleanUpAll, newSession, openApp, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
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
let id: ConversationId;

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const note = () =>
    inPage<{ label: string; lines: number; open: boolean } | null>(`const row = document.querySelector(".turn-note");
return JSON.stringify(row === null ? null : {
    label: row.firstElementChild.textContent.trim(),
    lines: Math.round(row.querySelector(".turn-note-text").getBoundingClientRect().height / parseFloat(getComputedStyle(row.querySelector(".turn-note-text")).lineHeight)),
    open: row.querySelector(".turn-note-text").getAttribute("aria-expanded") === "true",
})`);

before(async () => {
    if (real.skip) {
        return;
    }

    app = await openApp(scriptedModel());
    app.turnNotes.add("time-gap", () => "<system-reminder>\nAbout 2 days have passed since the previous message.\nThe person may not remember\nwhere the work stopped.\nSay it first.\n</system-reminder>");
    id = await newSession(app);
    await say(app, id, "Where were we?");
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "turn-notes-ui-")), load: async () => undefined, save: () => {} });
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

for (const [size, viewport] of [["390", VIEWPORTS.mobile], ["1280", VIEWPORTS.desktop], ["1920", { width: 1920, height: 1080, scale: 1, mobile: false }]] as const) {
    test(`at ${size} px, a turn note shows its source and 3 lines, and all of it on a tap`, real, async () => {
        await page.setViewport(viewport);
        await page.navigate(`${base}/s/${String(id)}`);
        await until(async () => (await note()) !== null, "the turn note", 20_000);

        const shut = (await note())!;

        assert.equal(shut.label, "Note for Pi from time-gap");
        assert.equal(shut.lines, 3);
        assert.equal(shut.open, false);

        if (SHOTS !== undefined) {
            mkdirSync(SHOTS, { recursive: true });
            await page.evaluate(`document.querySelector(".turn-note").scrollIntoView({ block: "center" }); return "1"`);
            await new Promise((resolve) => setTimeout(resolve, 400));
            writeFileSync(join(SHOTS, `turn-note-${size}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }

        await page.evaluate(`document.querySelector(".turn-note-text").click(); return "1"`);
        await until(async () => (await note())?.open === true, "the note to open");
        assert.ok((await note())!.lines > 3);

        if (SHOTS !== undefined) {
            await new Promise((resolve) => setTimeout(resolve, 300));
            writeFileSync(join(SHOTS, `turn-note-${size}-open.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }
    });
}
