// The Grid's colours and states in a real browser (PP-738, as Kurowire 0.18 draws them): at rest the lines are thin and
// muted, each pill says Ready and the main card's body is tinted; a task between two cards lights its line (cyan, a
// glow) with the task's title on it, and both cards: the one at work cyan and Running, the one waiting on it blue and
// "Waiting on …"; answered, the line calms down and says "Answered: …" in green a while, then nothing. Far out (16 %)
// each card's face and name read at 12 px and more, in its state's colour, as on the small map; "N running" is cyan.
// Counted in the page (`window.piGridWork()`, PP-715): one session's start draws its card and its line only, a pan none.
// With `GRID_SHOTS=<folder>`, a picture of each state at 390, 1280 and 1920 px for the ticket.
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
import { ANSWERED_MS } from "../src/extensions-bundled/grid/model.js";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
/** Where to save the pictures at each width, when asked (`GRID_SHOTS=<folder>`), for the ticket's report. */
const shots = process.env.GRID_SHOTS;
const WIDTHS = [VIEWPORTS.mobile, VIEWPORTS.desktop, { ...VIEWPORTS.desktop, width: 1920, height: 1080 }];

/** Runs that work until the test lets them go: a message saying "keep working <name>". */
const gates = new Map<string, () => void>();
const hold = (name: string) => new Promise<void>((resolve) => gates.set(name, resolve));
const letGo = (name: string) => {
    gates.get(name)?.();
    gates.delete(name);
};

const route: FauxResponseStep = async (request) => {
    const { role, text } = lastText(request as never);
    const held = /keep working (\w+)/.exec(text);

    if (role === "user" && held !== null) {
        await hold(held[1]!);

        return fauxAssistantMessage([fauxText(`${held[1]} is done.`)]);
    }

    return fauxAssistantMessage([fauxText("Ready when you are.")]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
/** The cards by name: the operator, the endpoint's builder, the screen's designer, the endpoint's reviewer (a fork). */
const ids: Record<"nova" | "kaito" | "mika" | "iris", ConversationId> = {} as never;

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const card = (name: keyof typeof ids) => `s${ids[name]}`;
type Work = Record<string, number>;
const counts = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
const since = (before: Work, after: Work) =>
    Object.fromEntries(Object.keys({ ...before, ...after }).flatMap((name) => ((after[name] ?? 0) === (before[name] ?? 0) ? [] : [[name, (after[name] ?? 0) - (before[name] ?? 0)]])));
const idle = (name: keyof typeof ids) => until(() => !app.isBusy(ids[name]), `${name} idle`, 20_000);
const busy = (name: keyof typeof ids) => until(() => app.isBusy(ids[name]), `${name} at work`, 20_000);

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    // Nova leads (it started two, so it is the grid's main card); Iris reviews Kaito's endpoint, a fork of Kaito.
    ids.nova = await newSession(app);
    await app.commands.submit(ids.nova, owner(app), { text: "hello nova", requestId: "hello-nova" });
    await idle("nova");
    await app.commands.updateSession(ids.nova, owner(app), { title: "Nova" });
    ids.kaito = (await app.sessionControl.startLinked(ids.nova, { cwd: work, message: "go kaito", key: "kaito", title: "Magic-link endpoint" })).id as unknown as ConversationId;
    // Thirty letters: its name reads whole in its head at 60 %.
    ids.mika = (await app.sessionControl.startLinked(ids.nova, { cwd: work, message: "go mika", key: "mika", title: "Sign-in screen for the web app" })).id as unknown as ConversationId;
    await idle("kaito");
    await idle("mika");
    ids.iris = (await app.commands.forkToEnd(ids.kaito, owner(app), { title: "Review the endpoint" })).id;

    const spots = { nova: [0, 150], kaito: [760, 0], mika: [760, 640], iris: [1400, 0] };

    app.dataFor("grid").set(owner(app).id, "spots", { loose: Object.fromEntries(Object.entries(spots).map(([name, [x, y]]) => [card(name as keyof typeof ids), { x, y }])) });

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-look-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, "signed in");
});

