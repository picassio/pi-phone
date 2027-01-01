// The Grid in a real browser (PP-701), the drop-in that comes with pi-phone, turned on: cards with Kuro's faces and the
// lines between them; a finger pans, two pinch, a
// held finger drags a card (kept on the server), a tap opens it; a mouse drags at once and its wheel pans and zooms;
// far out the cards show their glance; faces off screen stop, and reduced motion stops them all; a message passing
// glows; nothing spills at a phone's, a laptop's or a large screen's width; and 60 cards pan smoothly (measured).
import { type App, assertFrameTimes, cleanUp, cleanUpAll, context, GRID_FILLED, GRID_STATE, lastText, newSession, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { SubagentsDoc } from "../src/server/docs.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
/** Where to save the pictures at each width, when asked (`GRID_SHOTS=<folder>`), for the ticket's report. */
const shots = process.env.GRID_SHOTS;

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify(request);
    const { role, text } = lastText(request as never);

    if (/You are the subagent \\"([^\\]+)\\"/.test(all)) {
        return fauxAssistantMessage([fauxText("scouted")]);
    }

    // Pi uses one of the Grid's tools (PP-705): `grid tool {"tool": …, "args": …}`.
    if (role === "user" && text.startsWith("grid tool ")) {
        const { tool, args } = JSON.parse(text.slice("grid tool ".length)) as { tool: string; args: Record<string, unknown> };

        return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
    }

    if (role === "user" && text.endsWith("spawn scout")) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "scout", message: "Look around." })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("All done here: the last line of this session.")]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let lead: ConversationId;
let helper = 0;

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const touch = (type: string, points: { x: number; y: number }[]) =>
    page.cdp("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id, radiusX: 4, radiusY: 4, force: 1 })) });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The camera, read from the world's transform: `scale(z) translate(-x px, -y px)`. */
const camera = () =>
    inPage<{ x: number; y: number; zoom: number }>(`
        const transform = document.querySelector(".grid-world").style.transform;
        const [zoom, x, y] = transform.match(/-?[\\d.]+(e-?\\d+)?/g).map(Number);
        return JSON.stringify({ x: -x, y: -y, zoom });
    `);
/** A card's head on screen (what a mouse drags it by), else its middle. */
const gripOf = (card: string) =>
    inPage<{ x: number; y: number }>(`
        const card = document.querySelector('[data-card="${card}"]');
        const head = card.querySelector("[data-grip]");
        const box = (head !== null && head.getClientRects().length > 0 ? head : card).getBoundingClientRect();
        return JSON.stringify({ x: box.left + 24, y: box.top + box.height / 2 });
    `);
/** The middle of what the page's controls leave of the stage (`page.js` `room`): where a flight puts a card. */
const clearMiddle = () =>
    inPage<{ x: number; y: number }>(`
        const box = document.querySelector(".grid-stage").getBoundingClientRect();
        const bottom = innerWidth < 700 ? 136 : 88;
        return JSON.stringify({ x: box.left + box.width / 2, y: box.top + 64 + (box.height - 64 - bottom) / 2 });
    `);
/** A card's middle on screen. */
const middleOf = (card: string) =>
    inPage<{ x: number; y: number }>(`
        const box = document.querySelector('[data-card="${card}"]').getBoundingClientRect();
        return JSON.stringify({ x: box.left + box.width / 2, y: box.top + box.height / 2 });
    `);
/** What spills past the screen's right edge in the page, or makes it scroll sideways (the stage's cards may: they are on a plane). */
const outside = () =>
    inPage<string[]>(`
        const out = [...document.querySelectorAll(".grid-head *, .grid-tools *, .grid-toolbar *")].filter((each) => {
            const box = each.getBoundingClientRect();
            return box.width > 0 && box.right > innerWidth + 0.5;
        }).map((each) => each.className || each.tagName);
        return JSON.stringify(document.documentElement.scrollWidth > innerWidth + 1 ? [...out, "page scrolls sideways"] : out);
    `);

/** Where the owner put the cards of each grid, as the drop-in keeps them (`host.data`). */
const spotsNow = () => (app.dataFor("grid").get(owner(app).id, "spots") ?? {}) as Record<string, Record<string, { x: number; y: number }>>;

/** The Grid's page, on the shared grid (the grid this browser shows last). */
async function showGrid(): Promise<void> {
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "loose"); return "true";`);
    await page.navigate(`${base}/?page=grid:main`);
}

async function openGrid(): Promise<void> {
    await showGrid();
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]') !== null && document.querySelector('[data-card^="c"]') !== null)`, "the grid with its cards", 20_000).catch(async (error: unknown) => {
        console.log("openGrid:", await page.evaluate(GRID_STATE).catch(String), JSON.stringify(page.logs().slice(-12)));
        throw error;
    });
    await see(GRID_FILLED, "the cards in sight filled");
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    // A session with a subagent, and one it started.
    lead = await newSession(app);
    await app.commands.submit(lead, owner(app), { text: "spawn scout", requestId: "spawn-scout" });
    await until(async () => (await app.harness.snapshot(SubagentsDoc, lead, context))?.agents.scout?.answeredAt !== undefined, "the scout's answer", 20_000);
    helper = (await app.sessionControl.startLinked(lead, { cwd: work, message: "help out", key: "helper", title: "Helper" })).id;
    await until(() => !app.isBusy(lead) && !app.isBusy(helper as unknown as ConversationId), "idle", 20_000);

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-ui-")), load: async () => undefined, save: () => {} });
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

/** Show every card, and wait for the flight there to end. */
const showAll = async () => {
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(700);
    await see(GRID_FILLED, "the cards in sight filled");
};
/** A mouse's click brings card `id` near, as a person does to read it: far out it holds its name alone (PP-739). */
async function nearByMouse(id: string): Promise<void> {
    await page.evaluate(`
        const card = document.querySelector('[data-card="${id}"]');
        const box = card.getBoundingClientRect();
        const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, pointerId: 73, pointerType: "mouse", button: 0, buttons: 1, bubbles: true, cancelable: true };
        card.dispatchEvent(new PointerEvent("pointerdown", at));
        card.dispatchEvent(new PointerEvent("pointerup", at));
        return "true";
    `);
    await see(`return JSON.stringify(document.querySelector('[data-card="${id}"]')?.dataset.sight === "near")`, `${id} near`);
}

/**
 * Clicks what `selector` finds, once it is there: what a card holds (its menu button, a cell's rows) is drawn as the view
 * rests (PP-739), on a slow runner some frames after the card itself (PP-751: CPU 4, "nothing is [data-card] [data-part=
 * grid-card-more]").
 */
