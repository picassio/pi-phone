// What goes into the prompt, in a real browser (PP-276): Menu › Compact context shows this session's choices and every
// session's, and a change reaches the session; a message the wiki's pages came with shows only the person's words, and
// its menu has the pages, folded until asked for (the owner's option C). Nothing runs past a phone's screen.
import { type App, cleanUp, cleanUpAll, context, home, owner, pastWelcome, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const { PocketApp } = await import("../src/server/app.ts");

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.CONTEXT_SHOTS;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

const see = (script: string, what: string) => until(async () => (await inPage<boolean>(script)) === true, what);

async function open(id: number, size: keyof typeof VIEWPORTS): Promise<void> {
    await page.setViewport(VIEWPORTS[size]);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, "signed in");
    await page.evaluate(`(await import("/store.js")).navigate(${id}); return "true";`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.view.agent?.cwd !== undefined)`, "the session");
}

async function shot(name: string): Promise<void> {
    if (SHOTS !== undefined) {
        const { mkdirSync, writeFileSync } = await import("node:fs");

        mkdirSync(SHOTS, { recursive: true });
        await new Promise((resolve) => setTimeout(resolve, 400));
        writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
    }
}

/** What runs past the screen's right edge, or makes the page scroll sideways. */
const outside = () =>
    inPage<string[]>(`
        const out = [...document.querySelectorAll(".sheet *, .user-msg *, .attachments *, .choice-menu *")].filter((each) => {
            const box = each.getBoundingClientRect();

            return box.width > 0 && box.right > innerWidth + 0.5;
        }).map((each) => each.className || each.tagName);

        return JSON.stringify(document.documentElement.scrollWidth > innerWidth + 1 ? [...out, "page scrolls sideways"] : out);
    `);

/**
 * Animations running on the dropdown of the row `row` or around it, as the dropdown's `moving` sees them (web/ui.js),
 * read after the page's next frame: the scroll events of a scroll before it have been sent by then.
 */
const running = (row: string) =>
    inPage<number>(`
        await new Promise((done) => requestAnimationFrame(() => done()));
        let count = 0;

        for (let at = document.querySelector('[data-part="${row}"] .choice'); at; at = at.parentElement) {
            count += at.getAnimations().filter((each) => each.playState === "running").length;
        }

        return JSON.stringify(count);
    `);

/**
 * Open the dropdown of the row `row`, as a person taps it once it is in view, and wait for its `options` options.
 * Scrolled first, and still: a scroll closes an open menu, and a menu opened on a moving button follows it. A click in
 * the same script as `scrollIntoView` came before the scroll's event, which the page sends at its next frame: on a
 * starved CPU after the menu had opened, and it closed at once (PP-668, "Timed out waiting for on and only": menu open
 * at 64 ms, the sheet's scroll at 140 ms, menu closed at 141 ms).
 */
async function openChoice(row: string, options: number): Promise<void> {
    await see(`return JSON.stringify(document.querySelector(".choice-menu") === null)`, "no menu open");
    await page.evaluate(`document.querySelector('[data-part="${row}"]').scrollIntoView({ block: "center" }); return "true";`);
    await until(async () => (await running(row)) === 0, `${row} still`);
    await page.evaluate(`document.querySelector('[data-part="${row}"] .choice').click(); return "true";`);
    await see(`return JSON.stringify(document.querySelectorAll('.choice-menu [role="option"]').length === ${options})`, `${row}'s options`);
    // The open button's own transition ends first: a menu that follows its moving button would open again.
    await until(async () => (await running(row)) === 0, `${row}'s menu still`);
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    const faux = scriptedModel();

    app = await PocketApp.open({
        dataDir: join(root, "context-ui-data"),
        defaultCwd: work,
        supervised: false,
        log: () => {},
        home,
        configureModels: (models) => models.registerNativeProvider(faux.provider),
        officecli: { runs: false },
    });
    pastWelcome(app);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "context-ui-browser-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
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

test("a message the wiki's pages came with shows only the person's words, its menu the pages; Compact context sets what the prompt holds", real, async () => {
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
    await app.para.save(
        "resources/terminal-reattach",
        "---\ntitle: Terminal reattach\npara: resources\nscope:\n  - work\ntags:\n  - terminal\n---\n\nA shell outlives its socket for fifteen minutes.\n",
        true,
    );
    // The search index has the page (it is updated after a write, not during it).
    await until(async () => (await app.para.searchKeywords("socket")).some((each) => each.path === "resources/terminal-reattach"), "the page in the search index", 15_000);

    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    // The pages come with messages only where the owner picked it (the default is tool: Pi searches itself).
    await app.setContextPart(owner(app), "wiki", "relevant", id);
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "why does the shell outlive its socket", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await open(Number(id), "mobile");
    await see(`return JSON.stringify(document.querySelector('[data-part="prompt"] .user-text')?.textContent.includes("why does the shell outlive its socket") === true)`, "the message");

    // The message holds the person's words alone: no page, by name or by text.
    const bubble = await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="prompt-row"]').textContent)`);

    assert.doesNotMatch(bubble, /terminal-reattach|wiki-pages|outlives its socket for fifteen/);
    assert.deepEqual(await outside(), []);
    await shot("context-message-390");

    // Its menu: what Pi got with it, folded; open, the page, which opens in the Wiki page.
    await page.evaluate(`document.querySelector('[data-part="prompt"]').click(); return "true";`);
    await see(`return JSON.stringify([...document.querySelectorAll(".sheet .list-item")].some((each) => each.textContent.includes("What Pi got with this message (1)")))`, "the menu's item");
    assert.equal(await inPage<number>(`return JSON.stringify(document.querySelectorAll('[data-part="wiki-came"]').length)`), 0, "folded");
    await page.evaluate(`[...document.querySelectorAll(".sheet .list-item")].find((each) => each.textContent.includes("What Pi got")).click(); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-part="wiki-came"]')?.getAttribute("href") === "#wiki:resources%2Fterminal-reattach")`, "the page, as a link to the Wiki page");
    assert.deepEqual(await outside(), []);
    await shot("context-message-menu-390");
    await page.evaluate(`(await import("/store.js")).closeSheet(); return "true";`);

    // Menu › Compact context: this session's choices (as every session's) and every session's.
    await page.evaluate(`(await import("/store.js")).openSheet({ type: "compact" }); return "true";`);
    await see(`return JSON.stringify(document.querySelectorAll('[data-part^="prompt-part"] .choice').length === 9)`, "four parts, twice, and how Pi calls its tools");

    // The app's own dropdowns, not the system's.
    assert.equal(await inPage<number>(`return JSON.stringify(document.querySelectorAll(".sheet select").length)`), 0);

    const chosen = await inPage<string[]>(`return JSON.stringify([...document.querySelectorAll('[data-part^="prompt-part"] .choice-text > span:first-child')].map((each) => each.textContent.trim()))`);

    assert.deepEqual(chosen, [
        "Pages that match each message",
        "As every session",
        "As every session",
        "As every session",
        "Searched with a tool",
        "Found with a tool",
        "Kept as they were",
        "The rarer ones when needed",
        "Directly or from scripts",
    ]);
    assert.deepEqual(await outside(), []);
    await shot("context-sheet-390");

    // This session's wiki back to every session's, from its dropdown.
    await page.evaluate(`document.querySelector('[data-part="prompt-part-wiki"] .choice').click(); return "true";`);
    await see(`return JSON.stringify(document.querySelectorAll('.choice-menu [role="option"]').length === 5)`, "the wiki's options: as every session, and four");
    assert.deepEqual(await outside(), []);
    await shot("context-choice-390");
    await page.evaluate(`[...document.querySelectorAll('.choice-menu [role="option"]')].find((each) => each.textContent.includes("As every session")).click(); return "true";`);
    await until(() => app.contextPolicy(id).wiki === "tool", "this session's wiki as every session's");
    assert.equal(app.config.contextPolicy.wiki, undefined, "every session's as it was");

    await page.setViewport(VIEWPORTS.desktop);
    await shot("context-sheet-1280");
});