after(() =>
    cleanUpAll(
        () => {
            for (const name of [...gates.keys()]) {
                letGo(name);
            }
        },
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

/** The grid at `camera` (`{ x, y, zoom }`, kept on this device), or fitted to every card. */
async function openGrid(camera?: { x: number; y: number; zoom: number }): Promise<void> {
    await page.evaluate(
        `localStorage.setItem("pi-phone.grid.place", "loose"); localStorage.setItem("pi-phone.grid.collapsed", "false"); ${camera === undefined ? "" : `localStorage.setItem("pi-phone.grid.camera.loose", ${JSON.stringify(JSON.stringify(camera))});`} return "true";`,
    );
    await page.navigate(`${base}/?page=grid:main`);
    await see(`return JSON.stringify(document.querySelectorAll("[data-card]").length === 4 && document.querySelectorAll("[data-line]").length === 3)`, "the grid with its cards and lines", 20_000);

    if (camera === undefined) {
        await showAll();
    } else {
        await see(GRID_FILLED, "the cards in sight filled");
    }
}

const showAll = async () => {
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(900);
    await see(GRID_FILLED, "the cards in sight filled");
};

/** A picture of the grid at each width, fitted, without loading it again (what a line says a while stays). */
/** Near, from every card in view: Ctrl and the wheel about the middle of the cards, to `zoom` % or more. */
async function zoomIn(zoom: number): Promise<void> {
    const zoomNow = async () => Number((await inPage<string>(`return JSON.stringify(document.querySelector(".grid-zoom-words").textContent)`)).replace("%", ""));
    const middle = await inPage<{ x: number; y: number }>(`
        const boxes = [...document.querySelectorAll("[data-card]")].map((card) => card.getBoundingClientRect());
        const [left, top] = [Math.min(...boxes.map((box) => box.left)), Math.min(...boxes.map((box) => box.top))];
        const [right, bottom] = [Math.max(...boxes.map((box) => box.right)), Math.max(...boxes.map((box) => box.bottom))];
        return JSON.stringify({ x: (left + right) / 2, y: (top + bottom) / 2 });
    `);

    for (let step = 0; step < 80 && (await zoomNow()) < zoom; step++) {
        await page.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: middle.x, y: middle.y, deltaX: 0, deltaY: -12, modifiers: 2 });
        await pause(100);
    }

    await pause(900);
    await see(GRID_FILLED, "the cards in sight filled");
}

async function pictures(name: string): Promise<void> {
    if (shots === undefined) {
        return;
    }

    mkdirSync(shots, { recursive: true });

    for (const viewport of WIDTHS) {
        await page.setViewport(viewport);
        await showAll();
        writeFileSync(join(shots, `grid-look-${name}-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));

        // On a computer, near as the owner's pictures of Kurowire (78 %): the cards' heads and the lines' words.
        if (viewport.width >= 1280) {
            await zoomIn(viewport.width >= 1920 ? 78 : 60);
            writeFileSync(join(shots, `grid-look-${name}-${viewport.width}-near.jpg`), Buffer.from((await page.screenshot()).data, "base64"));

            // The main card itself, as the owner's picture of Kurowire's operator card: found, and flown to.
            if (viewport.width >= 1920) {
                await page.evaluate(`document.querySelector('[data-part="grid-find-open"]').click(); return "true";`);
                await page.evaluate(`
                    const input = document.querySelector('[data-part="grid-find"] input');
                    input.value = "Nova";
                    input.dispatchEvent(new Event("input", { bubbles: true }));
                    return "true";
                `);
                await see(`return JSON.stringify(document.querySelector('[data-part="grid-find"] .grid-find-title')?.textContent === "Nova")`, "Nova found");
                await page.evaluate(`document.querySelector('[data-part="grid-find"] .grid-find-row').click(); return "true";`);
                await pause(1200);
                writeFileSync(join(shots, `grid-look-${name}-${viewport.width}-main.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
            }
        }
    }

    await page.setViewport(VIEWPORTS.desktop);
    await showAll();
}