const click = async (selector: string) => {
    await see(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`, `something at ${selector}`);
    const found = await page.evaluate(`const each = document.querySelector(${JSON.stringify(selector)}); each?.click(); return JSON.stringify(each !== null);`);

    assert.equal(found, "true", `nothing is ${selector}`);
};

test("the Grid starts empty with its welcome; sessions one has are added with Tick all, and one Undo takes them off", real, async () => {
    await see(`return JSON.stringify(document.querySelector('.rail-ext[aria-label="Grid"]') !== null)`, "the Grid on the rail", 20_000);
    await click('.rail-ext[aria-label="Grid"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-page"]') !== null)`, "the page");
    await showGrid();
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-welcome"]') !== null)`, "the welcome of an empty grid");
    assert.equal(await inPage<number>(`return JSON.stringify(document.querySelectorAll("[data-card]").length)`), 0, "nothing is on a grid until it is put there");
    assert.match(await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="grid-add-existing"]').textContent)`), /Add sessions you have \(2\)/);

    await click('[data-part="grid-add-existing"]');
    await see(`return JSON.stringify(document.querySelectorAll('[data-part="grid-add"] [data-session]').length === 2)`, "the two sessions to add");
    await page.evaluate(`document.querySelector('[data-part="grid-add"] .grid-panel-row.all input').click(); return "true";`);
    assert.match(await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="grid-add-ticked"]').textContent)`), /Add 2 sessions/);
    await click('[data-part="grid-add-ticked"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]') !== null && document.querySelector('[data-card^="c"]') !== null)`, "the cards");
    await until(async () => Object.keys((spotsNow()).loose ?? {}).filter((id) => id.startsWith("s")).length === 2, "kept on the server");
    assert.deepEqual(Object.keys((spotsNow()).loose ?? {}).filter((id) => id.startsWith("s")).sort(), [`s${lead}`, `s${helper}`].sort());
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"]')?.textContent.includes("Added 2 sessions") === true)`, "the toast");

    // One Undo takes both off again; added once more, they stay.
    await click('[data-part="grid-undo"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-welcome"]') !== null)`, "empty again");
    await until(async () => Object.keys((spotsNow()).loose ?? {}).filter((id) => id.startsWith("s")).length === 0, "off on the server");
    await click('[data-part="grid-add-existing"]');
    await page.evaluate(`document.querySelector('[data-part="grid-add"] .grid-panel-row.all input').click(); return "true";`);
    await click('[data-part="grid-add-ticked"]');
    await openGrid();
});

test("large cards as Kurowire's: a head with its part, model and state, the conversation and a message box in the card, a cell of its subagents, lines", real, async () => {
    await page.setViewport(VIEWPORTS.mobile);
    await openGrid();
    await showAll();

    // The same cards on a phone (PP-712): open, as large as Kurowire's; zoomed out, each is the compact card, or far out
    // its glance (what it holds is read near, below: PP-739).
    const card = await inPage<{ open: boolean; w: number; h: number; mood: string; label: string; mid: boolean }>(`
        const card = document.querySelector('[data-card="s${lead}"]');
        return JSON.stringify({
            open: card.classList.contains("open"),
            w: card.offsetWidth,
            h: card.offsetHeight,
            mood: card.dataset.mood,
            label: card.getAttribute("aria-label"),
            mid: document.querySelector(".grid-stage").hasAttribute("data-mid") || document.querySelector(".grid-stage").hasAttribute("data-far"),
        });
    `);

    assert.deepEqual([card.open, card.w, card.h], [true, 400, 500]);
    assert.equal(card.mood, "awake");
    assert.match(card.label, /, Ready$/);
    assert.equal(card.mid, true, "every card in view: too small to read, so the compact card");
    // The small map draws every card, and the zoom says its percentage.
    assert.equal(await inPage<number>(`return JSON.stringify(document.querySelectorAll(".grid-map-card").length)`), await inPage<number>(`return JSON.stringify(document.querySelectorAll("[data-card]").length)`));
    assert.match(await inPage<string>(`return JSON.stringify(document.querySelector(".grid-zoom-words").textContent)`), /^\d+%$/);
    // The scout is a row of the lead's cell, done (read near: a click brings it there; a finger's tap opens it over the
    // whole screen instead, PP-740); a line joins the cell to the lead.
    await page.input([{ type: "click", ...(await middleOf(`c${lead}`)) }]);
    await see(`return JSON.stringify(document.querySelector('[data-card="c${lead}"] .grid-card-near') !== null)`, "the cell near");
    const cell = await inPage<{ mood: string; rows: string[]; where: string }>(`
        const cell = document.querySelector('[data-card="c${lead}"]');
        return JSON.stringify({ mood: cell.dataset.mood, rows: [...cell.querySelectorAll(".grid-card-near .grid-cell-row strong")].map((each) => each.textContent), where: cell.querySelector(".grid-card-near .grid-card-where").textContent });
    `);

    assert.deepEqual([cell.mood, cell.rows], ["asleep", ["scout"]]);
    assert.match(cell.where, /^1 agent · led by \S/);
    await see(`return JSON.stringify(document.querySelector('[data-line="started:s${helper}:s${lead}"]') !== null)`, "the started line");
    await see(`return JSON.stringify(document.querySelector('[data-line="subagent:c${lead}:s${lead}"]') !== null)`, "the cell's line");
    // A click on a card too small to read flies to it: near, its conversation shows, from its start, with times.
    await showAll();
    await page.input([{ type: "click", ...(await middleOf(`s${lead}`)) }]);
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"] [data-part="grid-talk"] .grid-talk-start')?.textContent === "Start of conversation")`, "its conversation", 10_000);
    // Its head: its face, name, part, model and pill.
    const head = await inPage<{ faces: number; title: string; pill: string; model: string }>(`
        const card = document.querySelector('[data-card="s${lead}"]');
        return JSON.stringify({
            faces: card.querySelectorAll(".grid-card-head.large .grid-kuro svg").length,
            title: card.querySelector(".grid-card-head.large .grid-card-title").textContent,
            pill: card.querySelector(".grid-card-head.large .grid-pill").textContent,
            model: card.querySelector(".grid-card-head.large .grid-card-model").textContent,
        });
    `);

    assert.equal(head.faces, 2, "its body and its eyes");
    assert.equal(head.pill, "Ready");
    assert.equal(head.model, "Faux 1", "its model, short");
    // The last line of an idle session near, read once, on its compact card (far out none is read: PP-739).
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"] .grid-card-glance .grid-card-last').textContent.includes("the last line of this session"))`, "its last line");
    assert.ok((await camera()).zoom >= 0.8, "near enough to read");
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]').classList.contains("selected"))`), true, "and it is selected");
    assert.match(await inPage<string>(`return JSON.stringify(document.querySelector('[data-card="s${lead}"] [data-part="grid-msg-user"]').textContent)`), /spawn scout\s*\d{2}:\d{2}/);

    // Written in the card, sent as the person's own words: the answer comes into the card.
    await page.evaluate(`
        const field = document.querySelector('[data-card="s${lead}"] [data-part="grid-card-composer"] textarea');
        field.focus();
        field.value = "one more thing";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return "true";
    `);
    // The keyboard takes the lower half of the screen: the card's message box stays in view above it, also once the
    // stage's own new size has come (it comes a moment after the visual viewport's, and moved the card back down once).
    const aboveKeyboard = `const box = document.querySelector('[data-card="s${lead}"] [data-part="grid-card-composer"]').getBoundingClientRect(); const stage = document.querySelector(".grid-stage").getBoundingClientRect(); return JSON.stringify(stage.height < 400 && box.bottom <= stage.bottom && box.top >= 0);`;

    await page.setViewport({ ...VIEWPORTS.mobile, height: 420 });
    await see(aboveKeyboard, "the message box above the keyboard")
        .then(async () => {
            // Still there a few frames on: nothing that came after moved it back.
            await pause(300);
            assert.equal(await inPage<boolean>(aboveKeyboard), true, "the message box stays above the keyboard");
        })
        .catch(async (error: unknown) => {
            console.log(
                "keyboard:",
                await inPage<unknown>(`
                    const box = document.querySelector('[data-card="s${lead}"] [data-part="grid-card-composer"]')?.getBoundingClientRect();
                    return JSON.stringify({ box, stage: document.querySelector(".grid-stage").getBoundingClientRect(), active: document.activeElement?.tagName, viewport: [visualViewport.height, innerHeight], camera: document.querySelector(".grid-world").style.transform });
                `),
            );
            throw error;
        });
    await page.setViewport(VIEWPORTS.mobile);
    await click(`[data-card="s${lead}"] [data-part="grid-card-send"]`);
    await see(
        `return JSON.stringify([...document.querySelectorAll('[data-card="s${lead}"] [data-part="grid-msg-user"]')].some((each) => each.textContent.includes("one more thing")))`,
        "what was sent, in the card",
        20_000,
    );
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"] [data-part="grid-card-composer"] textarea').value === "")`, "the box emptied");
    await until(() => !app.isBusy(lead), "answered", 20_000);

    // A finger up and down in a conversation scrolls it, not the grid.
    const before = await camera();
    const talk = await inPage<{ x: number; y: number }>(`const box = document.querySelector('[data-card="s${lead}"] [data-part="grid-talk"]').getBoundingClientRect(); return JSON.stringify({ x: box.left + box.width / 2, y: box.top + box.height / 2 });`);

    await touch("touchStart", [talk]);
    for (let step = 1; step <= 5; step++) {
        await touch("touchMove", [{ x: talk.x, y: talk.y - step * 12 }]);
    }
    await touch("touchEnd", []);
    assert.deepEqual(await camera(), before, "the grid stayed");

    // Collapsed, a card is the compact card: the job, not the words.
    await click(`[data-card="s${lead}"] [data-part="grid-card-collapse"]`);
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]').classList.contains("collapsed") && document.querySelector('[data-card="s${lead}"]').offsetHeight === 140)`, "collapsed");
    await click(`[data-card="s${lead}"] [data-part="grid-card-collapse"]`);
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]').classList.contains("open"))`, "open again");
    // A grid at rest keeps the app's clock quiet: no face that is ready or asleep moves.
    assert.equal(await inPage<number>(`return JSON.stringify(window.piTicker().inView.filter((name) => name.startsWith("grid:")).length)`), 0);
});

