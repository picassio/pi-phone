// Acting on the Grid in a real browser (PP-702): a finger held on the empty grid asks what to make there (a new session
// in its box, a note); Connect to… draws a line with a light buzz; a message along it shows its words blue on the way and
// "Answered" green on the way back, each with a dot of light; a tap on the words opens the line's history, where it is
// cut (Undo draws it again); a stop asks first, naming what ends, with Cancel the default; the Activity lists the tasks;
// Pi's questions are answered from the card; a card shows its next schedule; and nothing spills at 390, 1280, 1920 px.
import { type App, cleanUp, cleanUpAll, context, GRID_FILLED, GRID_STATE, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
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
import { createHandler } from "../src/server/http.ts";
import { UPKEEP } from "../src/server/step-check.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
/** Where to save the pictures at each width, when asked (`GRID_SHOTS=<folder>`), for the ticket's report. */
const shots = process.env.GRID_SHOTS;

/** A run that works until the test lets it go: a message saying "keep working". */
let release: () => void = () => {};
const working = () =>
    new Promise<void>((resolve) => {
        release = resolve;
    });

const route: FauxResponseStep = async (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("ask me")) {
        const questions = JSON.stringify({ title: "Which way?", questions: [{ id: "q1", type: "single", question: "Left or right?", options: ["Left", "Right"] }] });

        return fauxAssistantMessage([fauxToolCall("interview", { questions, async: true })], { stopReason: "toolUse" });
    }

    if (role === "user" && text.includes("keep working")) {
        await working();
    }

    const along = /(?:\] )?(.*?)\n\n\(Message (\d+), along the grid's line/s.exec(text);

    if (role === "user" && along !== null) {
        await new Promise((resolve) => setTimeout(resolve, 600));

        return fauxAssistantMessage([fauxText(`Forty-two files.`)]);
    }

    return fauxAssistantMessage([fauxText("Done here.")]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let lead: ConversationId;
let worker: ConversationId;
let asker: ConversationId;

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const touch = (type: string, points: { x: number; y: number }[]) =>
    page.cdp("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id, radiusX: 4, radiusY: 4, force: 1 })) });
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const click = (selector: string) => page.evaluate(`document.querySelector(${JSON.stringify(selector)}).click(); return "true";`);
const exists = (selector: string) => `return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`;
/** Every card in sight, at rest, each holding what it shows. */
async function showEvery(): Promise<void> {
    await click('.grid-tools [aria-label="Show every card"]');
    await pause(700);
    await see(GRID_FILLED, "the cards in sight filled");
}

/**
 * A click brings card `id` near, as a person does to use it: far out or out of sight it holds no buttons (PP-739). A mouse's:
 * a finger's tap on a phone opens the card over the whole screen instead (PP-740, `test/grid-inside-ui.test.ts`).
 */
async function near(id: string): Promise<void> {
    await page.evaluate(`
        const card = document.querySelector('[data-card="${id}"]');
        const box = card.getBoundingClientRect();
        const at = { clientX: box.left + box.width / 2, clientY: box.top + Math.min(box.height / 2, 24), pointerId: 74, pointerType: "mouse", button: 0, buttons: 1, bubbles: true, cancelable: true };
        card.dispatchEvent(new PointerEvent("pointerdown", at));
        card.dispatchEvent(new PointerEvent("pointerup", at));
        return "true";
    `);
    await see(`return JSON.stringify(document.querySelector('[data-card="${id}"]')?.dataset.sight === "near")`, `${id} near`);
    await see(GRID_FILLED, "the cards in sight filled");
}
const spots = () => (app.dataFor("grid").get(owner(app).id, "spots") ?? {}) as Record<string, Record<string, { x: number; y: number }>>;
/** A point of the stage with no card, line words or control under it. */
const emptySpot = () =>
    inPage<{ x: number; y: number }>(`
        const stage = document.querySelector(".grid-stage").getBoundingClientRect();
        // Clear by 24 pixels each way too: a touch lands on a card a few pixels off (the browser's touch adjustment).
        const clear = (x, y) => {
            const under = document.elementFromPoint(x, y);
            return under !== null && under.closest("[data-card], .grid-line-label, .grid-top, .grid-tools, .grid-toolbar, .grid-toast, .grid-panel, .grid-menu, .grid-connect") === null;
        };
        for (let y = stage.top + 80; y < stage.bottom - 200; y += 24) {
            for (let x = stage.left + 24; x < stage.right - 24; x += 24) {
                if ([-24, 0, 24].every((dx) => [-24, 0, 24].every((dy) => clear(x + dx, y + dy)))) {
                    return JSON.stringify({ x, y });
                }
            }
        }
        return JSON.stringify(null);
    `);

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    lead = await newSession(app);
    worker = await newSession(app);
    asker = await newSession(app);
    await app.commands.submit(lead, owner(app), { text: "hello", requestId: "lead-hello" });
    await app.commands.submit(worker, owner(app), { text: "hello", requestId: "worker-hello" });
    await app.commands.submit(asker, owner(app), { text: "please ask me", requestId: "ask" });
    await until(() => app.approvals.forConversation(asker).length > 0, "Pi's questions", 20_000);
    await app.harness.waitForIdle(context);
    await app.schedules.add(worker, { when: "in 2h", text: "check the build", by: { id: owner(app).id, name: owner(app).name } }, UPKEEP);

    app.dataFor("grid").set(owner(app).id, "spots", { loose: { [`s${lead}`]: { x: 0, y: 0 }, [`s${worker}`]: { x: 460, y: 0 }, [`s${asker}`]: { x: 0, y: 560 } } });

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-act-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, "signed in");
});