/** What each line, chip and card shows: lit or not, its words, its state, its colours as drawn. */
type Look = {
    lines: Record<string, { live: boolean; glow: boolean; flow: boolean; stroke: string; width: number }>;
    chips: Record<string, { text: string; tone: string; contrast: number; mono: boolean }>;
    cards: Record<string, { mood: string; pill: string; pillMood: string; pillContrast: number; roleContrast: number; doingWhole: boolean; border: string; mark: string; doing: string; background: string }>;
    run: string;
    runInk: string;
    lead: string;
    role: Record<string, string>;
    wait: string;
    done: string;
};
/** The page's colours as it paints them, and the contrast of words on them: for the scripts below. */
const COLOURS = `
    const paint = (value) => { const probe = document.createElement("i"); probe.style.color = value; document.body.append(probe); const color = getComputedStyle(probe).color; probe.remove(); return color; };
    // Any colour the page works out (rgb, oklab, color(srgb …)) as the pixel it paints, over the stage's ground.
    const canvas = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
    const ground = getComputedStyle(document.querySelector(".grid-stage")).backgroundColor;
    const rgb = (color, ...under) => { for (const each of [ground, ...under, color]) { canvas.fillStyle = each; canvas.fillRect(0, 0, 1, 1); } return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3); };
    const lum = ([r, g, b]) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const contrast = (a, b) => { const [x, y] = [lum(rgb(a)), lum(rgb(b))].sort((p, q) => q - p); return Math.round(((x + 0.05) / (y + 0.05)) * 100) / 100; };
    // A pill's words on its tint over its card.
    const onCard = (pill, card) => { const [a, b] = [lum(rgb(getComputedStyle(pill).color, getComputedStyle(card).backgroundColor)), lum(rgb(getComputedStyle(pill).backgroundColor, getComputedStyle(card).backgroundColor))].sort((p, q) => q - p); return Math.round(((a + 0.05) / (b + 0.05)) * 100) / 100; };
    const pageStyle = getComputedStyle(document.querySelector(".grid-page"));
    const token = (name) => paint(pageStyle.getPropertyValue(name).trim());
`;

/** The contrast of the words of a line's chip of `tone` (an answer's shows 2.6 s only): one made in the page, measured, taken away. */
const chipContrast = (tone: string) =>
    inPage<number>(`
        ${COLOURS}
        const chip = Object.assign(document.createElement("span"), { className: "grid-line-chip", textContent: "Answered: a probe" });
        chip.dataset.tone = ${JSON.stringify(tone)};
        document.querySelector(".grid-world").append(chip);
        const style = getComputedStyle(chip);
        const said = contrast(style.color, style.backgroundColor);
        chip.remove();
        return JSON.stringify(said);
    `);

