// Reply to a passage in a real browser (PP-345, from pi-pocket): words selected in one of Pi's replies show a Reply
// button; it puts them above the message box, and the message goes to Pi with the passage first as a quote and shows
// with a quote block. On a phone (390 px, touch) the button docks at the conversation's edge, clear of the selection,
// its handles, and the band above and below it where Android's selection toolbar goes in pi-phone's WebView. Appearance's
// switch turns it off. Reply again stacks another quote (PP-576): each has its ×, a reload keeps them, and they go in
// order, each a quote of its own. With PHONE_SHOTS set to a folder, screenshots at 390 and 1280 px go there.
import { type App, cleanUp, cleanUpAll, lastText, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { type Viewport, VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { describeLayout, layoutCheck, parseLayout } from "../src/server/layout-check.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;
/** How far a selection handle hangs under its line, and the room Android's selection toolbar takes beside it. */
const HANDLE = 28;
const MENU = 64;
const PARAGRAPHS = Array.from({ length: 18 }, (_, index) => `Paragraph ${index + 1} says something worth quoting about the build and its tests.`);
const heard: string[] = [];
const route: FauxResponseStep = (context) => {
    const said = lastText(context as never).text;

    heard.push(said);

    return fauxAssistantMessage([fauxText(said.startsWith(">") ? "Answered the quote." : PARAGRAPHS.join("\n\n"))]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let id: ConversationId;

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

async function shot(name: string): Promise<void> {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
}

/** The session open at `viewport`, its reply drawn. */
async function opened(viewport: Viewport): Promise<void> {
    await page.setViewport(viewport);
    await page.navigate(`${base}/s/${Number(id)}`);
    await until(
        async () => await inPage<boolean>(`return JSON.stringify([...document.querySelectorAll(".reply p")].some((p) => p.textContent.startsWith("Paragraph 18")))`),
        "the reply",
        20_000,
    );
}

type Box = { top: number; bottom: number; left: number; right: number };
type Placed = { button: Box | null; first: Box; last: Box; view: Box; text: string };

/** Select paragraph `n` of the reply, scrolled to `where` in the conversation, and where the Reply button shows. */
async function select(n: number, where: "top" | "bottom" | "middle"): Promise<Placed> {
    return await inPage<Placed>(`
        const box = (rect) => (rect ? { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right } : null);
        const scroller = document.querySelector(".scroller");
        const view = scroller.getBoundingClientRect();
        const p = [...document.querySelectorAll(".reply p")].find((each) => each.textContent.startsWith(${JSON.stringify(`Paragraph ${n} `)}));
        const at = p.getBoundingClientRect();
        const want = ${JSON.stringify(where)} === "top" ? view.top + 8 : ${JSON.stringify(where)} === "bottom" ? view.bottom - at.height - 8 : (view.top + view.bottom - at.height) / 2;

        scroller.scrollTop += at.top - want;
        await new Promise((resolve) => setTimeout(resolve, 300));
        getSelection().removeAllRanges();
        await new Promise((resolve) => setTimeout(resolve, 300));

        const range = document.createRange();

        range.selectNodeContents(p);
        getSelection().addRange(range);

        let button = null;

        for (let tries = 0; tries < 40 && !button; tries++) {
            await new Promise((resolve) => setTimeout(resolve, 50));
            button = document.querySelector('[data-part="quote-reply-button"]');
        }

        const rects = [...range.getClientRects()].filter((rect) => rect.width > 0);

        return JSON.stringify({
            button: box(button?.getBoundingClientRect()),
            first: box(rects[0]),
            last: box(rects[rects.length - 1]),
            view: box(scroller.getBoundingClientRect()),
            text: getSelection().toString(),
        });
    `);
}

/** The button sits in the conversation, clear of the words, their handles, and the toolbar's room above and below. */
function clearOfTheMenu(placed: Placed, what: string): void {
    const button = placed.button;

    assert.ok(button, `${what}: the Reply button shows`);
    assert.ok(button.top >= placed.view.top && button.bottom <= placed.view.bottom, `${what}: inside the conversation`);
    assert.ok(
        button.bottom <= placed.first.top - MENU || button.top >= placed.last.bottom + HANDLE + MENU,
        `${what}: clear of the selection, its handles and Android's toolbar (${JSON.stringify(placed)})`,
    );
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(route));
    id = await newSession(app);
    await say(app, id, "Explain the build");
    const handler = createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} });

    server = createServer((request, response) => {
        void handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({
        dataDir: mkdtempSync(join(root, "quote-reply-ui-")),
        load: async () => undefined,
        save: () => {},
        // A mouse; the phone size's touch emulation makes it a touch screen.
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

test("on a phone, Reply docks clear of the selection and Android's toolbar, quotes the passage, and sends it first", real, async () => {
    await opened(VIEWPORTS.mobile);
    assert.equal(await inPage<boolean>(`return JSON.stringify(matchMedia("(pointer: coarse)").matches)`), true, "a touch screen");

    // At the top of the conversation Android puts its toolbar under the selection; at the bottom, above it.
    const top = await select(3, "top");

    clearOfTheMenu(top, "a selection at the top");
    await shot("quote-reply-top-390");

    const bottom = await select(9, "bottom");

    clearOfTheMenu(bottom, "a selection at the bottom");
    await shot("quote-reply-bottom-390");

    const middle = await select(6, "middle");

    clearOfTheMenu(middle, "a selection in the middle");
    assert.match(middle.text, /^Paragraph 6 says/);

    // A finger's tap on it: the passage waits above the message box.
    const button = middle.button!;

    await page.tap({ x: (button.left + button.right) / 2, y: (button.top + button.bottom) / 2 });
    await until(async () => (await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="quote-strip"]')?.textContent ?? "")`)).includes("Paragraph 6 says"), "the quote strip");
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="quote-reply-button"]') === null)`), true, "the button goes");
    await page.type({ selector: '[data-part="composer"] textarea' }, "why does it matter?");
    await shot("quote-reply-strip-390");

    await page.click({ selector: '[data-part="send-button"]' });
    await until(() => heard.some((each) => each.startsWith(">")), "Pi gets the message");
    assert.equal(heard.findLast((each) => each.startsWith(">")), `> ${PARAGRAPHS[5]}\n\nwhy does it matter?`, "the passage first, as a quote");
    await until(async () => (await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="reply-quote"]')?.textContent ?? "")`)) === PARAGRAPHS[5], "the quote block in the conversation");
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="quote-strip"]') === null)`), true, "the strip goes once sent");
    await until(async () => await inPage<boolean>(`return JSON.stringify([...document.querySelectorAll(".reply")].some((each) => each.textContent.includes("Answered the quote.")))`), "Pi's answer");
    await inPage(`document.querySelector(".scroller").scrollTop = 1e9; return "true"`);
    await shot("quote-reply-sent-390");
});

test("Appearance's switch turns Reply off on every device of theirs, and back on", real, async () => {
    await opened(VIEWPORTS.mobile);
    await page.navigate(`${base}/?sheet=appearance`);
    await until(async () => await inPage<boolean>(`return JSON.stringify(document.querySelector('[role="switch"][aria-label="Reply to a passage"]') !== null)`), "the switch", 20_000);
    // The switch shows as the sheet starts to slide up: it was still 700 px below its place, and a click measured on
    // the way landed where it had been (PP-532: CI #550 and #551, "off for the person"). Clicked once at rest.
    await page.still('[role="switch"][aria-label="Reply to a passage"]');
    await inPage(`document.querySelector('[role="switch"][aria-label="Reply to a passage"]').scrollIntoView({ block: "center" }); return "true"`);
    await shot("quote-reply-switch-390");
    const clicked = await page.click({ selector: '[role="switch"][aria-label="Reply to a passage"]' });
    await until(() => app.config.userById(owner(app).id)?.appearance?.quoteReply === false, "off for the person").catch(async (error: unknown) => {
        throw new Error(`${String(error)}; the click: ${JSON.stringify(clicked)}; the switch: ${await page.evaluate(`const sw = document.querySelector('[role="switch"][aria-label="Reply to a passage"]'); return JSON.stringify({ checked: sw?.getAttribute("aria-checked"), top: sw?.getBoundingClientRect().top, notices: (await import("/store.js")).store.state.notices.map((each) => each.message) })`)}`);
    });
    await until(async () => await inPage<boolean>(`return JSON.stringify((await import("/store.js")).store.state.me.appearance.quoteReply === false)`), "off here");

    await opened(VIEWPORTS.mobile);
    assert.equal((await select(4, "middle")).button, null, "no Reply button while off");

    app.setAppearance(owner(app), "quoteReply", true);
    await until(async () => await inPage<boolean>(`return JSON.stringify((await import("/store.js")).store.state.me.appearance.quoteReply === true)`), "on again here, set elsewhere");
    assert.ok((await select(4, "middle")).button, "the Reply button again");
});

/** The quotes waiting above the message box, in order. */
async function strips(): Promise<string[]> {
    return await inPage<string[]>(
        `return JSON.stringify([...document.querySelectorAll('[data-part="quote-strip"] .quote-strip-text')].map((each) => each.textContent))`,
    );
}

/** Select paragraph `n`, press Reply (a finger's tap on a touch screen), and wait for `count` quotes above the box. */
async function reply(n: number, count: number, touch: boolean): Promise<void> {
    const placed = await select(n, "middle");
    const button = placed.button;

    assert.ok(button, `the Reply button for paragraph ${n}`);

    if (touch) {
        await page.tap({ x: (button.left + button.right) / 2, y: (button.top + button.bottom) / 2 });
    } else {
        await page.click({ selector: '[data-part="quote-reply-button"]' });
    }

    await until(async () => (await strips()).length === count, `${count} quotes above the box`);
}

/** The user messages' quote blocks in the conversation, the newest message's. */
async function sentQuotes(): Promise<string[]> {
    return await inPage<string[]>(`
        const quoted = [...document.querySelectorAll(".user-text")].filter((each) => each.querySelector('[data-part="reply-quote"]'));
        const last = quoted[quoted.length - 1];

        return JSON.stringify(last ? [...last.querySelectorAll('[data-part="reply-quote"]')].map((each) => each.textContent) : []);
    `);
}

test("on a phone, Reply again stacks another quote: each has its ×, a reload keeps them, and they go in order (PP-576)", real, async () => {
    await opened(VIEWPORTS.mobile);
    await reply(2, 1, true);
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="quote-strips-bar"]') === null)`), true, "no count for one quote");
    await reply(7, 2, true);
    await reply(11, 3, true);
    assert.deepEqual(await strips(), [PARAGRAPHS[1], PARAGRAPHS[6], PARAGRAPHS[10]], "in the order quoted");
    assert.match(await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="quote-strips-bar"]')?.textContent ?? "")`), /3 quotes/);

    // The same passage again is quoted once.
    const again = await select(2, "middle");

    await page.tap({ x: (again.button!.left + again.button!.right) / 2, y: (again.button!.top + again.button!.bottom) / 2 });
    await until(async () => await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="quote-reply-button"]') === null)`), "the button goes");
    assert.equal((await strips()).length, 3, "no second copy");

    // A thumb's × on each: one line each, 8 px apart, so their 40 px touch areas do not overlap. Measured at rest, as
    // PP-682's row.
    await page.still('[data-part="quote-strips"]');
    const layout = await inPage<{ rows: { top: number; bottom: number }[]; lines: number[]; overflow: number }>(`
        const rows = [...document.querySelectorAll('[data-part="quote-strip"]')].map((each) => each.getBoundingClientRect());
        const lines = [...document.querySelectorAll('[data-part="quote-strip"] .quote-strip-text')].map((each) => Math.round(each.getBoundingClientRect().height));
        const stack = document.querySelector('[data-part="quote-strips"]');

        return JSON.stringify({ rows: rows.map((rect) => ({ top: rect.top, bottom: rect.bottom })), lines, overflow: stack.scrollHeight - stack.clientHeight });
    `);

    assert.equal(layout.overflow, 0, "three quotes show whole, with no scroll");

    for (const [index, row] of layout.rows.entries()) {
        if (index > 0) {
            assert.ok(row.top - layout.rows[index - 1]!.top >= 40, `strip ${index + 1} starts 40 px or more under the one before (${JSON.stringify(layout.rows)})`);
        }
    }

    assert.ok(new Set(layout.lines).size === 1, `one line each (${JSON.stringify(layout.lines)})`);
    await shot("quote-reply-several-390");

    // × on the second takes that one away only.
    const close = await inPage<Box>(`
        const rect = document.querySelectorAll('[data-part="quote-strip"] button')[1].getBoundingClientRect();

        return JSON.stringify({ top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right });
    `);

    await page.tap({ x: (close.left + close.right) / 2, y: (close.top + close.bottom) / 2 });
    await until(async () => (await strips()).length === 2, "two quotes left");
    assert.deepEqual(await strips(), [PARAGRAPHS[1], PARAGRAPHS[10]]);

    // A reload keeps them, as it keeps the draft.
    await opened(VIEWPORTS.mobile);
    await until(async () => (await strips()).length === 2, "the quotes after a reload").catch(async (error: unknown) => {
        throw new Error(`${String(error)}; ${await page.evaluate(`const { store } = await import("/store.js"); return JSON.stringify({ id: store.state.conversationId, quotes: store.state.replyQuotes, kept: Object.keys(localStorage).filter((key) => key.startsWith("pocket.quotes")).map((key) => [key, localStorage.getItem(key)]) })`)}`);
    });
    assert.deepEqual(await strips(), [PARAGRAPHS[1], PARAGRAPHS[10]]);
    await page.type({ selector: '[data-part="composer"] textarea' }, "compare these two");
    await shot("quote-reply-two-390");

    const before = heard.length;

    await page.click({ selector: '[data-part="send-button"]' });
    await until(() => heard.length > before, "Pi gets the message");
    assert.equal(heard[heard.length - 1], `> ${PARAGRAPHS[1]}\n\n> ${PARAGRAPHS[10]}\n\ncompare these two`, "each passage a quote of its own, in order, then the words");
    await until(async () => (await sentQuotes()).length === 2, "two quote blocks in the conversation");
    assert.deepEqual(await sentQuotes(), [PARAGRAPHS[1], PARAGRAPHS[10]]);
    assert.deepEqual(await strips(), [], "the strips go once sent");
    await until(async () => await inPage<boolean>(`return JSON.stringify([...document.querySelectorAll(".reply")].filter((each) => each.textContent.includes("Answered the quote.")).length >= 2)`), "Pi's answer");
    await inPage(`document.querySelector(".scroller").scrollTop = 1e9; return "true"`);
    await shot("quote-reply-several-sent-390");

    await opened(VIEWPORTS.mobile);
    assert.deepEqual(await strips(), [], "and stay gone after a reload");
});

test("with a mouse, quotes stack too, and Clear quotes takes them all away (PP-576)", real, async () => {
    await opened(VIEWPORTS.desktop);
    await reply(3, 1, false);
    await reply(5, 2, false);
    await shot("quote-reply-several-1280");
    await page.click({ selector: '[data-part="quote-strips-clear"]' });
    await until(async () => (await strips()).length === 0, "no quotes left");
    assert.equal(await inPage<string | null>(`return JSON.stringify(localStorage.getItem("pocket.quotes.${Number(id)}"))`), null, "none kept");
});

/** The quotes' own findings in the layout check (a strip's words cut with an ellipsis are its one-line look). */
const QUOTE_PARTS = /quote/i;

for (const [size, viewport] of [
    ["390", VIEWPORTS.mobile],
    ["1280", VIEWPORTS.desktop],
    ["1920", { width: 1920, height: 1080, scale: 1, mobile: false }],
] as const) {
    test(`at ${size} px: two quotes, and five that scroll, pass the layout check (PP-576)`, real, async () => {
        await opened(viewport);

        for (const count of [2, 5]) {
            await inPage(`
                const { dropReplyQuotes, quoteReply, store } = await import("/store.js");

                dropReplyQuotes(store.state.conversationId);
                ${JSON.stringify(PARAGRAPHS.slice(0, count))}.forEach(quoteReply);

                return "true";
            `);
            await until(async () => (await strips()).length === count, `${count} quotes`);
            await new Promise((resolve) => setTimeout(resolve, 600));

            const report = parseLayout(JSON.parse(await page.evaluate(`return JSON.stringify(${layoutCheck(viewport.width)})`)), viewport.width);

            assert.ok(report, "a layout report");

            if (SHOTS !== undefined) {
                mkdirSync(SHOTS, { recursive: true });
                writeFileSync(join(SHOTS, `quote-layout-${count}-${size}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
                writeFileSync(join(SHOTS, `quote-layout-${count}-${size}.txt`), `${describeLayout(report)}\nISSUES ${JSON.stringify(report.issues)}\nFOUND ${JSON.stringify(report.found)}\n`);
            }

            const ours = [...report.issues, ...report.found].filter(
                (each) => QUOTE_PARTS.test(JSON.stringify(each)) && !(each.kind === "cut" && each.ellipsis),
            );

            assert.deepEqual(ours, [], `${count} quotes at ${size} px: ${describeLayout(report)}`);

            const stack = await inPage<{ shown: number; full: number }>(
                `const stack = document.querySelector('[data-part="quote-strips"]'); return JSON.stringify({ shown: stack.clientHeight, full: stack.scrollHeight })`,
            );

            assert.equal(stack.full > stack.shown, count > 3, `${count} quotes scroll only past three (${JSON.stringify(stack)})`);
        }

        await inPage(`const { dropReplyQuotes, store } = await import("/store.js"); dropReplyQuotes(store.state.conversationId); return "true"`);
    });
}

test("with a mouse, Reply sits by the selection, above it", real, async () => {
    await opened(VIEWPORTS.desktop);
    assert.equal(await inPage<boolean>(`return JSON.stringify(matchMedia("(pointer: coarse)").matches)`), false, "a mouse");

    const placed = await select(5, "middle");

    assert.ok(placed.button, "the Reply button shows");
    assert.ok(placed.button.bottom <= placed.first.top, "above the selection");
    assert.ok(placed.button.top >= placed.first.top - 48, "right by it");
    await shot("quote-reply-1280");
});
