// A card opened over the whole screen on a phone (PP-740, Kurowire 0.18's phone, `grid/inside.js`), in a real browser at
// 390 px: a finger's tap on a card opens it over the whole page (its conversation live, its box); a swipe goes to the
// next card in the grid's order and back, the names in the bar going along; the phone's back, and the bar's Back, lead
// to the map where it was; what one wrote stays with its card, across swipes and back on the map. Counted in the page
// (`window.piGridWork()`): a swipe draws no card of the map and only the pages beside the one open; while a card is open
// the map shows no conversation and is not drawn under it.
import { type App, cleanUp, cleanUpAll, GRID_FILLED, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
/** Where to save the pictures, when asked (`GRID_SHOTS=<folder>`), for the ticket's report. */
const shots = process.env.GRID_SHOTS;

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
/** The cards by name, in the grid's order: by rows, each from the left. */
const NAMES = ["Ada", "Bo", "Cy", "Di"] as const;
const ids: Record<string, ConversationId> = {};
const card = (name: string) => `s${ids[name]}`;

type Work = Record<string, number>;
const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const exists = (selector: string) => `return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const work = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
const touch = (type: string, points: { x: number; y: number }[]) =>
    page.cdp("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id, radiusX: 4, radiusY: 4, force: 1 })) });
/** The name in the bar of the card open; "" on the map. */
const name = () => inPage<string>(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent ?? "")`);
/** How many steps back the page's history has for its layers (`web/back.js`). */
const depth = () => inPage<number>(`return JSON.stringify(history.state?.pocket?.layers ?? 0)`);
const view = () => inPage<string>(`return JSON.stringify(document.querySelector(".grid-world").style.transform)`);
/** The box one writes in on the page open. */
const FIELD = '[data-part="grid-inside"] section[data-here] [data-part="grid-card-composer"] textarea';

/** A finger's tap on a card, where its face is. */
async function tap(id: string): Promise<void> {
    const at = await inPage<{ x: number; y: number }>(`
        const box = document.querySelector('[data-card="${id}"]').getBoundingClientRect();
        return JSON.stringify({ x: box.left + box.width / 2, y: box.top + Math.min(box.height / 2, 24) });
    `);

    await touch("touchStart", [at]);
    await pause(60);
    await touch("touchEnd", []);
}

/** A finger across the page open, from `from` to `to` (x), as a person swipes, and a moment to come to rest. */
async function swipe(from: number, to: number): Promise<void> {
    const y = 420;

    await touch("touchStart", [{ x: from, y }]);

    for (let n = 1; n <= 14; n++) {
        await touch("touchMove", [{ x: from + ((to - from) * n) / 14, y }]);
        await pause(12);
    }

    await touch("touchEnd", []);
    await pause(900);
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(async () => fauxAssistantMessage([fauxText("Done here.")])));
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    for (const who of NAMES) {
        ids[who] = await newSession(app);
        await app.commands.submit(ids[who]!, owner(app), { text: `hello ${who}`, requestId: `hello-${who}` });
        await until(() => !app.isBusy(ids[who]!), `${who} idle`, 20_000);
        await app.commands.updateSession(ids[who]!, owner(app), { title: who });
    }

    // Two rows of two: the grid's order is Ada, Bo (the first row, from the left), then Cy, Di.
    const spots = { Ada: [0, 0], Bo: [460, 40], Cy: [0, 560], Di: [460, 560] } as const;

    app.dataFor("grid").set(owner(app).id, "spots", { loose: Object.fromEntries(NAMES.map((who) => [card(who), { x: spots[who][0], y: spots[who][1] }])) });

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-inside-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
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