const look = () =>
    inPage<Look>(`
        ${COLOURS}
        return JSON.stringify({
            lines: Object.fromEntries([...document.querySelectorAll("[data-line]")].map((path) => [path.dataset.line, {
                live: path.classList.contains("live"),
                glow: path.previousElementSibling?.classList.contains("grid-line-glow") === true && path.previousElementSibling.classList.contains("live"),
                flow: path.nextElementSibling?.classList.contains("grid-line-flow") === true,
                stroke: getComputedStyle(path).stroke,
                width: parseFloat(getComputedStyle(path).strokeWidth),
            }])),
            chips: Object.fromEntries([...document.querySelectorAll('[data-part="grid-line-chip"]')].map((chip) => {
                const style = getComputedStyle(chip);
                return [chip.dataset.chip, { text: chip.textContent, tone: chip.dataset.tone, contrast: contrast(style.color, style.backgroundColor), mono: /mono/i.test(style.fontFamily) }];
            })),
            cards: Object.fromEntries([...document.querySelectorAll("[data-card]")].map((card) => {
                const style = getComputedStyle(card);
                const pill = card.querySelector(".grid-card-head.large .grid-pill");
                return [card.dataset.card, {
                    mood: card.dataset.mood,
                    pill: pill?.textContent ?? "",
                    pillMood: pill?.dataset.mood ?? "",
                    pillContrast: pill === null ? 0 : onCard(pill, card),
                    roleContrast: ((role) => (role === null ? 0 : onCard(role, card)))(card.querySelector('.grid-card-head.large [data-part="grid-role"]')),
                    border: style.borderTopColor,
                    mark: getComputedStyle(card, "::before").color,
                    doing: card.querySelector(".grid-card-head.large .grid-card-model")?.textContent ?? "",
                    doingWhole: ((el) => el === null || el.scrollWidth <= el.clientWidth + 1)(card.querySelector(".grid-card-head.large .grid-card-model")),
                    background: style.backgroundColor,
                }];
            })),
            run: token("--grid-run"),
            runInk: token("--grid-run-ink"),
            lead: token("--grid-lead"),
            role: Object.fromEntries([...document.querySelectorAll("[data-card]")].map((card) => [card.dataset.card, (({ textContent, dataset }) => textContent + "|" + dataset.role)(card.querySelector('.grid-card-head.large [data-part="grid-role"]') ?? { textContent: "", dataset: {} })])),
            wait: token("--grid-wait"),
            done: token("--grid-done"),
        });
    `);

/** What the cards show from 50 %, where each holds all of it (PP-739), the view fitted again after. */
async function nearLook(): Promise<Look> {
    await zoomIn(50);
    const seen = await look();

    await showAll();

    return seen;
}

const forked = () => `fork:${card("iris")}:${card("kaito")}`;
/** How thick a line at rest is drawn, fitted (the first test's). */
let restWidth = 0;
const started = (name: "kaito" | "mika") => `started:${card(name)}:${card("nova")}`;

test("at rest: thin muted lines, no words on them, each pill Ready, the main card tinted, its head in two rows; 30 letters of a name whole at 60 % (PP-738)", real, async () => {
    await openGrid();
    await pictures("idle");

    const rest = await look();

    for (const [id, line] of Object.entries(rest.lines)) {
        assert.equal(line.live, false, `${id} at rest`);
        assert.equal(line.glow, false, `${id}'s light faint`);
        assert.equal(line.flow, false, `${id} without a flow`);
        assert.notEqual(line.stroke, rest.run, `${id} muted, not cyan`);
    }

    assert.deepEqual(rest.chips, {}, "no words on a line at rest");
    restWidth = Math.max(...Object.values(rest.lines).map((line) => line.width));

    // The cards near enough to hold their heads (fitted, the four are a little under 50 %, where a card holds its far
    // words alone: PP-739).
    const { cards } = await nearLook();

    for (const name of ["nova", "kaito", "mika", "iris"] as const) {
        assert.equal(cards[card(name)]!.pill, "Ready", `${name} Ready`);
        assert.equal(cards[card(name)]!.pillMood, "awake");
    }

    assert.notEqual(cards[card("nova")]!.background, cards[card("kaito")]!.background, "the main card's body tinted");

    // At 60 %, near: its head as Kurowire's (`glance/face.tsx`): its face, its name (and the maker's mark) over its part and
    // its model, its pill beside them, its buttons at the right; every name of 30 letters or fewer reads whole, the pill's
    // word going first. (On a large screen: a view kept from last time stays only while every card is in it.)
    await page.setViewport(WIDTHS[2]!);
    await openGrid({ x: -40, y: -40, zoom: 0.6 });
    await pause(600);
    const head = await inPage<{ name: number; tags: number; pillBeside: boolean; role: string; buttons: number }>(`
        const head = document.querySelector('[data-card="${card("kaito")}"] .grid-card-head.large');
        const top = (selector) => head.querySelector(selector).getBoundingClientRect().top;
        return JSON.stringify({ name: top(".grid-card-name"), tags: top(".grid-card-tags"), pillBeside: head.querySelector(".grid-face > .grid-pill") !== null, role: head.querySelector('[data-part="grid-role"]').textContent, buttons: head.querySelectorAll(":scope > .grid-head-button").length });
    `);

    assert.ok(head.tags > head.name + 4, `two rows: ${JSON.stringify(head)}`);
    assert.equal(head.pillBeside, true, "its pill beside its face");
    assert.equal(head.role, "Agent", "its part, always there (Kurowire's `roleOf`)");
    assert.equal(head.buttons, 2, "collapse and its menu at the right");

    const names = await inPage<{ title: string; whole: boolean; near: boolean }[]>(`
        return JSON.stringify([...document.querySelectorAll("[data-card] .grid-card-head.large .grid-card-title")].map((title) => ({
            title: title.textContent,
            whole: title.scrollWidth <= title.clientWidth + 1,
            near: title.getClientRects().length > 0,
        })));
    `);

    assert.ok(names.filter((name) => name.near).length >= 3, `near at 60 %: ${JSON.stringify(names)}`);
    assert.deepEqual(
        names.filter((name) => name.near && name.title.length <= 30 && !name.whole),
        [],
        `names whole: ${JSON.stringify(names)}`,
    );
    await page.setViewport(VIEWPORTS.desktop);
});

