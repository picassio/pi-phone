// Extensions' buttons on session rows and opening a session to dictate, in a real browser (PP-579, from pi-pocket 0.32's
// 4548d73c): `pocket.sessionMenu({ row: true })` is also a button on each row, after the app's own, shown on hover or
// keyboard focus, the first 2 only, none on a touch screen; `pocket.openConversation(id, { dictate: true })` opens the
// session and starts dictation in its box; `pocket.formatAgo` and `formatDuration` say times as the app does. With
// PHONE_SHOTS set to a folder, screenshots at 390 and 1280 px go there (session-row-actions-*.jpg).
import { type App, cleanUp, cleanUpAll, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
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
let first: ConversationId;
let second: ConversationId;

const ROWS_JS = `export const pocketApi = 2;

export default (pocket) => {
    pocket.sessionMenu({ id: "dictate", label: "Open and dictate", icon: "mic", row: true, run: (id) => pocket.openConversation(id, { dictate: true }) });
    pocket.sessionMenu({ id: "second", label: "Second", row: true, run: (id) => (globalThis.secondRan = id) });
    pocket.sessionMenu({ id: "third", label: "Third", row: true, run: () => {} });
    pocket.sessionMenu({ id: "menu-only", label: "Menu only", run: () => {} });
    globalThis.rowsPocket = pocket;
};
`;

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
/** The sidebar's list on a desktop, the home screen's on a phone. */
let list = ".sidebar";
const row = (id: ConversationId) => `${list} .session-row[data-id="${String(id)}"]`;
const rowButtons = (id: ConversationId) =>
    inPage<string[]>(`return JSON.stringify([...document.querySelectorAll('${row(id)} [data-part="session-ext-action"]')].map((each) => each.getAttribute("aria-label")))`);
const shows = (id: ConversationId) =>
    inPage<number>(`const button = document.querySelector('${row(id)} [data-part="session-ext-action"]'); return JSON.stringify(button === null ? -1 : Number(getComputedStyle(button).opacity))`);

before(async () => {
    if (real.skip) {
        return;
    }

    const dropIns = join(root, "data", "extensions");

    mkdirSync(dropIns, { recursive: true });
    writeFileSync(join(dropIns, "rows.ts"), `/** Rows: buttons on session rows, for tests. */\nexport const pocketApi = 2;\nexport default (_host, web) => { web.client("rows.js"); };\n`);
    writeFileSync(join(dropIns, "rows.js"), ROWS_JS);
    app = await openApp(scriptedModel());
    await app.setExtensionEnabled(owner(app), "rows.ts", true);
    first = await newSession(app);
    second = await newSession(app);
    await app.commands.updateSession(second, owner(app), { title: "A session with a long title that would run under the buttons" });
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "row-actions-ui-")),
        load: async () => undefined,
        save: () => {},
        // A mouse, as test/session-row-ui.test.ts has it: headless Chromium without one says (hover: none). The phone
        // size's touch emulation still makes it (hover: none).
        args: ["--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4"],
    });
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