async function openGrid(): Promise<void> {
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "loose"); return "true";`);
    await page.navigate(`${base}/?page=grid:main`);
    await see(`return JSON.stringify(document.querySelectorAll(".grid-world > [data-card]").length === 4)`, "the grid with its cards", 20_000);
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(900);
    await see(GRID_FILLED, "the cards in sight filled");
}

test("a tap opens a card over the whole screen; a swipe goes to the next in the grid's order and back; back leads to the map where it was; a draft stays with its card (PP-740)", real, async () => {
    await openGrid();

    const before = await view();
    const steps = await depth();

    // A tap opens Bo over the whole page: the bar says who, the conversation comes, back has a step of its own.
    await tap(card("Bo"));
    await see(exists('[data-part="grid-inside"]'), "the card over the whole screen");
    assert.equal(await name(), "Bo");
    await see(
        `return JSON.stringify(document.querySelector('[data-part="grid-inside"] section[data-here] [data-part="grid-talk"]:not(.loading)')?.textContent.includes("Done here.") === true)`,
        "its conversation, live",
    );
    await until(async () => (await depth()) === steps + 1, "a step back of its own");

    const laid = await inPage<{ inside: { w: number; h: number }; whole: { w: number; h: number }; talks: number }>(`
        const box = (selector) => { const rect = document.querySelector(selector).getBoundingClientRect(); return { w: rect.width, h: rect.height }; };
        return JSON.stringify({
            inside: box('[data-part="grid-inside"]'),
            whole: box('[data-part="grid-page"]'),
            talks: document.querySelectorAll('.grid-world [data-part="grid-talk"]').length,
        });
    `);

    assert.deepEqual(laid.inside, laid.whole, "over all of the grid's page");
    assert.equal(laid.talks, 0, "the map shows no conversation under it");
    await see(`return JSON.stringify(getComputedStyle(document.querySelector(".grid-world")).display === "none")`, "the map not drawn under it once it has grown");

    if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });
        writeFileSync(join(shots, "grid-inside-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    // Words written and not sent stay with Bo.
    await page.evaluate(`
        const field = document.querySelector(${JSON.stringify(FIELD)});
        field.focus();
        field.value = "Half a thought";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return "true";
    `);

    // A swipe to the left goes to the next card (Cy, the next row's first), and counts nothing of the map.
    const from = await work();

    await swipe(330, 60);
    await see(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent === "Cy")`, "Cy, the next in the grid's order").catch(async (error: unknown) => {
        console.log("swipe:", await inPage<unknown>(`const pager = document.querySelector('[data-part="grid-inside-pager"]'); return JSON.stringify({ left: pager?.scrollLeft, width: pager?.clientWidth, name: document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent })`));
        throw error;
    });

    const swiped = await work();
    const by = (key: string) => (swiped[key] ?? 0) - (from[key] ?? 0);

    console.log(`grid work, a swipe: ${JSON.stringify(Object.fromEntries(Object.keys(swiped).filter((key) => by(key) !== 0).map((key) => [key, by(key)])))}`);
    assert.equal(by("inside.swipe"), 1, "one swipe came to rest");
    assert.equal(by("card"), 0, "no card of the map drawn");
    assert.equal(by("card.plain"), 0, "nor a plain one");
    assert.equal(by("cull.cards"), 0, "the map looks at none of its cards");
    // However many cards the grid has: the one open and at most two each side, each time the layer draws.
    assert.ok(by("inside.page") <= 5 * by("inside"), `only the pages by the one open drawn: ${by("inside.page")} in ${by("inside")} draws`);
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.activeElement?.matches("textarea") === true)`), false, "the keyboard went with the swipe");
    await see(`return JSON.stringify(document.querySelector(${JSON.stringify(FIELD)})?.value === "")`, "Cy's box has nothing in it");
    assert.equal(await depth(), steps + 1, "still one step back: a swipe takes the open card's place");

    await swipe(330, 60);
    await see(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent === "Di")`, "Di");
    await swipe(60, 330);
    await see(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent === "Cy")`, "Cy, one back");
    await swipe(60, 330);
    await see(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent === "Bo")`, "Bo again");
    await see(`return JSON.stringify(document.querySelector(${JSON.stringify(FIELD)})?.value === "Half a thought")`, "Bo's words kept");

    // The phone's back leads to the map, where it was.
    await page.evaluate(`history.back(); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-inside"]') === null)`, "back on the map");
    assert.equal(await view(), before, "the map where it was");
    assert.equal(await depth(), steps, "the step back gone with it");
    await see(exists(`.grid-world > [data-card="${card("Bo")}"]`), "the map's cards");

    // In again: the words are there still. The bar's Back leads out as well.
    await tap(card("Bo"));
    await see(`return JSON.stringify(document.querySelector(${JSON.stringify(FIELD)})?.value === "Half a thought")`, "Bo's words, after the map");
    await page.evaluate(`document.querySelector('[data-part="grid-inside-back"]').click(); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-inside"]') === null)`, "out by the bar's Back");
    await until(async () => (await depth()) === steps, "its step back taken off");
    assert.equal(await view(), before, "the map where it was, again");
});