test("Compact context sets how Pi calls its tools for every session: only from codemode scripts (PP-379)", real, async () => {
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    await open(Number(id), "mobile");
    await page.evaluate(`(await import("/store.js")).openSheet({ type: "compact" }); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-part="prompt-part-codemode"] .choice') !== null)`, "the row");
    await openChoice("prompt-part-codemode", 2);
    assert.deepEqual(await outside(), []);
    await shot("codemode-choice-390");
    await page.evaluate(`[...document.querySelectorAll('.choice-menu [role="option"]')].find((each) => each.textContent.includes("Only from scripts")).click(); return "true";`);
    await until(() => app.config.codemodeMode === "only", "only, for every session");
    await see(
        `return JSON.stringify(document.querySelector('[data-part="prompt-part-codemode"] .choice-text > span:first-child')?.textContent.trim() === "Only from scripts")`,
        "the row says so",
    );
    assert.deepEqual(await outside(), []);
    await shot("codemode-only-390");
    await page.setViewport(VIEWPORTS.desktop);
    await shot("codemode-only-1280");
    await app.setCodemodeMode(owner(app), "on");
});

test("Compact context sets how long the prompt cache lasts, for this session and every session (PP-475)", real, async () => {
    app.config.lastModel ??= { provider: "faux", modelId: "faux-1", thinkingLevel: "off" };
    const { id } = await app.commands.createSession(owner(app), { cwd: work });
    const pick = async (row: string, option: string, options: number) => {
        await openChoice(row, options);
        assert.deepEqual(await outside(), []);
        await page.evaluate(`[...document.querySelectorAll('.choice-menu [role="option"]')].find((each) => each.textContent.includes(${JSON.stringify(option)})).click(); return "true";`);
        await see(`return JSON.stringify(document.querySelector('[data-part="${row}"] .choice-text > span:first-child')?.textContent.trim() === ${JSON.stringify(option)})`, `${row} says ${option}`);
    };

    await open(Number(id), "mobile");
    await page.evaluate(`(await import("/store.js")).openSheet({ type: "compact" }); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-part="prompt-cache-session"] .choice-text > span:first-child')?.textContent.trim() === "As every session")`, "inherit, by default");
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="prompt-cache-all"] .choice-text > span:first-child').textContent.trim())`), "5 minutes");

    // This session: inherit, 5 minutes or 1 hour.
    await pick("prompt-cache-session", "1 hour", 3);
    await until(() => app.sessionMeta(id)?.cacheRetention === "long", "this session's 1 hour");
    assert.equal(app.config.cacheRetention, "short", "every session's as it was");
    await shot("prompt-cache-session-390");

    // Every session: 5 minutes or 1 hour.
    await pick("prompt-cache-all", "1 hour", 2);
    await until(() => app.config.cacheRetention === "long", "every session's 1 hour");
    await pick("prompt-cache-session", "As every session", 3);
    await until(() => app.sessionMeta(id)?.cacheRetention === undefined, "this session inherits");
    assert.deepEqual(await outside(), []);
    await page.setViewport(VIEWPORTS.desktop);
    await shot("prompt-cache-1280");
    await app.setCacheRetention(owner(app), "short");
});
