// The Grid's lines in a real browser (PP-736, as Kurowire draws its uplinks): three lines out of one side of a card are
// a bundle side by side, a line goes around a card in its way, no line goes through a card, the corners are rounded, and
// a ring marks only the end of who leads. Counted in the page (`window.piGridWork()`, PP-715): a pan works out no route,
// a drag frame neither (the dragged card's lines go straight), and letting go works out its lines and those near it only.
import { type App, cleanUp, cleanUpAll, GRID_FILLED, lastText, newSession, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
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
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
/** Where to save the pictures at each width, when asked (`GRID_SHOTS=<folder>`), for the ticket's report. */
const shots = process.env.GRID_SHOTS;

const route: FauxResponseStep = (request) => {
    const { text } = lastText(request as never);

    return fauxAssistantMessage([fauxText(`Done: ${text.slice(0, 20)}`)]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
/** The cards by their part in the layout. */
const ids: Record<string, number> = {};

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const card = (name: string) => `s${ids[name]}`;
type Work = Record<string, number>;
const counts = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
const since = (before: Work, after: Work) =>
    Object.fromEntries(Object.keys({ ...before, ...after }).flatMap((name) => ((after[name] ?? 0) === (before[name] ?? 0) ? [] : [[name, (after[name] ?? 0) - (before[name] ?? 0)]])));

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
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    // A lead that started three sessions, and further down one that started another with a session between them.
    for (const name of ["lead", "from", "wall"]) {
        const id = await newSession(app);

        ids[name] = id as unknown as number;
        await app.commands.submit(id, owner(app), { text: `hello ${name}`, requestId: `hello-${name}` });
        await until(() => !app.isBusy(id), `${name} idle`, 20_000);
        await app.commands.updateSession(id, owner(app), { title: name });
    }

    for (const [name, by] of [["up", "lead"], ["level", "lead"], ["down", "lead"], ["to", "from"]] as const) {
        ids[name] = (await app.sessionControl.startLinked(ids[by] as unknown as ConversationId, { cwd: work, message: `go ${name}`, key: name, title: name })).id as unknown as number;
    }

    await until(() => Object.values(ids).every((id) => !app.isBusy(id as unknown as ConversationId)), "all idle", 20_000);
    const spots = { lead: [0, 0], up: [900, -700], level: [900, 100], down: [900, 900], from: [0, 2600], wall: [800, 2600], to: [1600, 2600] };

    app.dataFor("grid").set(owner(app).id, "spots", { loose: Object.fromEntries(Object.entries(spots).map(([name, [x, y]]) => [card(name), { x, y }])) });

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-links-ui-")), load: async () => undefined, save: () => {} });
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

async function openGrid(): Promise<void> {
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "loose"); localStorage.setItem("pi-phone.grid.collapsed", "false"); return "true";`);
    await page.navigate(`${base}/?page=grid:main`);
    await see(`return JSON.stringify(document.querySelectorAll("[data-card]").length === 7 && document.querySelectorAll("[data-line]").length === 4)`, "the grid with its cards and lines", 20_000);
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(900);
    await see(GRID_FILLED, "the cards in sight filled");
}

/** Every card's box and every line's points (its corners' too), in grid units, as drawn. */
const drawn = () =>
    inPage<{ boxes: Record<string, { x: number; y: number; w: number; h: number }>; lines: Record<string, { d: string; points: { x: number; y: number }[] }>; rings: string[]; thick: string }>(`
        const [zoom, cx, cy] = document.querySelector(".grid-world").style.transform.match(/-?[\\d.]+(e-?\\d+)?/g).map(Number);
        const stage = document.querySelector(".grid-stage").getBoundingClientRect();
        const boxes = Object.fromEntries([...document.querySelectorAll("[data-card]")].map((card) => {
            const box = card.getBoundingClientRect();
            return [card.dataset.card, { x: -cx + (box.left - stage.left) / zoom, y: -cy + (box.top - stage.top) / zoom, w: box.width / zoom, h: box.height / zoom }];
        }));
        const lines = Object.fromEntries([...document.querySelectorAll("[data-line]")].map((path) => {
            const d = path.getAttribute("d");
            const numbers = d.match(/-?[\\d.]+/g).map(Number);
            const points = [];
            for (let at = 0; at < numbers.length; at += 2) points.push({ x: numbers[at], y: numbers[at + 1] });
            return [path.dataset.line, { d, points }];
        }));
        return JSON.stringify({ boxes, lines, rings: [...document.querySelectorAll("[data-ring]")].map((ring) => ring.dataset.ring), thick: getComputedStyle(document.querySelector(".grid-lines")).getPropertyValue("--grid-thick").trim() });
    `);

/** Whether the run from `a` to `b` goes through `box` (its edges aside), as `routing.js` `cuts`. */
const cuts = (a: { x: number; y: number }, b: { x: number; y: number }, box: { x: number; y: number; w: number; h: number }) =>
    Math.max(a.x, b.x) > box.x + 2 && Math.min(a.x, b.x) < box.x + box.w - 2 && Math.max(a.y, b.y) > box.y + 2 && Math.min(a.y, b.y) < box.y + box.h - 2;

test("three lines out of one side are side by side, a line goes around a card, none goes through one, corners rounded, one ring at the end of who leads (PP-736)", real, async () => {
    await openGrid();
    const { boxes, lines, rings, thick } = await drawn();
    const started = (name: string) => lines[`started:${card(name)}:${card(name === "to" ? "from" : "lead")}`]!;
    const lead = boxes[card("lead")]!;
    // The lead's ends of its three lines (each line runs from the one started to its starter).
    const ends = ["up", "level", "down"].map((name) => started(name).points.at(-1)!);

    assert.ok(ends.every((end) => Math.abs(end.x - (lead.x + lead.w)) < 1), `all three on the lead's right side: ${JSON.stringify({ ends, lead })}`);
    assert.deepEqual(ends.map((end) => end.y - ends[0]!.y), [0, 28, 56], "side by side, 28 apart, the topmost to the card on top");
    assert.ok(Math.abs(ends[1]!.y - (lead.y + lead.h / 2)) < 1, "around the middle of the side");

    for (const [id, line] of Object.entries(lines)) {
        assert.match(line.d, /Q/, `${id}: its corners rounded`);

        for (const [name, box] of Object.entries(boxes)) {
            const runs = line.points.slice(1).map((to, index) => [line.points[index]!, to] as const);

            assert.ok(!runs.some(([a, b]) => cuts(a, b, box)), `${id} goes through ${name}: ${line.d} over ${JSON.stringify(box)}`);
        }
    }

    // The line from the lower pair has the card between them in its way: it goes around it.
    const wall = boxes[card("wall")]!;
    const around = started("to").points;

    assert.ok(around.some((point) => point.y > wall.y + wall.h || point.y < wall.y), `around the card between: ${started("to").d}`);
    assert.deepEqual(rings.toSorted(), Object.keys(lines).toSorted(), "a ring on each line, one only");
    assert.ok(Number(thick) >= 1, `as thick as the zoom asks: ${thick}`);

    if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });

        for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop, { ...VIEWPORTS.desktop, width: 1920, height: 1080 }]) {
            await page.setViewport(viewport);
            await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
            await pause(900);
            writeFileSync(join(shots, `grid-links-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }

        await page.setViewport(VIEWPORTS.desktop);
    }
});

test("counted: a pan works out no route; a drag frame searches none, the dragged card's lines go straight; letting go works out its lines and those near it, the far one kept (PP-736)", real, async () => {
    await openGrid();
    await pause(600);

    // A mouse pans from the empty grid for 30 frames.
    const before = await counts();
    const frames = await inPage<number>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        let y = 80;
        while (y < box.height - 80 && document.elementFromPoint(box.left + 20, box.top + y)?.closest("[data-card], .grid-top, .grid-tools, .grid-toolbar, .grid-toast, .grid-line-label") !== null) y += 8;
        const fire = (type, x) => stage.dispatchEvent(new PointerEvent(type, { pointerId: 81, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        let frame = 0;
        fire("pointerdown", 20);
        await new Promise((done) => {
            const step = () => {
                frame += 1;
                fire("pointermove", 20 + 6 * frame);
                if (frame < 30) requestAnimationFrame(step); else (fire("pointerup", 20 + 6 * frame), done());
            };
            requestAnimationFrame(step);
        });
        await new Promise((done) => setTimeout(done, 400));
        return JSON.stringify(frame);
    `);
    const pan = since(before, await counts());

    console.log(`grid links work, a pan of ${frames} frames: ${JSON.stringify(pan)}`);
    assert.equal(pan.route ?? 0, 0, `a pan works out no route: ${JSON.stringify(pan)}`);
    assert.equal(pan["route.search"] ?? 0, 0, JSON.stringify(pan));
    assert.equal(pan["route.straight"] ?? 0, 0, JSON.stringify(pan));

    // The mouse drags the top card down by its head for 20 frames, then lets go.
    const up = card("up");
    const dragged = await inPage<{ frames: number; during: Work; drop: Work; straight: boolean }>(`
        const stage = document.querySelector(".grid-stage");
        const head = document.querySelector('[data-card="${up}"] [data-grip]') ?? document.querySelector('[data-card="${up}"]');
        const box = head.getBoundingClientRect();
        const [x, y] = [box.left + 24, box.top + box.height / 2];
        const fire = (type, dy) => head.dispatchEvent(new PointerEvent(type, { pointerId: 82, pointerType: "mouse", button: 0, buttons: type === "pointerup" ? 0 : 1, clientX: x, clientY: y + dy, bubbles: true, cancelable: true }));
        const work = () => ({ ...window.piGridWork() });
        const delta = (a, b) => Object.fromEntries(Object.keys(b).flatMap((name) => (b[name] === (a[name] ?? 0) ? [] : [[name, b[name] - (a[name] ?? 0)]])));
        const line = () => document.querySelector('[data-line="started:${up}:${card("lead")}"]').getAttribute("d");
        const start = work();
        let frame = 0;
        let straight = true;
        fire("pointerdown", 0);
        await new Promise((done) => {
            const step = () => {
                frame += 1;
                fire("pointermove", 4 * frame);
                // While it moves its line has no way around anything: one turn at most of a direct elbow (two corners).
                if (frame > 2) straight &&= (line().match(/Q/g) ?? []).length <= 2;
                if (frame < 20) requestAnimationFrame(step); else done();
            };
            requestAnimationFrame(step);
        });
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        const during = delta(start, work());
        const before = work();
        fire("pointerup", 4 * frame);
        await new Promise((done) => setTimeout(done, 600));
        return JSON.stringify({ frames: frame, during, drop: delta(before, work()), straight });
    `);

    console.log(`grid links work, a card dragged for ${dragged.frames} frames: ${JSON.stringify(dragged.during)}; let go: ${JSON.stringify(dragged.drop)}`);
    assert.equal(dragged.during.route ?? 0, 0, `a drag frame works out no route: ${JSON.stringify(dragged.during)}`);
    assert.equal(dragged.during["route.search"] ?? 0, 0, `nor searches one: ${JSON.stringify(dragged.during)}`);
    assert.ok((dragged.during["route.straight"] ?? 0) >= 1, `its line goes straight while it moves: ${JSON.stringify(dragged.during)}`);
    assert.ok(dragged.straight, "drawn as a direct elbow while it moves");
    // Let go: its line and those it passed near (the lead's other two) are worked out; the far line is kept.
    assert.ok((dragged.drop.route ?? 0) >= 1 && (dragged.drop.route ?? 0) <= 3, `its lines and those near it: ${JSON.stringify(dragged.drop)}`);
    assert.ok((dragged.drop["route.kept"] ?? 0) >= 1, `the far line kept: ${JSON.stringify(dragged.drop)}`);
    await until(async () => ((app.dataFor("grid").get(owner(app).id, "spots") as Record<string, Record<string, { y: number }>>).loose?.[up]?.y ?? -700) !== -700, "kept on the server");

    // One session's change draws the page again: every route kept.
    const beforeChange = await counts();

    await app.commands.updateSession(ids.wall as unknown as ConversationId, owner(app), { title: "wall, renamed" });
    await see(`return JSON.stringify(document.querySelector('[data-card="${card("wall")}"]')?.textContent.includes("wall, renamed") === true)`, "the new title");
    await pause(300);
    const change = since(beforeChange, await counts());

    console.log(`grid links work, one session's change: ${JSON.stringify(change)}`);
    assert.equal(change.route ?? 0, 0, `a change that moves no card works out no route: ${JSON.stringify(change)}`);
    assert.ok((change["route.kept"] ?? 0) >= 4, JSON.stringify(change));
});