test("a card's menu takes it off the grid, with an Undo; its subagents fold behind it; the search flies to a card; a tidy", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await openGrid();

    // Folded behind the lead, the scout's cell goes, and its count stays on the head's fold button.
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"] [data-part="grid-fold"]') !== null)`, "its fold button").catch(async (error: unknown) => {
        console.log("fold:", await inPage<string>(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]')?.outerHTML.slice(0, 900))`));
        throw error;
    });
    await click(`[data-card="s${lead}"] [data-part="grid-fold"]`);
    await see(`return JSON.stringify(document.querySelector('[data-card^="c"]') === null)`, "folded");
    await click(`[data-card="s${lead}"] [data-part="grid-fold"]`);
    await see(`return JSON.stringify(document.querySelector('[data-card^="c"]') !== null)`, "shown again");

    // A row of the cell opens the subagent's menu.
    await click(`[data-card="c${lead}"] [data-part="grid-cell-row"]`);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-menu"]')?.getAttribute("aria-label") === "scout")`, "the scout's menu");
    // A press on the grid closes it (Escape would close the page, as everywhere in the app).
    await page.evaluate(`
        const stage = document.querySelector(".grid-stage");
        for (const type of ["pointerdown", "pointerup"]) stage.dispatchEvent(new PointerEvent(type, { pointerId: 77, pointerType: "mouse", button: 0, bubbles: true }));
        return "true";
    `);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-menu"]') === null)`, "the menu closed");

    // Taken off by its menu: the session stays, Undo puts it back where it stood.
    const was = (spotsNow()).loose![`s${helper}`]!;

    await click(`[data-card="s${helper}"] [data-part="grid-card-more"]`);
    await click('[data-part="grid-remove"]');
    // It asks first (PP-702), Cancel the default: what goes is named.
    await see(`return JSON.stringify(document.activeElement === document.querySelector('[data-part="grid-confirm-cancel"]'))`, "Cancel has the focus");
    await click('[data-part="grid-confirm-yes"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]') === null)`, "off the grid");
    await until(async () => (spotsNow()).loose?.[`s${helper}`] === undefined, "off on the server");
    assert.ok(app.sessionMeta(helper as unknown as ConversationId) !== undefined, "the session stays");
    await click('[data-part="grid-undo"]');
    await until(async () => JSON.stringify((spotsNow()).loose?.[`s${helper}`]) === JSON.stringify(was), "back where it stood");

    // The search: / opens it, Enter flies to the card.
    await page.evaluate(`document.querySelector(".grid-stage").focus(); return "true";`);
    await page.input([{ type: "key", key: "/" }]);
    await see(`return JSON.stringify(document.activeElement === document.querySelector('[data-part="grid-find"] input'))`, "the search, ready to type in");
    await page.input([{ type: "text", text: "Helper" }]);
    await see(
        `return JSON.stringify(document.querySelector('[data-part="grid-find"] input').value === "Helper" && document.activeElement === document.querySelector('[data-part="grid-find"] input'))`,
        "typed in the search",
    ).catch(async (error: unknown) => {
        console.log("search:", await inPage<unknown>(`const input = document.querySelector('[data-part="grid-find"] input'); return JSON.stringify({ value: input?.value, active: document.activeElement?.outerHTML.slice(0, 120) });`));
        throw error;
    });
    await page.input([{ type: "key", key: "Enter" }]);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-find"]') === null)`, "the search closes");
    await pause(700);
    const middle = await middleOf(`s${helper}`);
    const stage = await clearMiddle();

    assert.ok(Math.abs(middle.x - stage.x) < 2 && Math.abs(middle.y - stage.y) < 2, JSON.stringify({ middle, stage }));

    // A tidy lays the grid out anew, with an Undo.
    await click('[data-part="grid-tidy"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"]')?.textContent.includes("Tidied up the grid") === true)`, "tidied");
});

test("a change of Pi's glides the cards there and says so with Undo; Undo glides them back (PP-705)", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await openGrid();
    await showAll();

    const was = spotsNow().loose![`s${helper}`]!;
    const glides = () => inPage<number>(`return JSON.stringify(window.piGridWork().glide ?? 0)`);
    const before = await glides();
    const pi = await newSession(app);

    // Pi moves the helper's card below the lead's, through grid_place.
    await app.commands.submit(pi, owner(app), {
        text: `grid tool ${JSON.stringify({ tool: "grid_place", args: { place: "loose", cards: [{ card: `s${helper}`, beside: `s${lead}`, side: "below" }] } })}`,
        requestId: "pi-moves-helper",
    });
    await until(async () => JSON.stringify(spotsNow().loose?.[`s${helper}`]) !== JSON.stringify(was), "moved on the server", 20_000);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"]')?.textContent.includes("placed 1 card on the grid") === true)`, "Pi's toast");
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"] [data-part="grid-undo"]') !== null)`, "with Undo");
    assert.ok((await glides()) > before, "the card glided there");

    const moved = spotsNow().loose![`s${helper}`]!;
    const lead0 = spotsNow().loose![`s${lead}`]!;

    assert.equal(moved.x, lead0.x, "below the lead, its left edge on the lead's");
    assert.ok(moved.y >= lead0.y + 500, JSON.stringify({ moved, lead0 }));

    // Undo on the toast: back where it stood, gliding again; the change is gone from what Pi may take back.
    const glided = await glides();

    await click('[data-part="grid-toast"] [data-part="grid-undo"]');
    await until(async () => JSON.stringify(spotsNow().loose?.[`s${helper}`]) === JSON.stringify(was), "back where it stood", 20_000);
    await see(`return JSON.stringify(window.piGridWork().glide > ${glided})`, "glided back");
    assert.deepEqual(((app.dataFor("grid").get(owner(app).id, "pi-changes") ?? { items: [] }) as { items: unknown[] }).items, []);
});

test("a finger pans, two pinch about their middle, a held finger drags a card and it is kept, a tap opens it over the whole screen and its bar opens its session", real, async () => {
    await page.setViewport(VIEWPORTS.mobile);
    await openGrid();

    const before = await camera();

    // A pan, from a card even: the finger moves before it held long enough.
    const from = await middleOf(`s${lead}`);

    await touch("touchStart", [from]);
    for (let step = 1; step <= 6; step++) {
        await touch("touchMove", [{ x: from.x - step * 10, y: from.y + step * 8 }]);
    }
    await touch("touchEnd", []);
    const panned = await camera();

    assert.ok(Math.abs(panned.x - (before.x + 60 / before.zoom)) < 1.5, JSON.stringify({ before, panned }));
    assert.ok(Math.abs(panned.y - (before.y - 48 / before.zoom)) < 1.5);
    assert.ok(await inPage<boolean>(`return JSON.stringify(location.search === "" && document.querySelector('[data-part="grid-page"]') !== null)`), "a pan opens nothing");

    // A pinch: twice as far apart, twice the zoom, about their middle.
    await touch("touchStart", [{ x: 150, y: 500 }]);
    await touch("touchStart", [{ x: 150, y: 500 }, { x: 250, y: 500 }]);
    await touch("touchMove", [{ x: 125, y: 500 }, { x: 275, y: 500 }]);
    await touch("touchMove", [{ x: 100, y: 500 }, { x: 300, y: 500 }]);
    await touch("touchEnd", []);
    const pinched = await camera();

    assert.ok(Math.abs(pinched.zoom - Math.min(2, panned.zoom * 2)) < 0.02, JSON.stringify({ panned, pinched }));

    // Held still on the helper's card, then dragged 100 pixels to the right: kept where it was let go.
    await showAll();
    const zoom = (await camera()).zoom;
    const was = (spotsNow()).loose?.[`s${helper}`];
    const held = await middleOf(`s${helper}`);

    assert.ok(was !== undefined, "new cards' places are kept as they first show");
    await touch("touchStart", [held]);
    await pause(650);
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]').classList.contains("lifted"))`, "the card lifted").catch(async (error: unknown) => {
        console.log(
            "lift:",
            JSON.stringify(held),
            await inPage<unknown>(`const at = document.elementFromPoint(${held.x}, ${held.y}); return JSON.stringify({ at: at?.outerHTML.slice(0, 160), card: document.querySelector('[data-card="s${helper}"]').getBoundingClientRect() });`),
        );
        throw error;
    });
    for (let step = 1; step <= 5; step++) {
        await touch("touchMove", [{ x: held.x + step * 20, y: held.y }]);
        await pause(20);
    }
    await touch("touchEnd", []);
    await until(async () => (spotsNow()).loose?.[`s${helper}`]?.x !== was!.x, "kept on the server");
    const now = (spotsNow()).loose![`s${helper}`]!;

    assert.ok(Math.abs(now.x - was!.x - 100 / zoom) <= 10 + 1e-9, JSON.stringify({ was, now, zoom }));
    assert.equal(now.x % 20, 0, "on the grid's lines");
    assert.equal(now.y, was!.y);

    // On a phone a tap opens a card over the whole screen, even one too small to read, and the map stays where it is
    // (PP-740, `test/grid-inside-ui.test.ts`); Open the session in its bar opens its session in the app.
    await showAll();
    await pause(700);
    const still = await camera();

    await page.tap(await middleOf(`s${lead}`));
    await see(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent === ${JSON.stringify(app.sessions(owner(app)).find((each) => each.id === lead)?.title ?? "")})`, "its card over the whole screen");
    assert.deepEqual(await camera(), still, "the map where it was");
    await pause(400);
    await click('[data-part="grid-inside-open"]');
    await see(`return JSON.stringify(location.pathname.endsWith("/s/${lead}"))`, "the session opened");
});

test("a mouse drags a card at once and pans from the background; its wheel pans, and zooms with Ctrl", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await openGrid();
    await showAll();

    const start = await camera();
    const stage = await inPage<{ x: number; y: number }>(`const box = document.querySelector(".grid-stage").getBoundingClientRect(); return JSON.stringify({ x: box.left + box.width / 2, y: box.top + box.height / 2 });`);

    await page.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: stage.x, y: stage.y, deltaX: 0, deltaY: 100 });
    await pause(100);
    const wheeled = await camera();

    assert.ok(Math.abs(wheeled.y - (start.y + 100 / start.zoom)) < 1, JSON.stringify({ start, wheeled }));
    await page.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: stage.x, y: stage.y, deltaX: 0, deltaY: -50, modifiers: 2 });
    await pause(100);
    const zoomed = await camera();

    assert.ok(Math.abs(zoomed.zoom - Math.min(2, wheeled.zoom * Math.exp(0.5))) < 0.01, JSON.stringify({ wheeled, zoomed }));

    // A card dragged by the mouse moves with it at once, and stays.
    await showAll();
    const zoom = (await camera()).zoom;
    const was = (spotsNow()).loose![`s${lead}`]!;
    const at = await gripOf(`s${lead}`);

    await page.input([
        { type: "mouse", action: "move", x: at.x, y: at.y },
        { type: "mouse", action: "down", x: at.x, y: at.y },
        { type: "mouse", action: "move", x: at.x, y: at.y + 30, pressed: true },
        { type: "mouse", action: "move", x: at.x, y: at.y + 80, pressed: true },
        { type: "mouse", action: "up", x: at.x, y: at.y + 80 },
    ]);
    await until(async () => (spotsNow()).loose?.[`s${lead}`]?.y !== was.y, "kept on the server");
    assert.ok(Math.abs((spotsNow()).loose![`s${lead}`]!.y - was.y - 80 / zoom) <= 10 + 1e-9);
    assert.ok(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-part="grid-page"]') !== null)`), "a drag opens nothing");
});