after(() =>
    cleanUpAll(
        () => release(),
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
    await see(exists(`[data-card="s${worker}"]`), "the grid with its cards", 20_000).catch(async (error: unknown) => {
        console.log("openGrid:", await page.evaluate(GRID_STATE).catch(String), JSON.stringify(page.logs().slice(-12)));
        throw error;
    });
    await see(GRID_FILLED, "the cards in sight filled");
    // Buzzes are counted, as the phone would feel them.
    await page.evaluate(`window.__buzz = []; navigator.vibrate = (ms) => (window.__buzz.push(ms), true); return "true";`);
}

test("a finger held on the empty grid makes a session there, in its box; a mouse's right button makes a note", real, async () => {
    await openGrid();
    // The first frames place the cards.
    await pause(300);

    const spot = await emptySpot();

    assert.ok(spot !== null, "an empty spot");
    await touch("touchStart", [spot]);
    await pause(650);
    await touch("touchEnd", []);
    await see(exists('[data-part="grid-press-menu"]'), "the menu where the finger was held").catch(async (error: unknown) => {
        console.log("hold:", JSON.stringify(spot), await inPage<unknown>(`const at = document.elementFromPoint(${spot!.x}, ${spot!.y}); return JSON.stringify({ at: at?.outerHTML.slice(0, 200), parent: at?.parentElement?.className, buzz: window.__buzz })`));
        throw error;
    });
    await click('[data-part="grid-new-here"]');
    await see(exists('[data-part="grid-new-session"]'), "the new session's box");
    await page.evaluate(`
        const field = document.querySelector('[data-part="grid-new-title"]');
        field.value = "Made on the grid";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return "true";
    `);
    await click('[data-part="grid-new-start"]');
    await until(() => app.sessions(owner(app)).some((each) => each.title === "Made on the grid"), "the session", 20_000);

    const made = app.sessions(owner(app)).find((each) => each.title === "Made on the grid")!;

    await see(exists(`[data-card="s${made.id}"]`), "its card");
    assert.ok(spots().loose?.[`s${made.id}`] !== undefined, "kept where it was made");
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-toast"]')?.textContent.includes("Started a session") === true)`, "the toast");

    // A note, by a mouse's right button: its words saved as one pauses, a page in Documents.
    const empty = await emptySpot();

    await page.cdp("Input.dispatchMouseEvent", { type: "mousePressed", x: empty!.x, y: empty!.y, button: "right", buttons: 2, clickCount: 1 });
    await page.cdp("Input.dispatchMouseEvent", { type: "mouseReleased", x: empty!.x, y: empty!.y, button: "right", buttons: 0, clickCount: 1 });
    await see(exists('[data-part="grid-note-here"]'), "the menu by the right button");
    await click('[data-part="grid-note-here"]');
    await see(exists('[data-part="grid-note"]'), "the note's card");
    await page.evaluate(`
        const field = document.querySelector('[data-part="grid-note"] .grid-note-body');
        field.value = "Tests run on the devbox.";
        field.dispatchEvent(new Event("input", { bubbles: true }));
        return "true";
    `);
    await until(async () => {
        const view = (await (
            await fetch(`${base}/api/x/grid/view`, { headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1" } })
        ).json()) as { notes: Record<string, { body: string }> };

        return Object.values(view.notes).some((note) => note.body === "Tests run on the devbox.");
    }, "the note saved in Documents", 10_000);
});

test("Connect to… draws a line with a buzz; a message goes along it blue and its answer comes back green; the line's sheet cuts it, and Undo draws it again", real, async () => {
    await openGrid();
    await near(`s${lead}`);
    await click(`[data-card="s${lead}"] [data-part="grid-card-more"]`);
    await click('[data-part="grid-connect-open"]');
    await see(exists('[data-part="grid-connect"]'), "the bar while a line is drawn");
    // Every card in sight again, the line still being drawn: the other end is pressed there.
    await showEvery();

    // A point of the worker's card that nothing covers.
    const target = await inPage<{ x: number; y: number }>(`
        const card = document.querySelector('[data-card="s${worker}"]');
        const box = card.getBoundingClientRect();
        for (let y = box.top + 8; y < box.bottom - 8; y += 8) {
            for (let x = box.left + 8; x < box.right - 8; x += 8) {
                const under = document.elementFromPoint(x, y);
                if (under?.closest("[data-card]") === card && under.closest("button, textarea, .grid-card-composer") === null) {
                    return JSON.stringify({ x, y });
                }
            }
        }
        return JSON.stringify(null);
    `);

    assert.ok(target !== null, "the worker's card in sight");

    await touch("touchStart", [target]);
    await touch("touchEnd", []);
    await until(() => app.sessionControl.lineTo(lead, Number(worker))?.replies === true, "the line, answers back", 10_000).catch(async (error: unknown) => {
        console.log(
            "connect:",
            await inPage<unknown>(
                `return JSON.stringify({ bar: document.querySelector('[data-part="grid-connect"]') !== null, toast: document.querySelector('[data-part="grid-toast"]')?.textContent, notice: document.querySelector(".notice, .toast")?.textContent, target: ${JSON.stringify(target)}, under: document.elementFromPoint(${target.x}, ${target.y})?.outerHTML.slice(0, 200) })`,
            ),
        );
        throw error;
    });
    await see(exists(`[data-line^="route:"]`), "its line drawn");
    assert.deepEqual(await inPage<number[]>(`return JSON.stringify(window.__buzz)`), [12], "a light buzz on connect");

    await page.evaluate(`
        window.__glows = [];
        new MutationObserver((changes) => { for (const change of changes) for (const node of change.addedNodes) window.__glows.push(node.getAttribute?.("class") ?? ""); }).observe(document.querySelector(".grid-pulses"), { childList: true });
        return "true";
    `);

    const id = await app.sessionControl.send(lead, Number(worker), "count the files", false, crypto.randomUUID());

    await see(`return JSON.stringify(document.querySelector('[data-part="grid-line-label"].out')?.textContent.includes("count the files") === true)`, "its words on the line, blue", 10_000);
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-line-label"].answered')?.textContent.includes("Answered: Forty-two files.") === true)`, "Answered, green", 20_000);
    // A pulse runs along the line each way (Kurowire's `Pulses`, PP-738).
    await see(`return JSON.stringify(window.__glows.includes("grid-pulse out") && window.__glows.includes("grid-pulse answer"))`, "a pulse each way");
    assert.equal(app.sessionRoutes.message(id)?.state, "answered");

    await click('[data-part="grid-line-label"]');
    await see(exists('[data-part="grid-line-sheet"] [data-part="grid-message"]'), "its history");
    assert.match(await inPage<string>(`return JSON.stringify(document.querySelector('[data-part="grid-line-history"]').textContent)`), /count the files[^]*Answered:[^]*Forty-two files/);
    await click('[data-part="grid-line-cut"]');
    await until(() => app.sessionControl.lineTo(lead, Number(worker)) === undefined, "cut");
    await see(`return JSON.stringify(document.querySelector('[data-line^="route:"]') === null)`, "the line gone");
    await click('[data-part="grid-undo"]');
    await until(() => app.sessionControl.lineTo(lead, Number(worker)) !== undefined, "drawn again by Undo");

    // The Activity: the message among the tasks, the line among everything.
    await click('[data-part="grid-activity-open"]');
    await see(exists('[data-part="grid-activity"] [data-part="grid-message"]'), "the tasks");
    await click('[data-part="grid-activity-all"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-activity-list"]').textContent.includes("Drew a line"))`, "everything");
    await click('[data-part="grid-activity"] [aria-label="Close"]');
});

test("a stop asks first, naming what ends, with Cancel the default; Pi's questions are answered from the card; the next schedule shows", real, async () => {
    void app.commands.submit(worker, owner(app), { text: "keep working", requestId: "keep" });
    await until(() => app.isBusy(worker), "at work");
    await openGrid();
    await near(`s${worker}`);
    await click(`[data-card="s${worker}"] [data-part="grid-card-more"]`);
    await see(exists('[data-part="grid-stop"]'), "Stop in its menu");
    await click('[data-part="grid-stop"]');
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-loss"]')?.textContent.includes("The run at work now stops") === true)`, "what it ends, named");
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.activeElement === document.querySelector('[data-part="grid-confirm-cancel"]'))`), true, "Cancel has the focus");
    await click('[data-part="grid-confirm-cancel"]');
    assert.equal(app.isBusy(worker), true, "Cancel keeps it working");
    await click(`[data-card="s${worker}"] [data-part="grid-card-more"]`);
    await click('[data-part="grid-stop"]');
    await see(exists('[data-part="grid-loss"]'), "asked again");
    await click('[data-part="grid-confirm-yes"]');
    await pause(300);
    // The faux model ends its call once let go: the stop ends the run then.
    release();
    await until(() => !app.isBusy(worker), "stopped", 20_000);
    await until(() => ((app.dataFor("grid").get(owner(app).id, "activity") ?? []) as { kind: string }[]).some((entry) => entry.kind === "stop"), "the stop, in the Activity");

    await see(`return JSON.stringify(document.querySelector('[data-card="s${worker}"] [data-part="grid-schedule"]')?.textContent.startsWith("Next in") === true)`, "its next schedule");
    await near(`s${asker}`);
    await click(`[data-card="s${asker}"] [data-part="grid-answer"]`);
    await see(exists(".sheet.interview"), "Pi's questions in the app's form");
});

test("a line drawn from a card's dot to another card joins their sessions (PP-712)", real, async () => {
    await page.setViewport(VIEWPORTS.desktop);
    await openGrid();
    await click('.grid-tools [aria-label="Show every card"]');
    await pause(700);
    await see(GRID_FILLED, "the cards in sight filled");
    assert.equal(app.sessionControl.lineTo(asker, Number(worker)), undefined, "not joined yet");

    // Near enough to read the cards (zoomed in with Ctrl and the wheel between the two), with both in view.
    for (let step = 0; step < 6 && Number((await inPage<string>(`return JSON.stringify(document.querySelector(".grid-zoom-words").textContent)`)).replace("%", "")) < 62; step++) {
        const between = await inPage<{ x: number; y: number }>(`
            const [a, b] = [document.querySelector('[data-card="s${asker}"]').getBoundingClientRect(), document.querySelector('[data-card="s${worker}"]').getBoundingClientRect()];
            return JSON.stringify({ x: (a.right + b.left) / 2, y: (a.top + a.bottom + b.top + b.bottom) / 4 });
        `);

        await page.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: between.x, y: between.y, deltaX: 0, deltaY: -20, modifiers: 2 });
        await pause(200);
    }

    // As the view rests, the cards in sight are filled (PP-739).
    await see(`return JSON.stringify(document.querySelector('[data-card="s${worker}"] [data-grip]') !== null)`, "the worker's card near");

    // A press selects the card: its dots show and take a press (a mouse's pointing does too, where the screen hovers).
    const card = await inPage<{ x: number; y: number }>(`const box = document.querySelector('[data-card="s${worker}"] [data-grip]').getBoundingClientRect(); return JSON.stringify({ x: box.left + 24, y: box.top + box.height / 2 });`);

    await page.input([
        { type: "mouse", action: "move", x: card.x, y: card.y },
        { type: "mouse", action: "down", x: card.x, y: card.y },
        { type: "mouse", action: "up", x: card.x, y: card.y },
    ]);
    await see(`return JSON.stringify(document.querySelector('[data-card="s${worker}"]').classList.contains("selected"))`, "selected");

    // From the worker's lower dot to the asker's card, below and to the left of it.
    const port = await inPage<{ x: number; y: number }>(`const box = document.querySelector('[data-card="s${worker}"] [data-port="bottom"]').getBoundingClientRect(); return JSON.stringify({ x: box.left + box.width / 2, y: box.top + box.height / 2 });`);
    const target = await inPage<{ x: number; y: number }>(`const box = document.querySelector('[data-card="s${asker}"]').getBoundingClientRect(); return JSON.stringify({ x: box.right - 40, y: box.top + 40 });`);

    await page.input([
        { type: "mouse", action: "move", x: port.x, y: port.y },
        { type: "mouse", action: "down", x: port.x, y: port.y },
        { type: "mouse", action: "move", x: port.x + 40, y: port.y - 20, pressed: true },
    ]);
    await see(exists(".grid-line.drawing"), "the line being drawn").catch(async (error: unknown) => {
        console.log(
            "port:",
            JSON.stringify(port),
            await inPage<unknown>(
                `const at = document.elementFromPoint(${port.x}, ${port.y}); const dot = document.querySelector('[data-card="s${worker}"] [data-port="bottom"]'); return JSON.stringify({ at: at?.outerHTML.slice(0, 120), events: getComputedStyle(dot).pointerEvents, opacity: getComputedStyle(dot).opacity, hover: matchMedia("(hover: hover)").matches, stage: document.querySelector(".grid-stage").getAttributeNames() })`,
            ),
        );
        throw error;
    });
    await page.input([
        { type: "mouse", action: "move", x: target.x, y: target.y, pressed: true },
        { type: "mouse", action: "up", x: target.x, y: target.y },
    ]);
    await until(() => app.sessionControl.lineTo(asker, Number(worker)) !== undefined, "joined", 10_000);
    await see(`return JSON.stringify(document.querySelector(".grid-line.drawing") === null)`, "the drawn line gone, the real one there");
    await page.setViewport(VIEWPORTS.mobile);
});

test("the toast of a line between two long titles keeps to one line, each title cut, Undo on its row, at 390, 1280 and 1920 pixels (PP-717)", real, async () => {
    const short = await newSession(app);
    const long = await newSession(app);
    const longTitle = "PP-715 · Grid: Chord's ideas for its data: work counters in tests, feeds only when something changed";

    // Asked for work first (a line joins sessions someone asked for work), then named.
    await app.commands.submit(short, owner(app), { text: "hello", requestId: "short-hello" });
    await app.commands.submit(long, owner(app), { text: "hello", requestId: "long-hello" });
    await app.harness.waitForIdle(context);
    await app.commands.updateSession(short, owner(app), { title: "pi-phone dev" });
    await app.commands.updateSession(long, owner(app), { title: longTitle });
    app.dataFor("grid").set(owner(app).id, "spots", { ...spots(), loose: { ...spots().loose, [`s${short}`]: { x: 0, y: 1120 }, [`s${long}`]: { x: 460, y: 1120 } } });

    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop, { ...VIEWPORTS.desktop, width: 1920, height: 1080 }]) {
        await page.setViewport(viewport);
        await openGrid();
        await click('.grid-tools [aria-label="Show every card"]');
        await pause(700);
        await near(`s${short}`);
        await click(`[data-card="s${short}"] [data-part="grid-card-more"]`);
        await click('[data-part="grid-connect-open"]');
        await see(exists('[data-part="grid-connect"]'), "the bar while a line is drawn");
        await showEvery();

        const target = await inPage<{ x: number; y: number } | null>(`
            const card = document.querySelector('[data-card="s${long}"]');
            const box = card.getBoundingClientRect();
            for (let y = box.top + 4; y < box.bottom - 4; y += 4) {
                for (let x = box.left + 4; x < box.right - 4; x += 4) {
                    const under = document.elementFromPoint(x, y);
                    if (under?.closest("[data-card]") === card && under.closest("button, textarea, .grid-card-composer") === null) {
                        return JSON.stringify({ x, y });
                    }
                }
            }
            return JSON.stringify(null);
        `);

        assert.ok(target !== null, `the long card in sight at ${viewport.width}`);
        await touch("touchStart", [target]);
        await touch("touchEnd", []);
        await until(() => app.sessionControl.lineTo(short, Number(long)) !== undefined, "joined", 10_000);
        await see(exists('[data-part="grid-toast"] [data-part="grid-undo"]'), "the toast with Undo");
        await pause(250);

        const toast = await inPage<{
            box: DOMRect;
            text: DOMRect;
            undo: DOMRect;
            words: string;
            titles: { full: string; cut: boolean }[];
            stage: DOMRect;
            covered: string[];
        }>(`
            const toast = document.querySelector('[data-part="grid-toast"]');
            const box = toast.getBoundingClientRect();
            const overlaps = (other) => {
                const each = other.getBoundingClientRect();
                return each.width > 0 && each.left < box.right && each.right > box.left && each.top < box.bottom && each.bottom > box.top;
            };
            return JSON.stringify({
                box,
                stage: toast.offsetParent.getBoundingClientRect(),
                text: toast.querySelector(".grid-toast-text").getBoundingClientRect(),
                undo: toast.querySelector('[data-part="grid-undo"]').getBoundingClientRect(),
                words: toast.querySelector(".grid-toast-text").textContent,
                titles: [...toast.querySelectorAll('[data-part="grid-toast-title"]')].map((title) => ({ full: title.title, cut: title.scrollWidth > title.clientWidth })),
                covered: [...document.querySelectorAll(".grid-tools, .grid-toolbar, [data-card] textarea, [data-card] [data-port]")].filter(overlaps).map((each) => each.className || each.tagName),
            });
        `);
        const at = `at ${viewport.width}: ${JSON.stringify(toast)}`;

        if (shots !== undefined) {
            mkdirSync(shots, { recursive: true });
            writeFileSync(join(shots, `grid-toast-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }

        assert.equal(toast.words, `Joined pi-phone dev and ${longTitle}`, at);
        assert.deepEqual(
            toast.titles.map((title) => title.full),
            ["pi-phone dev", longTitle],
            at,
        );
        assert.ok(toast.text.height <= 24, `the words on one line ${at}: ${toast.text.height}px`);
        assert.ok(toast.box.height <= toast.undo.height + 12, `the toast one row, as tall as Undo and its padding ${at}: ${toast.box.height}px`);
        assert.ok(Math.abs(toast.undo.top + toast.undo.height / 2 - (toast.text.top + toast.text.height / 2)) <= 2, `Undo on the words' row ${at}`);
        assert.ok(toast.box.left >= toast.stage.left + 11.5 && toast.box.right <= toast.stage.right - 11.5, `within the grid less its margins ${at}`);
        assert.ok(toast.box.width >= Math.min(toast.stage.width - 24, 640) - 1, `as wide as it may be for a long title ${at}`);
        assert.deepEqual(
            toast.titles.map((title) => title.cut),
            [false, true],
            `only the long title cut ${at}`,
        );
        assert.deepEqual(toast.covered, [], `nothing under the toast ${at}`);

        // Undo cuts the line, for the next width to draw it again.
        await click('[data-part="grid-undo"]');
        await until(() => app.sessionControl.lineTo(short, Number(long)) === undefined, "cut by Undo");
    }

    await page.setViewport(VIEWPORTS.mobile);
});