test("at 1280 px, a row has the first 2 row buttons after the app's own, shown on hover and keyboard focus", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/`);
    await until(async () => (await rowButtons(second)).length === 2, "the row's buttons", 20_000);
    assert.deepEqual(await rowButtons(second), ["Open and dictate", "Second"]);
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('${row(second)} .session-actions').lastElementChild.getAttribute("aria-label"))`), "Second");
    // The row's room for its buttons counts them all: the app's and the extensions'.
    const counted = await inPage<{ buttons: number; className: string }>(`const row = document.querySelector('${row(second)}'); return JSON.stringify({ buttons: row.querySelectorAll(".session-act").length, className: row.className })`);
    const words = ["no-acts", "one-act", "", "three-acts", "four-acts", "five-acts", "six-acts", "seven-acts"];

    assert.ok(counted.buttons > 2 && counted.className.includes(words[counted.buttons]!), JSON.stringify(counted));

    await page.hover({ selector: `${row(first)} > .session` });
    await until(async () => (await shows(second)) === 0, "hidden on another row's hover");
    await page.hover({ selector: `${row(second)} > .session` });
    await until(async () => (await shows(second)) === 1, "shown on hover");

    if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });
        writeFileSync(join(SHOTS, "session-row-actions-1280.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    // The buttons sit on the row's first line, in its right side's room: its folder ends before them.
    const room = await inPage<{ where: number; buttons: number; actions: number; side: number }>(`const row = document.querySelector('${row(second)}');
const box = (selector) => row.querySelector(selector).getBoundingClientRect();
return JSON.stringify({ where: box(".session-where").right, buttons: box(".session-actions").left, actions: box(".session-actions").right, side: row.getBoundingClientRect().right })`);

    assert.ok(room.where <= room.buttons + 2, `the folder ends before the buttons: ${JSON.stringify(room)}`);
    assert.ok(room.actions <= room.side, `the buttons stay in the row: ${JSON.stringify(room)}`);

    // A wide screen: the same row, its buttons shown on hover.
    if (SHOTS !== undefined) {
        await page.setViewport({ width: 1920, height: 1080, scale: 1, mobile: false });
        await page.navigate(`${base}/`);
        await until(async () => (await rowButtons(second)).length === 2, "the row's buttons at 1920 px", 20_000);
        await page.hover({ selector: `${row(second)} > .session` });
        await until(async () => (await shows(second)) === 1, "shown on hover at 1920 px");
        writeFileSync(join(SHOTS, "session-row-actions-1920.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
        await page.setViewport(VIEWPORTS.desktop);
        await page.navigate(`${base}/`);
        await until(async () => (await rowButtons(second)).length === 2, "the row's buttons again", 20_000);
        await page.hover({ selector: `${row(second)} > .session` });
    }

    // A button's run gets that row's session.
    await inPage(`document.querySelectorAll('${row(second)} [data-part="session-ext-action"]')[1].click(); return "1"`);
    await until(async () => (await inPage<number | null>(`return JSON.stringify(globalThis.secondRan ?? null)`)) === Number(second), "the run");

    // Keyboard focus on a button shows it, with no hover.
    await page.hover({ selector: `${row(first)} > .session` });
    await inPage(`document.querySelector('${row(second)} [data-part="session-ext-action"]').focus({ focusVisible: true }); return "1"`);
    await until(async () => (await shows(second)) === 1, "shown on focus");
});

test("at 1280 px, the row button that opens with dictate starts dictation in that session's box", real, async () => {
    await inPage(`window.heard = [];
globalThis.SpeechRecognition = class {
    constructor() { window.heard.push(this); }
    start() { this.started = true; }
    stop() { this.started = false; this.onend?.(); }
    abort() { this.started = false; this.onend?.(); }
};
return "1"`);
    await page.hover({ selector: `${row(first)} > .session` });
    await inPage(`document.querySelector('${row(first)} [data-part="session-ext-action"]').click(); return "1"`);
    await until(async () => (await inPage<string>(`return JSON.stringify(location.pathname)`)) === `/s/${String(first)}`, "the session open");
    await until(() => inPage<boolean>(`return JSON.stringify(window.heard.length === 1 && window.heard[0].started === true)`), "dictation started");
    await inPage(`window.heard[0].onresult({ results: [{ 0: { transcript: "hello there" }, isFinal: true, length: 1 }] }); return "1"`);
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="composer"] textarea').value)`), "Hello there");
    await inPage(`window.heard[0].stop(); return "1"`);

    // With the session open already, it starts at once, and once.
    await inPage(`globalThis.rowsPocket.openConversation(${String(first)}, { dictate: true }); return "1"`);
    await until(() => inPage<boolean>(`return JSON.stringify(window.heard.length === 2 && window.heard[1].started === true)`), "dictation started again");
    await inPage(`window.heard[1].stop(); return "1"`);

    // A browser that cannot dictate says so.
    await inPage(`delete globalThis.SpeechRecognition; delete globalThis.webkitSpeechRecognition; globalThis.rowsPocket.openConversation("${String(second)}", { dictate: true }); return "1"`);
    await until(async () => (await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="notice"]')?.textContent ?? "")`)).includes("Dictation is not available"), "the notice");
    await until(async () => (await inPage<string>(`return JSON.stringify(location.pathname)`)) === `/s/${String(second)}`, "the other session open");
    assert.match(await inPage<string>(`try { globalThis.rowsPocket.openConversation("x1"); return JSON.stringify("no"); } catch (error) { return JSON.stringify(error.message); }`), /a whole number above 0/);

    // An artifact of a session opens in the viewer as the session opens; a bad version is left out.
    const sheet = () => inPage<unknown>(`return JSON.stringify((await import("/store.js")).store.state.sheet)`);

    await inPage(`globalThis.rowsPocket.openConversation(${String(first)}, { artifact: "plan", version: 2 }); return "1"`);
    await until(async () => JSON.stringify(await sheet()) === JSON.stringify({ type: "viewer", id: "plan", version: 2 }), "the viewer");
    await inPage(`(await import("/store.js")).closeSheet(); globalThis.rowsPocket.openConversation(${String(second)}, { artifact: "plan", version: -1 }); return "1"`);
    await until(async () => JSON.stringify(await sheet()) === JSON.stringify({ type: "viewer", id: "plan" }), "the viewer at its latest");
});

test("pocket.formatAgo and formatDuration say times as the app does", real, async () => {
    assert.deepEqual(
        await inPage<string[]>(`const p = globalThis.rowsPocket; return JSON.stringify([p.formatAgo(Date.now()), p.formatAgo(Date.now() - 5 * 60_000), p.formatAgo(Date.now() - 3 * 3_600_000), p.formatDuration(18_000), p.formatDuration(124_000), p.formatDuration(3_720_000), p.formatDuration(-5)])`),
        ["just now", "5m ago", "3h ago", "18s", "2m 04s", "1h 02m", "0s"],
    );
});

test("at 390 px, a touch screen draws no row buttons: the session's menu has the rows", real, async () => {
    list = ".home-list";
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/`);
    await until(async () => (await inPage<number>(`return JSON.stringify(document.querySelectorAll('${list} .session-row').length)`)) >= 2, "the list", 20_000);
    assert.equal(await inPage<boolean>(`return JSON.stringify(matchMedia("(hover: none)").matches)`), true);
    assert.deepEqual(await rowButtons(second), []);

    if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });
        writeFileSync(join(SHOTS, "session-row-actions-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    await page.navigate(`${base}/s/${String(second)}`);
    await page.evaluate(`(await import("/store.js")).openSheet({ type: "menu" }); return "1"`);
    await until(
        async () => (await inPage<string[]>(`return JSON.stringify([...document.querySelectorAll('[data-part="extension-session-item"]')].map((each) => each.textContent.trim()))`)).join() === "Open and dictate,Second,Third,Menu only",
        "the session menu's rows",
    );
});

test("at 1280 px, a drop-in switched off takes its row buttons away, and switched on brings them back, with no reload", real, async () => {
    list = ".sidebar";
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/`);
    await until(async () => (await rowButtons(second)).length === 2, "the row's buttons", 20_000);
    // The same page throughout: a reload would draw the list afresh and hide a list that is not drawn again.
    await inPage(`window.samePage = true; return "1"`);

    await app.setExtensionEnabled(owner(app), "rows.ts", false);
    await until(async () => (await rowButtons(second)).length === 0 && (await rowButtons(first)).length === 0, "no row buttons once off", 20_000);
    await app.setExtensionEnabled(owner(app), "rows.ts", true);
    await until(async () => (await rowButtons(second)).join() === "Open and dictate,Second", "the row buttons back once on", 20_000);
    assert.equal(await inPage<boolean>(`return JSON.stringify(window.samePage === true)`), true, "no reload");
});