test("a task between two cards: its line lit with its title, both cards lit; answered, green a while, then calm; one start draws one card and its line, a pan none; far out each still reads (PP-738)", real, async () => {
    await openGrid();
    await pause(600);

    // Iris starts on the review (a fork of Kaito's: Kaito does not wait on it): its card and its line are drawn, no other.
    // What is drawn is what changes in the page (the clock's variables, set on a card's face and a lit line each frame,
    // aside), with the page's own counters.
    const textsOf = () => inPage<Record<string, string>>(`return JSON.stringify(Object.fromEntries([...document.querySelectorAll("[data-card]")].map((card) => [card.dataset.card, card.textContent])))`);
    const textsBefore = await textsOf();

    await page.evaluate(`
        window.__drawn = { cards: new Set(), lines: new Set() };
        window.__watch = new MutationObserver((changes) => {
            for (const change of changes) {
                if (change.type === "attributes" && change.attributeName === "style") continue;
                const target = change.target.nodeType === 1 ? change.target : change.target.parentElement;
                const at = target?.closest?.("[data-card]")?.dataset.card;
                if (at !== undefined) window.__drawn.cards.add(at);
                const line = target?.closest?.("[data-line]")?.dataset.line;
                if (line !== undefined) window.__drawn.lines.add(line);
                for (const node of change.type === "childList" ? [...change.addedNodes] : []) {
                    if (node.classList?.contains("grid-line-glow")) window.__drawn.lines.add(node.nextElementSibling?.dataset.line);
                    if (node.classList?.contains("grid-line-flow")) window.__drawn.lines.add(node.previousElementSibling?.dataset.line);
                    if (node.dataset?.line !== undefined) window.__drawn.lines.add(node.dataset.line);
                }
            }
        });
        window.__watch.observe(document.querySelector(".grid-world"), { subtree: true, attributes: true, childList: true, characterData: true });
        return "true";
    `);
    const beforeStart = await counts();

    await app.commands.submit(ids.iris, owner(app), { text: "keep working iris", requestId: "iris-review" });
    await busy("iris");
    await see(`return JSON.stringify(document.querySelector('[data-card="${card("iris")}"]').dataset.mood === "works")`, "Iris at work, on the grid");
    await pause(500);
    const start = since(beforeStart, await counts());
    const drawn = await inPage<{ cards: string[]; lines: string[] }>(`window.__watch.disconnect(); return JSON.stringify({ cards: [...window.__drawn.cards].sort(), lines: [...window.__drawn.lines].sort() })`);
    const textsAfter = await textsOf();
    // A card whose time turned over to the next minute meanwhile ("2 min ago") is drawn again too.
    const ticked = Object.keys(textsAfter).filter((id) => id !== card("iris") && textsAfter[id] !== textsBefore[id]);

    console.log(`grid look work, one session's start: ${JSON.stringify(start)}, drawn ${JSON.stringify(drawn)} (${ticked.length} ticked)`);
    assert.deepEqual(drawn.cards.filter((id) => !ticked.includes(id)), [card("iris")], `only its card drawn: ${JSON.stringify(drawn)}`);
    assert.deepEqual(drawn.lines, [forked()], `only its line drawn: ${JSON.stringify(drawn)}`);
    assert.ok((start.card ?? 0) >= 1 && (start.line ?? 0) >= 1 && (start.line ?? 0) <= 2, `counted: ${JSON.stringify(start)}`);

    // Kaito and Mika start on theirs: Nova waits on them.
    await app.commands.submit(ids.kaito, owner(app), { text: "keep working kaito", requestId: "kaito-endpoint" });
    await app.commands.submit(ids.mika, owner(app), { text: "keep working mika", requestId: "mika-screen" });
    await busy("kaito");
    await busy("mika");
    await see(`return JSON.stringify(document.querySelector('[data-card="${card("nova")}"]').dataset.mood === "waits" && document.querySelectorAll('[data-part="grid-line-chip"]').length === 3)`, "Nova waits, three tasks on their lines", 10_000);

    const working = await look();

    for (const [id, title] of [[forked(), "Review the endpoint"], [started("kaito"), "Magic-link endpoint"], [started("mika"), "Sign-in screen for the web app"]] as const) {
        assert.equal(working.lines[id]!.live, true, `${id} lit`);
        assert.equal(working.lines[id]!.glow, true, `${id} glows`);
        assert.equal(working.lines[id]!.flow, true, `${id} flows`);
        assert.ok(working.lines[id]!.width > restWidth, `${id} heavier than at rest: ${working.lines[id]!.width} over ${restWidth}`);
        assert.deepEqual([working.chips[id]!.text, working.chips[id]!.tone, working.chips[id]!.mono], [title, "works", true], `${id} says its task`);
        assert.ok(working.chips[id]!.contrast >= 4.5, `${id}'s words read: ${working.chips[id]!.contrast}`);
    }

    // The cards from 50 %, where each holds its head (PP-739).
    const workingNear = await nearLook();
    const [kaito, nova] = [workingNear.cards[card("kaito")]!, workingNear.cards[card("nova")]!];

    assert.deepEqual([kaito.pill, kaito.pillMood, kaito.mark], ["Running", "works", working.run], "the one at work: cyan, Running");
    assert.deepEqual([nova.pill, nova.pillMood], ["Waiting", "waits"], "the one waiting on it: Waiting, in the accent as Kurowire's");
    assert.equal(nova.border.replace(/\s/g, "") === kaito.border.replace(/\s/g, ""), false, "its edge its own, not the one at work's");
    // Who leads, as Kurowire's operator: its part in its colour, its sights in it whatever its state.
    assert.equal(workingNear.role[card("nova")], "Main|lead", "its part, Main");
    assert.equal(nova.mark, working.lead, "its sights in the lead's colour");
    assert.equal(nova.doing, "Waiting on Magic-link endpoint and Sign-in screen for the web app", "whom it waits on, two by name (Kurowire's `doing`)");

    // Near (where a head shows), each pill's words read on its tint over its card.
    await page.setViewport(WIDTHS[2]!);
    await showAll();
    await zoomIn(78);
    const near = await look();

    await page.setViewport(VIEWPORTS.desktop);
    await showAll();

    const pills = Object.fromEntries((["nova", "kaito", "mika", "iris"] as const).map((name) => [name, [near.cards[card(name)]!.pillContrast, near.cards[card(name)]!.roleContrast]]));

    console.log(`grid look, the pills' and role tags' words near: ${JSON.stringify(pills)}`);
    assert.ok(Object.values(pills).every((each) => each.every((one) => one >= 4.5)), `each pill and role tag reads: ${JSON.stringify(pills)}`);

    assert.match(await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="grid-running"]')?.textContent.trim() ?? "")`), /^3 running$/);
    assert.equal(await inPage<string>(`return JSON.stringify(getComputedStyle(document.querySelector('[data-part="grid-running"]')).color)`), working.runInk, "N running in cyan");
    assert.equal(
        await inPage<string>(`return JSON.stringify(getComputedStyle(document.querySelector('.grid-map-card[data-mood="works"]')).fill)`),
        working.run,
        "the small map's cards at work in cyan",
    );
    // Nothing loops in CSS: the dashes flow on the app's clock.
    assert.equal(await inPage<number>(`return JSON.stringify(document.getAnimations().filter((each) => each.effect?.getTiming().iterations === Infinity).length)`), 0, "nothing loops in CSS");
    await pictures("working");

    // Far out (16 %, ten steps from 100 %): each card's face and name read at 12 px and more on screen, in its state's
    // colour. (At 10 %, the least, a card is its colour alone: PP-739.)
    await page.evaluate(`document.querySelector(".grid-stage").focus(); return "true";`);
    await page.input([{ type: "key", key: "0" }]);

    for (let step = 0; step < 10; step++) {
        await page.input([{ type: "key", key: "-" }]);
    }

    await see(
        `return JSON.stringify(document.querySelector(".grid-zoom-words").textContent === "16%" && document.querySelector(".grid-stage").hasAttribute("data-far") && [...document.querySelectorAll("[data-card]")].every((card) => card.dataset.sight === "name"))`,
        "far out at 16 %, each card its name",
    );
    await pause(400);
    const far = await inPage<Record<string, { ref: number; face: number; outline: string }>>(`
        return JSON.stringify(Object.fromEntries([...document.querySelectorAll("[data-card]")].map((card) => [card.dataset.card, {
            ref: card.querySelector('[data-part="grid-far-ref"]').getBoundingClientRect().height,
            face: card.querySelector(".grid-card-far .grid-kuro").getBoundingClientRect().height,
            outline: getComputedStyle(card).boxShadow,
        }])));
    `);

    for (const [id, each] of Object.entries(far)) {
        assert.ok(each.ref >= 12 && each.face >= 12, `${id} reads far out: ${JSON.stringify(each)}`);
    }

    // Its edge as thick on the screen as up close, in the colour of how it does (Kurowire's `.card[data-far]`).
    assert.ok(far[card("kaito")]!.outline.startsWith(working.run), `at work, the accent far out too: ${far[card("kaito")]!.outline}`);
    assert.ok(far[card("nova")]!.outline.startsWith(working.run), `waiting, the accent: ${far[card("nova")]!.outline}`);

    // A pan there draws no card and no line (once what is in sight has settled, as the camera rests).
    await pause(1500);
    const beforePan = await counts();

    await inPage<number>(`
        const stage = document.querySelector(".grid-stage");
        const box = stage.getBoundingClientRect();
        const fire = (type, x, y) => stage.dispatchEvent(new PointerEvent(type, { pointerId: 71, pointerType: "touch", clientX: box.left + x, clientY: box.top + y, bubbles: true, cancelable: true }));
        let frame = 0;
        fire("pointerdown", 40, box.height - 140);
        await new Promise((done) => {
            const step = () => {
                frame += 1;
                fire("pointermove", 40 + 4 * frame, box.height - 140 - frame);
                if (frame < 30) requestAnimationFrame(step); else (fire("pointerup", 40 + 4 * frame, box.height - 140 - frame), done());
            };
            requestAnimationFrame(step);
        });
        await new Promise((done) => setTimeout(done, 400));
        return JSON.stringify(frame);
    `);
    const pan = since(beforePan, await counts());

    console.log(`grid look work, a pan: ${JSON.stringify(pan)}`);
    assert.equal(pan.card ?? 0, 0, `a pan draws no card: ${JSON.stringify(pan)}`);
    assert.equal(pan.line ?? 0, 0, `nor a line: ${JSON.stringify(pan)}`);
    await showAll();

    // Kaito and Iris answer, seen near on a large screen as the owner's picture: their lines calm down at once and say so
    // in green for 2.6 s (Kurowire's `SHOWS`); Mika's still runs. What the lines say is kept as it comes.
    await page.setViewport(WIDTHS[2]!);
    await showAll();
    await zoomIn(78);
    await page.evaluate(`
        window.__said = {};
        const keep = () => { for (const chip of document.querySelectorAll('[data-part="grid-line-chip"]')) window.__said[chip.dataset.chip + "|" + chip.dataset.tone] = chip.textContent; };
        new MutationObserver(keep).observe(document.querySelector(".grid-world"), { subtree: true, childList: true, attributes: true, attributeFilter: ["data-tone"] });
        return "true";
    `);
    letGo("iris");
    letGo("kaito");
    await see(`return JSON.stringify(document.querySelector('[data-chip="${forked()}"]')?.dataset.tone === "answered")`, "Answered on its line", 20_000);

    if (shots !== undefined) {
        writeFileSync(join(shots, "grid-look-answered-1920-near.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    await idle("iris");
    await idle("kaito");
    await see(`return JSON.stringify(window.__said[${JSON.stringify(`${started("kaito")}|answered`)}] !== undefined)`, "Answered on Kaito's line", 10_000);
    const done = await look();
    const said = await inPage<Record<string, string>>(`return JSON.stringify(window.__said)`);

    assert.deepEqual([said[`${forked()}|answered`], said[`${started("kaito")}|answered`]], ["Answered: Review the endpoint", "Answered: Magic-link endpoint"]);
    assert.deepEqual([done.lines[forked()]!.live, done.lines[started("kaito")]!.live, done.lines[started("mika")]!.live], [false, false, true], "calm, but the one still at work");
    assert.equal(done.chips[started("mika")]!.tone, "works");
    // Answered, it is ready for the next (Done, green, while its answer is not seen).
    assert.ok(["awake", "glad"].includes(done.cards[card("kaito")]!.mood), `done: ${JSON.stringify(done.cards[card("kaito")])}`);
    assert.equal(done.cards[card("kaito")]!.mood === "glad" ? done.cards[card("kaito")]!.mark : done.done, done.done, "an answer not seen: green");

    // 2.6 s later only the task still at work is on its line.
    await see(`return JSON.stringify([...document.querySelectorAll('[data-part="grid-line-chip"]')].map((chip) => chip.dataset.chip).join() === ${JSON.stringify(started("mika"))})`, "the answers gone", ANSWERED_MS + 10_000);
    await page.setViewport(VIEWPORTS.desktop);
    await showAll();

    // The words of an answer read, in this theme and in a light one, which has its own colours (a chip made to measure).
    const answer = { dark: await chipContrast("answered") };

    await page.evaluate(`(await import("/theme.js")).preview("catppuccin-latte"); return "true";`);
    await see(`return JSON.stringify(document.documentElement.dataset.mode === "light")`, "a light theme");
    await pause(300);
    const light = await look();
    const lightAnswer = await chipContrast("answered");

    if (shots !== undefined) {
        writeFileSync(join(shots, "grid-look-calm-light-1280.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    await page.evaluate(`(await import("/theme.js")).preview(null); return "true";`);
    await see(`return JSON.stringify(document.documentElement.dataset.mode !== "light")`, "dark again");
    console.log(`grid look, the lines' words: an answer ${answer.dark} (light ${lightAnswer}); light ${JSON.stringify(light.chips)}`);
    assert.ok(answer.dark >= 4.5 && lightAnswer >= 4.5, `an answer's words read: ${answer.dark}, ${lightAnswer}`);

    for (const [id, chip] of Object.entries(light.chips)) {
        assert.ok(chip.contrast >= 4.5, `${id}'s words read in a light theme: ${JSON.stringify(chip)}`);
    }

    assert.notEqual(light.run, done.run, "the light theme's own cyan");
    await pictures("calm");
    letGo("mika");
    await idle("mika");
});