test("nothing spills at 390, 1280 and 1920 pixels with the line's sheet open; pictures of each when asked", real, async () => {
    for (const viewport of [VIEWPORTS.mobile, VIEWPORTS.desktop, { ...VIEWPORTS.desktop, width: 1920, height: 1080 }]) {
        await page.setViewport(viewport);
        await openGrid();
        await see(exists('[data-part="grid-line-label"]'), "the line's words");

        if (shots !== undefined) {
            mkdirSync(shots, { recursive: true });
            writeFileSync(join(shots, `grid-act-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }

        await click('[data-part="grid-line-label"]');
        await see(exists('[data-part="grid-line-sheet"]'), "the sheet");

        const out = await inPage<string[]>(`
            const out = [...document.querySelectorAll('[data-part="grid-line-sheet"] *, .grid-top *')].filter((each) => {
                const box = each.getBoundingClientRect();
                return box.width > 0 && (box.right > innerWidth + 0.5 || box.left < -0.5);
            }).map((each) => each.className || each.tagName);
            return JSON.stringify(document.documentElement.scrollWidth > innerWidth + 1 ? [...out, "page scrolls sideways"] : out);
        `);

        assert.deepEqual(out, [], `at ${viewport.width}`);

        if (shots !== undefined) {
            writeFileSync(join(shots, `grid-act-sheet-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }
    }
});