test("far out the cards show their glance; faces off screen stop; reduced motion stops them all; a message passing glows", real, async () => {
    await page.setViewport(VIEWPORTS.mobile);
    await openGrid();
    // Every card in sight, then a step out: far out, but not so far that a card is its colour alone (PP-739, at 10 %,
    // the least zoom, an open card is under 46 px wide on the screen).
    await showAll();

    for (let step = 0; step < 8 && (await camera()).zoom >= 0.4; step++) {
        await page.evaluate(`document.querySelector('.grid-tools [aria-label="Zoom out"]').click(); return "true";`);
        await pause(50);
    }

    // Far out, as the view rests, a card holds its glance alone (PP-739: its near parts are not drawn at all).
    await see(`return JSON.stringify(document.querySelector(".grid-stage").hasAttribute("data-far") && document.querySelector('[data-card="s${lead}"]')?.dataset.sight === "name")`, "far out");
    assert.equal(await inPage<string>(`return JSON.stringify(getComputedStyle(document.querySelector('[data-card="s${lead}"] .grid-card-far')).display)`), "flex");
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-card="s${lead}"] .grid-card-near') === null)`), true);

    // What moves goes on the app's clock: a face that calls hops by its variable, only in view, and not with reduced
    // motion; no CSS animation loops.
    await showAll();
    await page.evaluate(`
        const face = [...document.querySelectorAll('[data-card="s${lead}"] .grid-kuro')].find((each) => each.getClientRects().length > 0);
        face.className = "grid-kuro mood-calls";
        face.id = "calling-face";
        return "true";
    `);
    await see(`return JSON.stringify(window.piTicker().inView.includes("grid:.grid-kuro.mood-calls:not([data-still])") && window.piTicker().rate > 0)`, "the clock beats for it");
    await see(`return JSON.stringify(document.getElementById("calling-face").style.getPropertyValue("--grid-hop") !== "")`, "its hop on the clock");
    assert.equal(await inPage<number>(`return JSON.stringify(document.getAnimations().filter((each) => each.effect?.getTiming().iterations === Infinity).length)`), 0, "nothing loops in CSS");
    await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
    await see(`return JSON.stringify(document.getElementById("calling-face").style.getPropertyValue("--grid-hop") === "")`, "still with reduced motion");
    await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });

    // A message from the lead to the helper travels their line.
    await page.evaluate(`
        window.__glows = 0;
        new MutationObserver((changes) => { for (const change of changes) for (const node of change.addedNodes) window.__glows += node.getAttribute?.("class")?.startsWith("grid-pulse") ? 1 : 0; }).observe(document.querySelector(".grid-pulses"), { childList: true });
        return "true";
    `);
    app.sessionFeed.sent(Number(lead), helper);
    await see(`return JSON.stringify(window.__glows > 0 && document.querySelector('[data-line="started:s${helper}:s${lead}"]').classList.contains("passing"))`, "the glow");
});

test("See on the grid, in a session's menu, opens the grid it is on and flies to its card", real, async () => {
    await page.setViewport(VIEWPORTS.mobile);
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "project:ZZ"); return "true";`);
    await page.navigate(`${base}/s/${helper}`);
    await see(`return JSON.stringify(document.querySelector(".composer textarea") !== null)`, "the session");
    await page.evaluate(`(await import("/store.js")).openSheet({ type: "menu" }); return "true";`);
    await see(`return JSON.stringify([...document.querySelectorAll('[data-part="extension-session-item"]')].some((each) => each.textContent.includes("See on the grid")))`, "the menu's row");
    await page.evaluate(`[...document.querySelectorAll('[data-part="extension-session-item"]')].find((each) => each.textContent.includes("See on the grid")).click(); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]') !== null)`, "its grid, not the one shown last");
    await pause(800);
    const middle = await middleOf(`s${helper}`);
    const stage = await clearMiddle();

    assert.ok(Math.abs(middle.x - stage.x) < 2 && Math.abs(middle.y - stage.y) < 2, JSON.stringify({ middle, stage }));
});

/** What of the controls over the grid (its chips on top, a list open) spills past the screen, and their buttons smaller than a thumb's 40. */
const overlays = () =>
    inPage<{ out: string[]; small: string[] }>(`
        const each = [...document.querySelectorAll(".grid-top *, .grid-panel *")].filter((node) => node.getClientRects().length > 0);
        const out = each.filter((node) => { const box = node.getBoundingClientRect(); return box.left < -0.5 || box.right > innerWidth + 0.5 || box.top < -0.5 || box.bottom > innerHeight + 0.5; }).map((node) => node.className || node.tagName);
        // Half a pixel short is a pixel's rounding at a wide screen's scale, not a smaller button.
        const small = each.filter((node) => node.tagName === "BUTTON").filter((node) => { const box = node.getBoundingClientRect(); return box.width < 39.5 || box.height < 39.5; }).map((node) => \`\${node.dataset.part || node.className} \${node.getBoundingClientRect().width}x\${node.getBoundingClientRect().height}\`);
        return JSON.stringify({ out, small });
    `);

