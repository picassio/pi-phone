// A card's ways to the cards it is linked to out of sight in a real browser (PP-745, Kurowire 0.18's stubs,
// `cards/stubs.tsx`): an operator linked to ten, six of them in another sector, has four named under it and "+2", which
// shows them all until a press elsewhere; a press on one flies there, and from there one flies back; a hidden card linked to it is
// a way too, whose press shows it with Undo. Only from 40 % up; a pan draws no way again (`window.piGridWork()`'s
// `stubs`, PP-715's counters). Pictures at 390, 1280 and 1920 pixels when asked (`GRID_SHOTS=<folder>`).
import { type App, cleanUp, cleanUpAll, GRID_FILLED, lastText, newSession, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const shots = process.env.GRID_SHOTS;

const route: FauxResponseStep = (request) => {
    const { text } = lastText(request as never);

    return fauxAssistantMessage([fauxText(`On it: ${text.slice(0, 40)}`)]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
/** The sessions by their names. */
const ids: Record<string, number> = {};
/** Six in the sector "film", far from the operator; four by it in "ops". */
const FILM = ["Cato", "Aya", "Ivo", "Orla", "Kei", "Mo"];
const OPS = ["Rex", "Lu", "Pia", "Sam"];

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const card = (name: string) => `s${ids[name]}`;
type Work = Record<string, number>;
const counts = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
const since = (before: Work, after: Work) =>
    Object.fromEntries(Object.keys({ ...before, ...after }).flatMap((name) => ((after[name] ?? 0) === (before[name] ?? 0) ? [] : [[name, (after[name] ?? 0) - (before[name] ?? 0)]])));

async function grid<T = Record<string, unknown>>(path: string, body?: unknown): Promise<T & { error?: string }> {
    const response = await fetch(`${base}/api/x/grid/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const answer = (await response.json()) as T & { error?: string };

    assert.equal(response.status, 200, answer.error ?? "");

    return answer;
}

/** What the ways under card `id` say, as drawn: each chip's words, and whether they show at all. */
const waysOf = (id: string) =>
    inPage<{ shown: boolean; chips: string[]; all: boolean }>(`
        const ways = document.querySelector('[data-card="${id}"] > [data-part="grid-stubs"]');
        return JSON.stringify({
            shown: ways !== null && ways.getClientRects().length > 0,
            chips: ways === null ? [] : [...ways.querySelectorAll("button")].map((chip) => (chip.querySelector("strong") === null ? chip.textContent.trim() : [...chip.querySelectorAll("strong, span")].map((part) => part.textContent.trim()).join(" "))),
            all: ways?.hasAttribute("data-all") === true,
        });
    `);

async function openGrid(): Promise<void> {
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "loose"); localStorage.setItem("pi-phone.grid.collapsed", "false"); return "true";`);
    await page.navigate(`${base}/?page=grid:main`);
    await see(`return JSON.stringify(document.querySelectorAll("[data-sector]").length === 2 && document.querySelector('[data-card="${card("Brain")}"]') !== null)`, "the grid with its two sectors", 20_000);
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(900);
    await see(GRID_FILLED, "the cards in sight filled");
}

/** A mouse's press on card `id` brings it near, as a person does to read it. */
async function near(id: string): Promise<void> {
    await page.evaluate(`
        const card = document.querySelector('[data-card="${id}"]');
        const box = card.getBoundingClientRect();
        const at = { clientX: box.left + box.width / 2, clientY: box.top + 40, pointerId: 73, pointerType: "mouse", button: 0, buttons: 1, bubbles: true, cancelable: true };
        card.dispatchEvent(new PointerEvent("pointerdown", at));
        card.dispatchEvent(new PointerEvent("pointerup", at));
        return "true";
    `);
    await see(`return JSON.stringify(document.querySelector('[data-card="${id}"]')?.dataset.sight === "near")`, `${id} near`);
    await pause(700);
    await see(GRID_FILLED, "the cards in sight filled");
}

/** Whether card `id` is picked and in the middle of the stage, as a flight there leaves it. */
const there = (id: string) => `
    const card = document.querySelector('[data-card="${id}"]');
    const stage = document.querySelector(".grid-stage").getBoundingClientRect();
    if (card === null) return JSON.stringify(false);
    const box = card.getBoundingClientRect();
    const middle = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
    return JSON.stringify(card.classList.contains("selected") && card.dataset.sight === "near" && middle.x > stage.left && middle.x < stage.right && middle.y > stage.top && middle.y < stage.bottom && Math.abs(middle.x - (stage.left + stage.width / 2)) < stage.width / 4);
`;

before(async () => {
    if (chromium === undefined) {
        return;
    }

    const model = scriptedModel(route);

    model.setResponses(Array.from({ length: 100 }, () => route));
    app = await openApp(model);
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    for (const name of ["Brain", ...FILM, ...OPS]) {
        const id = await newSession(app);

        await app.commands.updateSession(id, owner(app), { title: name });
        ids[name] = id as unknown as number;
    }

    // The operator (the grid's main card, drawn larger) at the left of "ops", its four beside it; "film" far to the right.
    const spots: Record<string, { x: number; y: number }> = { [card("Brain")]: { x: 0, y: 0 } };

    OPS.forEach((name, index) => (spots[card(name)] = { x: 700 + (index % 2) * 480, y: Math.floor(index / 2) * 600 }));
    FILM.forEach((name, index) => (spots[card(name)] = { x: 3600 + (index % 3) * 480, y: Math.floor(index / 3) * 600 }));
    await grid("change", { ops: [{ place: "loose", put: Object.entries(spots).map(([id, at]) => ({ id, ...at })) }] });
    await grid("sector", { place: "loose", action: "make", name: "ops", kind: "core", folder: work, cards: [card("Brain"), ...OPS.map(card)] });
    await grid("sector", { place: "loose", action: "make", name: "film", kind: "core", folder: work, cards: FILM.map(card) });

    await grid("look", { place: "loose", main: card("Brain") });

    // Ten lines from the operator: the six in "film" first, as drawn.
    for (const name of [...FILM, ...OPS]) {
        await grid("connect", { a: ids.Brain, b: ids[name] });
    }

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-stubs-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.desktop);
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

test("an operator linked to ten, six in another sector: four named under it and +2, from 40 % up; +2 shows all until a press elsewhere (PP-745)", real, async () => {
    await openGrid();

    const zoom = await inPage<number>(`return JSON.stringify(Number(document.querySelector(".grid-world").style.transform.match(/scale\\(([\\d.]+)\\)/)[1]))`);

    assert.ok(zoom < 0.4, `every card in sight is below 40 %: ${zoom}`);
    assert.equal((await waysOf(card("Brain"))).shown, false, "no way drawn below 40 %");

    await near(card("Brain"));

    const ways = await waysOf(card("Brain"));

    assert.equal(ways.shown, true);
    assert.deepEqual(ways.chips, ["Cato film", "Aya film", "Ivo film", "Orla film", "+2"], "the first four named, with their sector, then the rest counted; those by it in its own sector none");

    for (const name of OPS) {
        assert.equal((await waysOf(card(name))).chips.length, 0, `${name} is by its operator: no way`);
    }

    await page.evaluate(`document.querySelector('[data-card="${card("Brain")}"] [data-part="grid-stubs-more"]').click(); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-card="${card("Brain")}"] [data-part="grid-stubs"][data-all]') !== null)`, "all of them");
    assert.deepEqual((await waysOf(card("Brain"))).chips, [...FILM.map((name) => `${name} film`), "Show fewer"]);

    if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });
        writeFileSync(join(shots, "grid-stubs-all-1280.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    // A press elsewhere, on the grid: the list goes (Escape closes the page, as everywhere in the app).
    await page.evaluate(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const at = { clientX: box.left + 20, clientY: box.bottom - 20, pointerId: 74, pointerType: "mouse", button: 0, buttons: 1, bubbles: true, cancelable: true };
        stage.dispatchEvent(new PointerEvent("pointerdown", at));
        stage.dispatchEvent(new PointerEvent("pointerup", at));
        return "true";
    `);
    await see(`return JSON.stringify(document.querySelector('[data-card="${card("Brain")}"] [data-part="grid-stubs"]:not([data-all])') !== null)`, "four again");
    assert.deepEqual((await waysOf(card("Brain"))).chips, ["Cato film", "Aya film", "Ivo film", "Orla film", "+2"]);
});

test("a pan near over the operator draws no way again, nor works out the model (PP-745, counted)", real, async () => {
    await openGrid();
    await near(card("Brain"));

    const before = await counts();
    const frames = await inPage<number>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const [cx, cy] = [box.width / 2, box.height / 2];
        const fire = (type, x, y) => stage.dispatchEvent(new PointerEvent(type, { pointerId: 81, pointerType: "touch", clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        let frame = 0;
        fire("pointerdown", cx, cy);
        await new Promise((done) => {
            const step = () => {
                frame += 1;
                fire("pointermove", cx + 60 * Math.sin((frame / 30) * Math.PI), cy + frame);
                if (frame < 30) requestAnimationFrame(step); else (fire("pointerup", cx, cy + frame), done());
            };
            requestAnimationFrame(step);
        });
        await new Promise((done) => setTimeout(done, 600));
        return JSON.stringify(frame);
    `);
    const pan = since(before, await counts());

    console.log(`grid work, a pan of ${frames} frames over an operator with its ways: ${JSON.stringify(pan)}`);
    // Cards at the view's edge may come in sight and be filled (`card`); the operator's ways are drawn once, not again.
    assert.equal(pan.stubs ?? 0, 0, `no way drawn again: ${JSON.stringify(pan)}`);
    assert.equal(pan.model ?? 0, 0, `nor the model: ${JSON.stringify(pan)}`);
    assert.equal((await waysOf(card("Brain"))).chips.length, 5, "still there");
});

test("a press on a way flies to that card and picks it; its own way flies back (PP-745)", real, async () => {
    await openGrid();
    await near(card("Brain"));
    await page.evaluate(`document.querySelector('[data-card="${card("Brain")}"] [data-stub="${card("Cato")}"]').click(); return "true";`);
    await see(there(card("Cato")), "Cato picked, in the middle", 10_000);
    await see(GRID_FILLED, "the cards in sight filled");
    assert.deepEqual((await waysOf(card("Cato"))).chips, ["Brain ops"], "the way back, to its operator in ops");

    await page.evaluate(`document.querySelector('[data-card="${card("Cato")}"] [data-stub="${card("Brain")}"]').click(); return "true";`);
    await see(there(card("Brain")), "back at the operator", 10_000);
});

test("a hidden card linked to it is a way too: its press shows it, with Undo (PP-745)", real, async (t) => {
    await grid("hide", { place: "loose", cards: [card("Rex")], hidden: true });
    t.after(() => grid("hide", { place: "loose", cards: [card("Rex")], hidden: false }));
    await openGrid();
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector('[data-card="${card("Rex")}"]') !== null)`), false, "Rex does not show");
    await near(card("Brain"));
    assert.deepEqual((await waysOf(card("Brain"))).chips, ["Cato film", "Aya film", "Ivo film", "Orla film", "+3"]);

    await page.evaluate(`document.querySelector('[data-card="${card("Brain")}"] [data-part="grid-stubs-more"]').click(); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-card="${card("Brain")}"] [data-stub="${card("Rex")}"]')?.textContent.includes("hidden") === true)`, "Rex, hidden, among them");
    await page.evaluate(`document.querySelector('[data-card="${card("Brain")}"] [data-stub="${card("Rex")}"]').click(); return "true";`);
    await see(there(card("Rex")), "Rex shown, picked, in the middle", 10_000);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"] [data-part="grid-undo"]') !== null)`, "a toast with Undo");
    assert.deepEqual((await waysOf(card("Brain"))).chips, ["Cato film", "Aya film", "Ivo film", "Orla film", "+2"], "shown, it is no way any more");

    await page.evaluate(`document.querySelector('[data-part="grid-toast"] [data-part="grid-undo"]').click(); return "true";`);
    await see(`return JSON.stringify(document.querySelector('[data-card="${card("Rex")}"]') === null)`, "hidden again");
});

test("the ways under the operator at 390, 1280 and 1920 pixels (PP-745)", real, async () => {
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop, { width: 1920, height: 1080, scale: 1, mobile: false }]) {
        await page.setViewport(viewport);
        await openGrid();
        await near(card("Brain"));

        const ways = await waysOf(card("Brain"));

        assert.deepEqual(ways.chips, ["Cato film", "Aya film", "Ivo film", "Orla film", "+2"], `at ${viewport.width}`);

        // Each chip whole: its words within it, none beyond the card's width.
        const spill = await inPage<string[]>(`
            const card = document.querySelector('[data-card="${card("Brain")}"]').getBoundingClientRect();
            return JSON.stringify([...document.querySelectorAll('[data-card="${card("Brain")}"] [data-part="grid-stubs"] button')].flatMap((chip) => {
                const box = chip.getBoundingClientRect();
                return chip.scrollWidth > chip.clientWidth + 1 || box.right > card.right + 1 ? [chip.textContent] : [];
            }));
        `);

        assert.deepEqual(spill, [], `at ${viewport.width}`);

        if (shots !== undefined) {
            mkdirSync(shots, { recursive: true });
            writeFileSync(join(shots, `grid-stubs-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }
    }

    await page.setViewport(VIEWPORTS.desktop);
});