test("a session started from a card joins by it; a card's +N linked puts the rest by it; a card hides and shows, faded on a switch; nothing spills (PP-718)", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await openGrid();
    await showAll();

    // Started from the lead while the grid shows: it joins by the lead, with its line, and a toast with Undo.
    const extra = (await app.sessionControl.startLinked(lead, { cwd: work, message: "join in", key: "extra", title: "Extra" })).id;

    await see(`return JSON.stringify(document.querySelector('[data-card="s${extra}"]') !== null)`, "the new session's card", 20_000);
    await see(`return JSON.stringify(document.querySelector('[data-line="started:s${extra}:s${lead}"]') !== null)`, "its line");
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"]')?.textContent.includes("joined the grid") === true)`, "its toast");
    await click('[data-part="grid-toast"] [data-part="grid-undo"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${extra}"]') === null)`, "off again");
    await until(() => spotsNow().loose?.[`s${extra}`] === undefined, "off on the server");

    // Off the grid, the lead's card counts it: the number in its glance, "+1" on its head near; a press lists it.
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"] .grid-card-glance .grid-linked-count')?.textContent === "+1")`, "+1 in its glance");
    await page.evaluate(`document.querySelector(".grid-stage").focus(); return "true";`);
    await page.input([{ type: "key", key: "0" }]);
    // Once the zoom is drawn (a frame later on a slow machine): measured before, the chip was at the zoom it came from.
    await see(
        `return JSON.stringify(document.querySelector(".grid-world").style.transform.startsWith("scale(1)") && document.querySelector('[data-card="s${lead}"] [data-part="grid-linked"]')?.getClientRects().length > 0)`,
        "its chip at 100 %",
    );
    await pause(100);
    const chip = await inPage<{ w: number; h: number; text: string }>(
        `const box = document.querySelector('[data-card="s${lead}"] [data-part="grid-linked"]'); return JSON.stringify({ w: box.getBoundingClientRect().width, h: box.getBoundingClientRect().height, text: box.textContent.trim() });`,
    );
    // Its size on screen at 100 %: as drawn, over the zoom it is drawn at.
    const { zoom } = await camera();

    assert.equal(chip.text, "+1");
    // Half a pixel short is the zoom's rounding, not a smaller button.
    assert.ok(chip.w / zoom >= 39.5 && chip.h / zoom >= 39.5, `a thumb's at 100 %: ${JSON.stringify({ ...chip, zoom })}`);
    await click(`[data-card="s${lead}"] [data-part="grid-linked"]`);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-linked-panel"] [data-session="${extra}"]')?.textContent.includes("it started") === true)`, "the list, why it is linked");
    await click('[data-part="grid-linked-put"]');
    await see(`return JSON.stringify(document.querySelector('[data-line="started:s${extra}:s${lead}"]') !== null)`, "put by it, with its line");
    await until(() => spotsNow().loose?.[`s${extra}`] !== undefined, "kept on the server");
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"] [data-part="grid-linked"]') === null)`, "no chip with none left off");

    // Hidden from its menu: its card and its lines go, its place stays; the chip on top counts it.
    const hidden = () => (app.dataFor("grid").get(owner(app).id, "hidden") ?? {}) as Record<string, string[]>;
    const hide = async () => {
        await click(`[data-card="s${helper}"] [data-part="grid-card-more"]`);
        await click('[data-part="grid-hide"]');
        await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]') === null && document.querySelector('[data-line*="s${helper}"]') === null)`, "hidden, its lines with it");
        await until(() => hidden().loose?.includes(`s${helper}`) === true, "kept hidden on the server");
    };

    await hide();
    assert.ok(spotsNow().loose?.[`s${helper}`] !== undefined, "still on the grid");
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-hidden"]')?.textContent.includes("1") === true)`, "the hidden chip");

    // More › Show hidden cards: faded where it stands; off again, gone.
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-show-hidden"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]')?.classList.contains("faded") === true)`, "faded");
    await click('[data-part="grid-tool-more"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-show-hidden"]')?.getAttribute("aria-checked") === "true")`, "the switch on");
    await click('[data-part="grid-show-hidden"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]') === null)`, "not shown again");

    // The chip's list, at each width: nothing spills, every button a thumb's; Show brings it back where it stood.
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop, { width: 1920, height: 1080, scale: 1, mobile: false }]) {
        await page.setViewport(viewport);
        await showGrid();
        await see(`return JSON.stringify(document.querySelector('[data-part="grid-hidden"]') !== null)`, "the hidden chip", 20_000);
        await click('[data-part="grid-hidden"]');
        await see(`return JSON.stringify(document.querySelector('[data-part="grid-hidden-panel"] [data-card="s${helper}"]') !== null)`, "its list");
        // Once the page has settled from its load (the app's own way in).
        await pause(500);
        assert.deepEqual(await overlays(), { out: [], small: [] }, `at ${viewport.width}`);
        assert.deepEqual(await outside(), [], `at ${viewport.width}`);

        if (shots !== undefined) {
            mkdirSync(shots, { recursive: true });
            writeFileSync(join(shots, `grid-hidden-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }

        await click('[data-part="grid-hidden-panel"] .grid-panel-head button');
    }

    const was = spotsNow().loose![`s${helper}`];

    await click('[data-part="grid-hidden"]');
    await click('[data-part="grid-show-one"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]') !== null && document.querySelector('[data-part="grid-hidden"]') === null)`, "shown again");
    await until(() => hidden().loose === undefined, "shown on the server");
    assert.deepEqual(spotsNow().loose?.[`s${helper}`], was, "where it stood");

    // The extra session leaves, so the grid is as the tests after it know it (else it hangs from the lead with the helper,
    // which makes the lead the main card by itself: PP-719's test after it, "no main card"). Brought near first, where its
    // menu is: after the 1920 px view above it held none on a slow runner (PP-739; PP-751: CPU 4, no menu button in 10 s).
    await showAll();
    await nearByMouse(`s${extra}`);
    await click(`[data-card="s${extra}"] [data-part="grid-card-more"]`);
    await click('[data-part="grid-remove"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-confirm-yes"]')?.disabled === false)`, "what goes, named");
    await click('[data-part="grid-confirm-yes"]');
    await until(() => spotsNow().loose?.[`s${extra}`] === undefined, "the extra off the grid");
});

/**
 * PP-719's look and bulk hiding, run last (registered at the end of the file): the frame times of the 60 cards are
 * measured after the same tests as before it. Run before them, its half minute of work left a slow machine's frames
 * longer (Build APK #660; on 2 cores, p95 33 ms with it stopped after its far look or split in halves, 50 ms whole).
 * So it finds the 60 cards on the grid too, two thirds of them finished.
 */
const mainCardAndBulkHide = async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await openGrid();
    await showAll();

    const settings = () => (app.dataFor("grid").get(owner(app).id, "settings") ?? {}) as Record<string, { main?: string; dim?: boolean }>;
    const hidden = () => ((app.dataFor("grid").get(owner(app).id, "hidden") ?? {}) as Record<string, string[]>).loose ?? [];
    const widthOf = (card: string) => inPage<number>(`return JSON.stringify(document.querySelector('[data-card="${card}"]').getBoundingClientRect().width)`);
    /** A finger's tap on a card, as the stage hears it. */
    const tap = (card: string) =>
        page.evaluate(`
            const card = document.querySelector('[data-card="${card}"]');
            const box = card.getBoundingClientRect();
            const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height - 12, pointerId: 71, pointerType: "touch", bubbles: true, cancelable: true };
            card.dispatchEvent(new PointerEvent("pointerdown", at));
            card.dispatchEvent(new PointerEvent("pointerup", at));
            return "true";
        `);

    /** A card brought near with a tap, as a person does to read it: far out it holds no menu (PP-739). */
    const near = async (card: string) => {
        await tap(card);
        await see(`return JSON.stringify(document.querySelector('[data-card="${card}"]')?.dataset.sight === "near")`, `${card} near`);
        await pause(300);
    };

    // Made main from its menu: larger, in an accent ring, with its badge; kept for the person.
    await near(`s${lead}`);
    await click(`[data-card="s${lead}"] [data-part="grid-card-more"]`);
    await click('[data-part="grid-main"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]')?.classList.contains("hub") === true && document.querySelector('[data-card="s${lead}"] [data-part="grid-hub"]') !== null)`, "the main card");
    await until(() => settings().loose?.main === `s${lead}`, "kept on the server");
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"]')?.textContent.includes("is the main card") === true)`, "its toast, with Tidy up");
    await page.evaluate(`document.querySelector(".grid-stage").focus(); return "true";`);

    // Every card open, as a wide screen has them at first (C turns them all one way).
    if (await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]').classList.contains("collapsed"))`)) {
        await page.input([{ type: "key", key: "c" }]);
    }

    await page.input([{ type: "key", key: "0" }]);
    await pause(300);

    const ratio = (await widthOf(`s${lead}`)) / (await widthOf(`s${helper}`));

    assert.ok(Math.abs(ratio - 1.5) < 0.02, `half as large again at 100 %: ${ratio}`);

    // Far out (16 %, ten steps from 100 %; at 10 %, the least, a card is its colour alone, PP-739): its badge still reads,
    // and every card says its short ref, the main card's larger.
    for (let step = 0; step < 10; step++) {
        await page.input([{ type: "key", key: "-" }]);
    }

    // Every press drawn (a slow machine paints the last ones a frame or two later), far out, and as it rests each card
    // there says its name.
    await see(
        `return JSON.stringify(document.querySelector(".grid-zoom-words").textContent === "16%" && document.querySelector(".grid-stage").hasAttribute("data-far") && ['s${lead}', 's${helper}'].every((id) => document.querySelector('[data-card="' + id + '"]')?.dataset.sight === "name"))`,
        "far out at 16 %",
    );

    const far = await inPage<{ badge: number; hubRef: number; ref: number; text: string; zoom: string }>(`
        const height = (selector) => document.querySelector(selector).getBoundingClientRect().height;
        return JSON.stringify({
            badge: height('[data-card="s${lead}"] [data-part="grid-hub"]'),
            hubRef: height('[data-card="s${lead}"] [data-part="grid-far-ref"]'),
            ref: height('[data-card="s${helper}"] [data-part="grid-far-ref"]'),
            text: document.querySelector('[data-card="s${helper}"] [data-part="grid-far-ref"]').textContent,
            zoom: document.querySelector(".grid-zoom-words").textContent,
        });
    `);

    assert.equal(far.zoom, "16%");
    assert.equal(far.text, `#${helper}`, "a title with no ticket's ref: its number");
    assert.ok(far.badge >= 12, `the badge reads at 16 %: ${JSON.stringify(far)}`);
    assert.ok(far.ref >= 10 && far.hubRef > far.ref * 1.4, `refs read, the main card's larger: ${JSON.stringify(far)}`);
    await showAll();

    // Settled, a card steps back, its line with it; the main card never does. A switch of the grid's turns it off.
    await app.commands.updateSession(helper as unknown as ConversationId, owner(app), { settled: true });
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]')?.classList.contains("finished") === true)`, "stepped back");
    // By colour, not a filter or an opacity (Build APK #660): its title muted beside the main card's, each read near
    // (far out a card holds no title, PP-739).
    const colorOf = async (id: string) => {
        await showAll();
        await near(id);
        return inPage<string>(`return JSON.stringify(getComputedStyle(document.querySelector('[data-card="${id}"] .grid-card-title')).color)`);
    };
    const look = {
        ...(await inPage<{ filter: string; opacity: string }>(`
            const card = document.querySelector('[data-card="s${helper}"]');
            return JSON.stringify({ filter: getComputedStyle(card).filter, opacity: getComputedStyle(card).opacity });
        `)),
        title: await colorOf(`s${helper}`),
        hub: await colorOf(`s${lead}`),
    };
    await showAll();

    assert.deepEqual({ filter: look.filter, opacity: look.opacity }, { filter: "none", opacity: "1" });
    assert.notEqual(look.title, look.hub, `its title muted: ${JSON.stringify(look)}`);
    await see(`return JSON.stringify(document.querySelector('[data-line="started:s${helper}:s${lead}"]')?.classList.contains("dim") === true)`, "its line too");
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-dim-setting"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]')?.classList.contains("finished") === false)`, "full strength with it off");
    await until(() => settings().loose?.dim === false, "kept for the grid");
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-dim-setting"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]')?.classList.contains("finished") === true)`, "back with it on");

    // More › Hide finished sessions: every finished card but the main one, named by count, with Undo.
    await app.commands.updateSession(lead, owner(app), { settled: true });
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-hide-finished"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]') === null && document.querySelector('[data-card="s${lead}"]') !== null)`, "the finished one hidden, the main one kept");
    await until(() => hidden().includes(`s${helper}`) && !hidden().includes(`s${lead}`), "kept hidden, the main one not");
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"]')?.textContent.includes("Hid ${hidden().length} finished session") === true)`, "its count said");
    await click('[data-part="grid-toast"] [data-part="grid-undo"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${helper}"]') !== null)`, "shown again");
    await until(() => hidden().length === 0, "shown on the server");

    // Pick several: a tap picks a card, the bar counts them, Hide hides them all, Undo shows them again.
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-pick-menu"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-pick"]') !== null)`, "the bar");
    await tap(`s${lead}`);
    await tap(`s${helper}`);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-pick-count"]')?.textContent === "2 picked" && document.querySelectorAll(".grid-card.picked").length === 2)`, "two picked");
    await tap(`s${helper}`);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-pick-count"]')?.textContent === "1 picked")`, "a second tap lets it go");

    // Nothing of the bar spills, at each width, and every button is a thumb's.
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop, { width: 1920, height: 1080, scale: 1, mobile: false }]) {
        await page.setViewport(viewport);
        await pause(400);

        const measure = () =>
            inPage<{ out: string[]; small: string[] }>(`
                const each = [...document.querySelectorAll('[data-part="grid-pick"], [data-part="grid-pick"] *')].filter((node) => node.getClientRects().length > 0);
                const out = each.filter((node) => { const box = node.getBoundingClientRect(); return box.left < -0.5 || box.right > innerWidth + 0.5; }).map((node) => node.className || node.tagName);
                const small = each.filter((node) => node.tagName === "BUTTON").filter((node) => { const box = node.getBoundingClientRect(); return box.width < 39.5 || box.height < 39.5; }).map((node) => node.dataset.part + " " + node.getBoundingClientRect().height);
                return JSON.stringify({ out, small });
            `);
        // Measured once the bar is laid out for the new width: on a slow runner the page takes longer than the pause
        // (PP-751, CPU 4: every button 38.9 px high at 1280 400 ms after the width changed, a thumb's once at rest).
        let bar = await measure();

        await until(async () => {
            bar = await measure();

            return bar.out.length === 0 && bar.small.length === 0;
        }, `the bar laid out at ${viewport.width}`).catch(() => {});
        assert.deepEqual(bar, { out: [], small: [] }, `at ${viewport.width}`);
        assert.deepEqual(await outside(), [], `at ${viewport.width}`);

        if (shots !== undefined) {
            mkdirSync(shots, { recursive: true });
            writeFileSync(join(shots, `grid-pick-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }
    }

    await page.setViewport(VIEWPORTS.desktop);
    await pause(400);

    // A drag from the empty grid boxes every card under it.
    await page.evaluate(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const fire = (type, x, y) => stage.dispatchEvent(new PointerEvent(type, { pointerId: 72, pointerType: "touch", clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        fire("pointerdown", 4, 4);
        fire("pointermove", 40, 40);
        fire("pointermove", box.width - 4, box.height - 4);
        fire("pointerup", box.width - 4, box.height - 4);
        return "true";
    `);
    await see(
        `return JSON.stringify(document.querySelector('[data-card="s${lead}"]').classList.contains("picked") && document.querySelector('[data-card="s${helper}"]').classList.contains("picked") && document.querySelector(".grid-pick-box").style.display === "none")`,
        "both boxed, with the cards beside them",
    );
    const boxed = await inPage<number>(`return JSON.stringify(document.querySelectorAll(".grid-card.picked").length)`);

    await click('[data-part="grid-pick-hide"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]') === null && document.querySelector('[data-card="s${helper}"]') === null && document.querySelector('[data-part="grid-pick"]') === null)`, "both hidden, the bar gone");
    await until(() => hidden().length === boxed, `the ${boxed} boxed kept hidden`);
    await click('[data-part="grid-toast"] [data-part="grid-undo"]');
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]') !== null && document.querySelector('[data-card="s${helper}"]') !== null)`, "both shown again");
    await until(() => hidden().length === 0, "shown on the server");

    // As the tests after it know the grid: no main card made, nothing settled.
    await showAll();
    await near(`s${lead}`);
    await click(`[data-card="s${lead}"] [data-part="grid-card-more"]`);
    await click('[data-part="grid-main-off"]');
    await until(() => settings().loose?.main === undefined, "the grid chooses again");
    await see(`return JSON.stringify(document.querySelector('[data-card="s${lead}"]')?.classList.contains("hub") === false)`, "no main card");
    await app.commands.updateSession(lead, owner(app), { settled: false });
    await app.commands.updateSession(helper as unknown as ConversationId, owner(app), { settled: false });
};

test("nothing spills at 390, 1280 and 1920 pixels; pictures of each when asked", real, async () => {
    if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });
    }

    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop, { width: 1920, height: 1080, scale: 1, mobile: false }]) {
        await page.setViewport(viewport);
        await openGrid();
        await showAll();
        assert.deepEqual(await outside(), [], `at ${viewport.width}`);

        if (shots !== undefined) {
            writeFileSync(join(shots, `grid-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }
    }
});

// Frame times gate only off GitHub's runners (`FRAME_GATE`, PP-721): there they are reported, and the next test's work
// counters gate the build.
test("60 cards: a pan and a zoom keep their frames short, measured in the page", real, async (t) => {
    const cards: { id: string; x: number; y: number }[] = [];

    for (let index = 0; index < 60; index++) {
        const { id } = await app.commands.createSession(owner(app), { cwd: work, title: `Card ${index + 1}` });

        cards.push({ id: `s${id}`, x: 1000 + (index % 8) * 460, y: Math.floor(index / 8) * 560 });

        // A third of them have a conversation, as large cards show it (PP-712).
        if (index % 3 === 0) {
            await app.commands.submit(id, owner(app), { text: `card ${index + 1}, say something`, requestId: `card-${index}` });
        }
    }

    await until(() => cards.every(({ id }) => !app.isBusy(Number(id.slice(1)) as unknown as ConversationId)), "answered", 30_000);

    // The rest are done, as most of a grid is (the owner's 18 of 23, PP-719): their cards step back while they pan.
    for (const [index, { id }] of cards.entries()) {
        if (index % 3 !== 0) {
            await app.commands.updateSession(Number(id.slice(1)) as unknown as ConversationId, owner(app), { settled: true });
        }
    }

    app.dataFor("grid").set(owner(app).id, "spots", { ...spotsNow(), loose: { ...spotsNow().loose, ...Object.fromEntries(cards.map(({ id, x, y }) => [id, { x, y }])) } });

    await page.setViewport(VIEWPORTS.mobile);
    await openGrid();
    await see(`return JSON.stringify(document.querySelectorAll("[data-card]").length >= 60)`, "60 cards", 20_000);
    // Near enough to read the cards: a part of them on screen, the rest off it.
    await showAll();
    for (let step = 0; step < 4; step++) {
        await page.evaluate(`document.querySelector('.grid-tools [aria-label="Zoom in"]').click(); return "true";`);
    }
    await pause(300);

    // No card, nor anything in one, has a filter, and none an opacity of its own (but a hidden card shown faded): each is
    // drawn on a surface of its own at every frame of a pan, too slow without a GPU (PP-719, Build APK #660). The finished
    // cards here (two thirds, settled above) step back by colour instead.
    const effects = await inPage<{ finished: number; filtered: string[]; faint: string[] }>(`
        const cards = [...document.querySelectorAll(".grid-world > [data-card]")];
        const named = (node) => (node.closest("[data-card]")?.dataset.card ?? "") + " " + (node.className.baseVal ?? node.className);
        return JSON.stringify({
            finished: cards.filter((card) => card.classList.contains("finished")).length,
            filtered: cards.flatMap((card) => [card, ...card.querySelectorAll("*")]).filter((node) => getComputedStyle(node).filter !== "none").map(named).slice(0, 5),
            faint: cards.filter((card) => !card.classList.contains("faded") && getComputedStyle(card).opacity !== "1").map(named).slice(0, 5),
        });
    `);

    assert.ok(effects.finished >= 30, `two thirds of them finished: ${effects.finished}`);
    assert.deepEqual({ filtered: effects.filtered, faint: effects.faint }, { filtered: [], faint: [] }, "no filter, no opacity of a card's own");

    // Two seconds of a finger circling (a pan), then two pinching in and out about the middle, a step each frame.
    const frames = await inPage<{ count: number; p50: number; p95: number; worst: number; cards: number; seen: number }>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const [cx, cy] = [box.width / 2, box.height / 2];
        const fire = (type, id, x, y) => stage.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        const times = [];
        const seen = [];
        const run = (frames, each) => new Promise((done) => {
            let frame = 0;
            let last = performance.now();
            const step = (now) => {
                times.push(now - last);
                last = now;
                each(++frame / frames);
                if (frame % 20 === 0) seen.push([...document.querySelectorAll("[data-card]")].filter((card) => { const r = card.getBoundingClientRect(); return r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom; }).length);
                if (frame < frames) requestAnimationFrame(step); else done();
            };
            requestAnimationFrame(step);
        });
        fire("pointerdown", 41, cx + 100, cy);
        await run(60, (t) => fire("pointermove", 41, cx + 100 * Math.cos(t * Math.PI * 2), cy + 100 * Math.sin(t * Math.PI * 2)));
        fire("pointerup", 41, cx + 100, cy);
        fire("pointerdown", 42, cx - 60, cy);
        fire("pointerdown", 43, cx + 60, cy);
        await run(60, (t) => {
            const apart = 60 * (1 + 0.3 * Math.sin(t * Math.PI * 2));
            fire("pointermove", 42, cx - apart, cy);
            fire("pointermove", 43, cx + apart, cy);
        });
        fire("pointerup", 42, cx, cy);
        fire("pointerup", 43, cx, cy);
        const sorted = times.filter((each, index) => index !== 0 && index !== 60).sort((a, b) => a - b);
        const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
        return JSON.stringify({
            count: sorted.length,
            p50: at(0.5),
            p95: at(0.95),
            worst: sorted.at(-1),
            cards: document.querySelectorAll("[data-card]").length,
            seen: Math.min(...seen),
        });
    `);

    console.log(`grid perf, ${frames.cards} cards (at least ${frames.seen} on screen): ${frames.count} frames, p50 ${frames.p50.toFixed(1)} ms, p95 ${frames.p95.toFixed(1)} ms, worst ${frames.worst.toFixed(1)} ms`);
    assert.ok(frames.cards >= 60);
    assert.ok(frames.seen > 0 && frames.seen < frames.cards, `some cards on screen, the rest off it and stopped: ${frames.seen}`);
    assertFrameTimes(t, `pan and pinch, ${frames.count} frames`, frames);

    // Near (PP-712): a card with its conversation fills the screen; a finger pans across the large cards around it, each
    // in sight showing its conversation, the rest not drawn with theirs.
    await click('[data-part="grid-find-open"]');
    await page.evaluate(`
        const input = document.querySelector('[data-part="grid-find"] input');
        input.value = "Card 10";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return "true";
    `);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-find"] .grid-find-title')?.textContent === "Card 10")`, "found");
    await click('[data-part="grid-find"] .grid-find-row');
    await see(`return JSON.stringify(document.querySelector('[data-card="${cards[9]!.id}"] [data-part="grid-talk"]') !== null)`, "near, its conversation", 10_000).catch(async (error: unknown) => {
        console.log(
            "near:",
            JSON.stringify(await camera()),
            await inPage<unknown>(
                `return JSON.stringify({ find: document.querySelector('[data-part="grid-find"] input')?.value, card: document.querySelector('[data-card="${cards[9]!.id}"]')?.className, box: document.querySelector('[data-card="${cards[9]!.id}"]')?.getBoundingClientRect(), talks: document.querySelectorAll('[data-part="grid-talk"]').length, mid: document.querySelector(".grid-stage").hasAttribute("data-mid") })`,
            ),
        );
        throw error;
    });
    const near = await inPage<{ count: number; p50: number; p95: number; worst: number; talks: number; most: number }>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const [cx, cy] = [box.width / 2, box.height / 2];
        const fire = (type, id, x, y) => stage.dispatchEvent(new PointerEvent(type, { pointerId: id, pointerType: "touch", clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        const times = [];
        let most = 0;
        // A point of the empty grid at the left, between the cards' rows: the finger goes down there.
        let y = 64;
        while (y < box.height - 64 && document.elementFromPoint(box.left + 20, box.top + y)?.closest("[data-card], .grid-top, .grid-tools, .grid-toolbar, .grid-toast") !== null) y += 8;
        await new Promise((done) => {
            let frame = 0;
            let last = performance.now();
            fire("pointerdown", 51, 20, y);
            const step = (now) => {
                times.push(now - last);
                last = now;
                frame += 1;
                // Across three cards and back, on the empty grid between their heads.
                const t = frame / 120;
                fire("pointermove", 51, 20 - 900 * Math.sin(t * Math.PI), y);
                most = Math.max(most, document.querySelectorAll('[data-part="grid-talk"]').length);
                if (frame < 120) requestAnimationFrame(step); else (fire("pointerup", 51, 20, y), done());
            };
            requestAnimationFrame(step);
        });
        const sorted = times.slice(1).sort((a, b) => a - b);
        const at = (share) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))];
        return JSON.stringify({ count: sorted.length, p50: at(0.5), p95: at(0.95), worst: sorted.at(-1), talks: document.querySelectorAll('[data-part="grid-talk"]').length, most });
    `);

    console.log(`grid perf near, large cards with their conversations (at most ${near.most} drawn at once): ${near.count} frames, p50 ${near.p50.toFixed(1)} ms, p95 ${near.p95.toFixed(1)} ms, worst ${near.worst.toFixed(1)} ms`);
    assert.ok(near.most >= 1 && near.most <= 12, `only those in sight show their conversation: ${near.most}`);
    assertFrameTimes(t, `near, ${near.count} frames`, near);
});

// PP-715, after Chord's cost guards: the work of one hop, counted in the page (`grid/work.js`), which does not depend on
// the machine as frame times do. Runs on the 60 cards the test above put on the grid.
test("60 cards, counted: a pan works out no box, face or card; one session's change one face; a new message only its items; near, a pan draws each conversation as it comes in sight", real, async () => {
    type Work = Record<string, number>;
    const work = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
    const since = (before: Work, after: Work) =>
        Object.fromEntries(Object.keys({ ...before, ...after }).flatMap((name) => ((after[name] ?? 0) === (before[name] ?? 0) ? [] : [[name, (after[name] ?? 0) - (before[name] ?? 0)]])));
    const idOf = (title: string) => app.sessions(owner(app)).find((item) => item.title === title)!.id;

    await page.setViewport(VIEWPORTS.mobile);
    await openGrid();
    await see(`return JSON.stringify(document.querySelectorAll("[data-card]").length >= 60)`, "60 cards", 20_000);
    await showAll();
    // The last lines of the cards in sight come in: then nothing changes.
    await pause(1500);

    // A finger pans for 30 frames: each frame moves the plane, and looks for the cards in sight once.
    const before = await work();
    const frames = await inPage<number>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const [cx, cy] = [box.width / 2, box.height / 2];
        const fire = (type, x, y) => stage.dispatchEvent(new PointerEvent(type, { pointerId: 61, pointerType: "touch", clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        let frame = 0;
        fire("pointerdown", cx, cy);
        await new Promise((done) => {
            const step = () => {
                frame += 1;
                fire("pointermove", cx + 80 * Math.sin((frame / 30) * Math.PI), cy + frame);
                if (frame < 30) requestAnimationFrame(step); else (fire("pointerup", cx, cy + frame), done());
            };
            requestAnimationFrame(step);
        });
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        return JSON.stringify(frame);
    `);
    const pan = since(before, await work());

    console.log(`grid work, a pan of ${frames} frames over ${await inPage<number>(`return JSON.stringify(document.querySelectorAll("[data-card]").length)`)} cards: ${JSON.stringify(pan)}`);

    assert.equal(pan.box ?? 0, 0, `a pan works out no card's box: ${JSON.stringify(pan)}`);
    assert.equal(pan.face ?? 0, 0, `nor a face: ${JSON.stringify(pan)}`);
    assert.equal(pan.card ?? 0, 0, `nor draws a card: ${JSON.stringify(pan)}`);
    assert.ok((pan.cull ?? 0) >= 1 && (pan.cull ?? 0) <= frames + 2, `it looks for the cards in sight at most once a frame: ${JSON.stringify(pan)}`);

    // One session's change: its face is worked out again, and only its card drawn.
    const renamed = idOf("Card 5");
    const texts = () => inPage<Record<string, string>>(`return JSON.stringify(Object.fromEntries([...document.querySelectorAll("[data-card]")].map((card) => [card.dataset.card, card.textContent])))`);
    const textsBefore = await texts();
    const beforeChange = await work();

    await app.commands.updateSession(renamed as unknown as ConversationId, owner(app), { title: "Card 5, renamed" });
    // Its card says it (out of sight it holds nothing but its name, PP-739).
    await see(`return JSON.stringify(document.querySelector('[data-card="s${renamed}"]')?.getAttribute("aria-label").includes("Card 5, renamed") === true)`, "the new title");
    await pause(300);
    const change = since(beforeChange, await work());

    console.log(`grid work, one session's change: ${JSON.stringify(change)}`);
    // A card whose time turned over to the next minute meanwhile ("2 min ago") is drawn again too.
    const textsAfter = await texts();
    const ticked = Object.keys(textsAfter).filter((card) => card !== `s${renamed}` && textsAfter[card] !== textsBefore[card]).length;

    assert.equal(change.face, 1, `one face worked out: ${JSON.stringify(change)}`);
    // Out of sight it is drawn with nothing on it (`card.plain`, PP-739), as are cards there whose time turned over.
    assert.ok((change.card ?? 0) + (change["card.plain"] ?? 0) >= 1 && (change.card ?? 0) <= 1 + ticked, `only that card drawn (and ${ticked} whose time turned over): ${JSON.stringify(change)}`);
    assert.ok((change.page ?? 0) <= 3, `the page drawn once or twice for it: ${JSON.stringify(change)}`);

    // Near a card with its conversation: a new message draws its own items, not those it had.
    await click('[data-part="grid-find-open"]');
    await page.evaluate(`
        const input = document.querySelector('[data-part="grid-find"] input');
        input.value = "Card 10";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return "true";
    `);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-find"] .grid-find-title')?.textContent === "Card 10")`, "found");
    await click('[data-part="grid-find"] .grid-find-row');
    const talker = idOf("Card 10");
    const shown = `document.querySelectorAll('[data-card="s${talker}"] [data-part="grid-talk"] :is([data-part="grid-msg-user"], [data-part="grid-msg-pi"])').length`;

    await see(`return JSON.stringify(${shown} === 2)`, "near, its conversation", 10_000);
    await pause(1500);
    const beforeTalk = await work();

    await app.commands.submit(talker as unknown as ConversationId, owner(app), { text: "card 10, once more", requestId: "card-10-again" });
    await see(`return JSON.stringify(${shown} === 4)`, "the new message and its answer in the card", 10_000);
    await until(() => !app.isBusy(talker as unknown as ConversationId), "answered");
    await pause(2500);
    const talk = since(beforeTalk, await work());

    console.log(`grid work, a new message in a card near: ${JSON.stringify(talk)}`);

    assert.ok((talk.talk ?? 0) >= 1, `its conversation drawn again: ${JSON.stringify(talk)}`);
    assert.ok((talk["talk.item"] ?? 0) >= 2 && (talk["talk.item"] ?? 0) <= 3, `only the new items drawn (the message, the answer): ${JSON.stringify(talk)}`);
    assert.equal(talk.markdown, 1, `one answer's Markdown, not the ones before it: ${JSON.stringify(talk)}`);

    // Near, a finger pans across three cards and back (PP-721; as the frame-time test's near phase, which gates only off
    // CI): a conversation is drawn as its card comes in sight, once, and not again on each frame while it stays.
    const beforeHop = await work();
    const hop = await inPage<{ frames: number; entries: number; items: number; answers: number; cards: number; before: number }>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const fire = (type, x, y) => stage.dispatchEvent(new PointerEvent(type, { pointerId: 71, pointerType: "touch", clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        const talking = () => new Set([...stage.querySelectorAll('[data-part="grid-talk"]')].map((talk) => talk.closest("[data-card]").dataset.card));
        // Each time a card's conversation comes in sight, and the most items and answers each card showed.
        let present = talking();
        const already = present.size;
        const entered = [];
        const items = new Map();
        const answers = new Map();
        const look = () => {
            const now = talking();

            for (const card of now) {
                if (!present.has(card)) entered.push(card);
                const talk = stage.querySelector('[data-card="' + card + '"] [data-part="grid-talk"]');
                items.set(card, Math.max(items.get(card) ?? 0, talk.querySelectorAll(':scope > :is(.grid-msg:not([data-part="grid-msg-live"]), .grid-msg-steps:not(.working), .grid-msg-event)').length));
                answers.set(card, Math.max(answers.get(card) ?? 0, talk.querySelectorAll('[data-part="grid-msg-pi"]').length));
            }

            present = now;
        };
        const watch = new MutationObserver(look);
        watch.observe(stage, { childList: true, subtree: true });
        let y = 64;
        while (y < box.height - 64 && document.elementFromPoint(box.left + 20, box.top + y)?.closest("[data-card], .grid-top, .grid-tools, .grid-toolbar, .grid-toast") !== null) y += 8;
        let frame = 0;
        await new Promise((done) => {
            fire("pointerdown", 20, y);
            const step = () => {
                frame += 1;
                fire("pointermove", 20 - 900 * Math.sin((frame / 120) * Math.PI), y);
                if (frame < 120) requestAnimationFrame(step); else (fire("pointerup", 20, y), done());
            };
            requestAnimationFrame(step);
        });
        await new Promise((done) => setTimeout(done, 1500));
        look();
        watch.disconnect();
        // What may be drawn: each time a card came in sight, its items and answers (those in sight before drew theirs already).
        const budget = (of) => entered.reduce((sum, card) => sum + (of.get(card) ?? 0), 0);
        return JSON.stringify({ frames: frame, entries: entered.length, items: budget(items), answers: budget(answers), cards: items.size, before: already });
    `);
    const near = since(beforeHop, await work());

    console.log(`grid work, a pan near over cards with their conversations (${hop.frames} frames; ${hop.before} in sight before, ${hop.entries} came, with ${hop.items} items and ${hop.answers} answers): ${JSON.stringify(near)}`);

    assert.ok(hop.entries >= 1 && hop.answers >= 1, `the pan brings cards with their conversations in sight: ${JSON.stringify(hop)}`);
    assert.equal(near.box ?? 0, 0, `a pan near works out no card's box: ${JSON.stringify(near)}`);
    assert.equal(near.face ?? 0, 0, `nor a face: ${JSON.stringify(near)}`);
    // A card is drawn as its conversation comes and goes, and as what it holds changes, coming in sight or leaving it
    // (`sight.fill`, PP-739).
    assert.ok(
        (near.card ?? 0) <= 3 * (hop.entries + hop.before) + (near["sight.fill"] ?? 0),
        `a card drawn as it comes in sight and leaves, not each frame: ${JSON.stringify(near)} for ${JSON.stringify(hop)}`,
    );
    // Its conversation: on coming, from what the tab kept and as the server's whole one comes (`web/talks.js`), so at
    // most twice, its items and answers too.
    assert.ok((near.talk ?? 0) <= 3 * hop.entries, `a conversation drawn as its card comes in sight, not each frame: ${JSON.stringify(near)} for ${hop.entries}`);
    assert.ok((near["talk.item"] ?? 0) <= 2 * hop.items, `items drawn as they come in sight, not each frame: ${JSON.stringify(near)}, at most 2 × ${hop.items}`);
    assert.ok((near.markdown ?? 0) <= 2 * hop.answers, `an answer's Markdown worked out as it comes in sight, not each frame: ${JSON.stringify(near)}, at most 2 × ${hop.answers}`);
});

test(
    "the main card stands out at 100 % and 16 %; finished cards step back; far out, short refs; finished ones hide at once and several are picked, with Undo (PP-719)",
    real,
    mainCardAndBulkHide,
);
