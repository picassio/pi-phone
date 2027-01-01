// A thumb's foot on a phone and the Grid's boxes as sheets from below (PP-741, Kurowire 0.18's phone, `grid/sheet.js`,
// `grid/page.js`), in a real browser at 390 px. "N for you" stands at the foot, on the left where the thumb is: it counts
// who asks you something, who failed and the answers you have not seen, and a press goes into the first of them over
// the whole screen; there "Next: … ›" goes round the others (none while the one open asks: that waits first), until
// everyone was gone to; back on the map the round is over. Every box of the grid (add, settings, sectors, a new session)
// comes up from below as wide as the screen with its action at its foot, which stays over the keyboard (the page only as
// high as the keyboard leaves it); the phone's back closes the sheet and not the grid, and so does a drag down on its
// handle. Counted in the page (`window.piGridWork()`): going round draws no card of the map.
import { type App, cleanUp, cleanUpAll, GRID_FILLED, lastText, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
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
/** The cards by name, in the grid's order: Ada, Bo (the first row, from the left), then Cy, Di. */
const NAMES = ["Ada", "Bo", "Cy", "Di"] as const;
const ids: Record<string, ConversationId> = {};
const card = (name: string) => `s${ids[name]}`;

type Work = Record<string, number>;
type Box = { top: number; bottom: number; left: number; right: number; width: number; height: number };
const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const exists = (selector: string) => `return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`;
const gone = (selector: string) => `return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) === null)`;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const work = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
const touch = (type: string, points: { x: number; y: number }[]) =>
    page.cdp("Input.dispatchTouchEvent", { type, touchPoints: points.map((point, id) => ({ ...point, id, radiusX: 4, radiusY: 4, force: 1 })) });
const click = async (selector: string) => {
    const found = await page.evaluate(`const each = document.querySelector(${JSON.stringify(selector)}); each?.click(); return JSON.stringify(each !== null);`);

    assert.equal(found, "true", `nothing is ${selector}`);
};
/** Where an element is on the screen; null where it is not drawn. */
const box = (selector: string) =>
    inPage<Box | null>(`
        const each = document.querySelector(${JSON.stringify(selector)});
        const rect = each?.getBoundingClientRect();
        return JSON.stringify(each === null || rect.width === 0 ? null : { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, width: rect.width, height: rect.height });
    `);
/** The name in the bar of the card open; "" on the map. */
const name = () => inPage<string>(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent ?? "")`);
const depth = () => inPage<number>(`return JSON.stringify(history.state?.pocket?.layers ?? 0)`);
const NEXT = '[data-part="grid-inside"] section[data-here] [data-part="grid-inside-next"]';
const nextWords = () => inPage<string>(`return JSON.stringify(document.querySelector(${JSON.stringify(NEXT)})?.textContent.replace(/\\s+/g, " ").trim() ?? "")`);

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(
        scriptedModel(async (request) => {
            const { role, text } = lastText(request as never);

            if (role === "user" && text.endsWith("ask me")) {
                const questions = JSON.stringify({ title: "Which way?", questions: [{ id: "q1", type: "single", question: "Left or right?", options: ["Left", "Right"] }] });

                return fauxAssistantMessage([fauxToolCall("interview", { questions, async: true })], { stopReason: "toolUse" });
            }

            if (role === "user" && text.endsWith("break")) {
                return fauxAssistantMessage([], { stopReason: "error", errorMessage: "Invalid request: this model is not available on your plan" });
            }

            return fauxAssistantMessage([fauxText("Done here.")]);
        }),
    );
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

    const spots = { Ada: [0, 0], Bo: [460, 40], Cy: [0, 560], Di: [460, 560] } as const;

    app.dataFor("grid").set(owner(app).id, "spots", { loose: Object.fromEntries(NAMES.map((who) => [card(who), { x: spots[who][0], y: spots[who][1] }])) });

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-thumb-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, "signed in");
    // What this browser has not seen yet ends after it came: Bo asks, Di fails, Ada and Cy answer.
    await see(`return JSON.stringify((await import("/seen.js")).seenSince() !== null)`, "the browser's first look");
    await app.commands.submit(ids.Bo!, owner(app), { text: "please ask me", requestId: "ask-Bo" });
    await until(() => app.approvals.forConversation(ids.Bo!).length > 0, "Bo's questions", 20_000);
    await app.commands.submit(ids.Di!, owner(app), { text: "please break", requestId: "break-Di" });
    await until(() => !app.isBusy(ids.Di!), "Di's run over", 20_000);

    for (const who of ["Ada", "Cy"]) {
        await app.commands.submit(ids[who]!, owner(app), { text: `again ${who}`, requestId: `again-${who}` });
        await until(() => !app.isBusy(ids[who]!), `${who} answered`, 20_000);
    }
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
    await page.setViewport(VIEWPORTS.mobile);
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "loose"); return "true";`);
    await page.navigate(`${base}/?page=grid:main`);
    await see(`return JSON.stringify(document.querySelectorAll(".grid-world > [data-card]").length === 4)`, "the grid with its cards", 20_000);
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(900);
    await see(GRID_FILLED, "the cards in sight filled");
    // A finger on the grid's title first: history takes the layers' steps only after the page's first touch (`web/back.js`).
    const title = (await box(".grid-head-title h2"))!;

    await touch("touchStart", [{ x: title.left + 8, y: title.top + title.height / 2 }]);
    await touch("touchEnd", []);
    await pause(200);
}

test("'N for you' at the thumb's foot goes into the first who asks, then round who failed and who answered, until everyone was gone to (PP-741)", real, async () => {
    await openGrid();
    await see(`return JSON.stringify(document.querySelector('[data-part="grid-thumb-for-you"]')?.textContent.trim() === "4 for you")`, "4 for you: Bo asks, Di failed, Ada and Cy answered");

    const foot = (await box('[data-part="grid-thumb-for-you"]'))!;
    const stage = (await box('[data-part="grid-stage"]'))!;

    assert.ok(foot.left <= stage.left + 16 && foot.bottom >= stage.bottom - 140, `at the foot, on the left: ${JSON.stringify(foot)} in ${JSON.stringify(stage)}`);
    assert.ok(foot.height >= 48, "as high as a thumb");
    assert.equal(await box('[data-part="grid-top"] [data-part="grid-for-you"]'), null, "not on top as well");

    if (shots !== undefined) {
        mkdirSync(shots, { recursive: true });
        writeFileSync(join(shots, "grid-thumb-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    // Into Bo, who asks: nothing is next while that waits for you.
    const from = await work();

    await click('[data-part="grid-thumb-for-you"]');
    await see(exists('[data-part="grid-inside"]'), "the card over the whole screen");
    assert.equal(await name(), "Bo");
    await pause(600);
    assert.equal(await nextWords(), "", "nothing next while Bo asks");

    // Answered, Bo asks no more: next is Di, who failed.
    const callId = app.approvals.forConversation(ids.Bo!)[0]!.form?.type === "interview" ? (app.approvals.forConversation(ids.Bo!)[0]!.form as { callId: string }).callId : "";

    await app.answerInterview(ids.Bo!, callId, owner(app), { draft: [{ id: "q1", value: { option: "Left" } }], action: "submit" });
    await until(() => app.approvals.forConversation(ids.Bo!).length === 0, "Bo answered");
    await see(`return JSON.stringify(document.querySelector(${JSON.stringify(NEXT)})?.textContent.includes("Di") === true)`, "Next: Di", 20_000);
    assert.match(await nextWords(), /Next: Di failed/);

    if (shots !== undefined) {
        writeFileSync(join(shots, "grid-next-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    await click(NEXT);
    await see(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent === "Di")`, "in Di");
    await see(`return JSON.stringify(document.querySelector(${JSON.stringify(NEXT)})?.textContent.includes("Ada") === true)`, "Next: Ada, who answered, the first in the grid's order");
    assert.match(await nextWords(), /Next: Ada is done/);
    await click(NEXT);
    await see(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent === "Ada")`, "in Ada");
    await see(`return JSON.stringify(document.querySelector(${JSON.stringify(NEXT)})?.textContent.includes("Cy") === true)`, "Next: Cy");
    await click(NEXT);
    await see(`return JSON.stringify(document.querySelector('[data-grid-names] > [data-place="0"] strong')?.textContent === "Cy")`, "in Cy");
    await pause(600);
    assert.equal(await nextWords(), "", "everyone was gone to: nothing next");

    const went = await work();
    const by = (key: string) => (went[key] ?? 0) - (from[key] ?? 0);

    console.log(`grid work, the round: ${JSON.stringify(Object.fromEntries(Object.keys(went).filter((key) => by(key) !== 0).map((key) => [key, by(key)])))}`);
    assert.equal(by("card.plain"), 0, "no plain card of the map drawn while going round");
    assert.equal(by("cull.cards"), 0, "the map looks at none of its cards while one is open");

    // Back on the map the round is over: a swipe in a card a tap opened has nothing next.
    await page.evaluate(`history.back(); return "true";`);
    await see(gone('[data-part="grid-inside"]'), "back on the map");
    await see(exists('[data-part="grid-thumb-for-you"]'), "N for you again");
    await click('[data-part="grid-thumb-for-you"]');
    await see(exists('[data-part="grid-inside"]'), "in again");
    await see(exists(NEXT), "a new round: someone next");
    await click('[data-part="grid-inside-back"]');
    await see(gone('[data-part="grid-inside"]'), "out by the bar's Back");
});

test("every box of the grid comes up from below with its action at its foot, over the keyboard; back and a drag down close it, not the grid (PP-741)", real, async () => {
    await openGrid();

    /** The sheet open: it covers the stage, as wide as the screen, standing on its foot; its foot's buttons there. */
    async function fromBelow(part: string, action: string): Promise<void> {
        await see(exists(`[data-part="grid-sheet"] > [data-part="${part}"]`), `${part} as a sheet`);
        await pause(400);

        const [layer, sheet, foot, button, stage] = await Promise.all([
            box('[data-part="grid-sheet"]'),
            box(`[data-part="${part}"]`),
            box(`[data-part="${part}"] [data-part="grid-sheet-foot"]`),
            box(`[data-part="${part}"] [data-part="${action}"]`),
            box('[data-part="grid-stage"]'),
        ]);
        const near = (a: number, b: number) => Math.abs(a - b) <= 1;

        assert.ok(layer !== null && sheet !== null && foot !== null && button !== null && stage !== null, `${part}: drawn`);
        assert.ok(near(layer.top, stage.top) && near(layer.bottom, stage.bottom), `${part}: over the whole stage`);
        assert.ok(near(sheet.width, 390) && near(sheet.left, 0), `${part}: as wide as the screen`);
        assert.ok(near(sheet.bottom, stage.bottom), `${part}: on the foot of the screen (${sheet.bottom} of ${stage.bottom})`);
        assert.ok(near(foot.bottom, sheet.bottom), `${part}: its buttons at its foot`);
        assert.ok(button.height >= 48 && button.top >= foot.top && button.bottom <= foot.bottom, `${part}: ${action} at the foot, as high as a thumb`);
        assert.equal(await box(`[data-part="${part}"] [data-cancel]`), null, `${part}: no Cancel beside it`);
    }

    // Add sessions (More ›), its search staying on top.
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-add-open-menu"]');
    await fromBelow("grid-add", "grid-add-ticked");

    if (shots !== undefined) {
        writeFileSync(join(shots, "grid-sheet-add-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    // The phone's back closes the sheet, and the grid stays.
    await page.evaluate(`history.back(); return "true";`);
    await see(gone('[data-part="grid-add"]'), "the sheet closed by back");
    await pause(300);
    assert.equal(await inPage<boolean>(exists('[data-part="grid-stage"]')), true, "the grid stays");

    // The settings (Guardrails, More ›): a drag down on its handle closes it.
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-guard-open"]');
    await see(exists('[data-part="grid-sheet"] > [data-part="grid-guard"]'), "the guardrails as a sheet");
    await pause(400);

    const grip = (await box('[data-part="grid-guard"] [data-part="grid-sheet-grip"]'))!;
    const x = grip.left + grip.width / 2;

    await touch("touchStart", [{ x, y: grip.top + 4 }]);

    for (let n = 1; n <= 10; n++) {
        await touch("touchMove", [{ x, y: grip.top + 4 + n * 18 }]);
        await pause(12);
    }

    await touch("touchEnd", []);
    await see(gone('[data-part="grid-guard"]'), "closed by a drag down");

    // A short drag leaves it where it was.
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-guard-open"]');
    await see(exists('[data-part="grid-guard"]'), "the guardrails again");
    await pause(400);

    const again = (await box('[data-part="grid-guard"] [data-part="grid-sheet-grip"]'))!;

    await touch("touchStart", [{ x, y: again.top + 4 }]);
    await touch("touchMove", [{ x, y: again.top + 24 }]);
    await pause(200);
    await touch("touchEnd", []);
    await pause(400);
    assert.equal(await inPage<boolean>(exists('[data-part="grid-guard"]')), true, "a short drag keeps it");
    await click('[data-part="grid-guard"] [data-part="grid-sheet-close"]');
    await see(gone('[data-part="grid-guard"]'), "closed by its Close");

    // A new session (the toolbar's +): its Start at the foot, over the keyboard as it comes.
    await click('[data-part="grid-new-agent"]');
    await fromBelow("grid-new-session", "grid-new-start");

    if (shots !== undefined) {
        writeFileSync(join(shots, "grid-sheet-new-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    // The keyboard takes the lower 300 px: the page is only as high as it leaves (`resizes-content`).
    await page.evaluate(`document.querySelector('[data-part="grid-new-folder"]').focus(); return "true";`);
    await page.setViewport({ ...VIEWPORTS.mobile, height: 544 });
    await pause(500);

    const [start, field] = await Promise.all([box('[data-part="grid-new-start"]'), box('[data-part="grid-new-folder"]')]);

    assert.ok(start !== null && start.bottom <= 544 && start.top >= 300, `Start stands on the keyboard: ${JSON.stringify(start)}`);
    assert.ok(field !== null && field.top >= 0 && field.bottom <= start.top, `the field with the caret in sight over it: ${JSON.stringify(field)}`);

    if (shots !== undefined) {
        writeFileSync(join(shots, "grid-sheet-keyboard-390.jpg"), Buffer.from((await page.screenshot()).data, "base64"));
    }

    await page.setViewport(VIEWPORTS.mobile);
    await pause(300);
    await page.evaluate(`document.activeElement?.blur(); return "true";`);
    await page.evaluate(`history.back(); return "true";`);
    await see(gone('[data-part="grid-new-session"]'), "the new session's sheet closed by back");

    // A sector (a card's menu › Make a sector with it…): a tap beside the sheet closes it.
    const steps = await depth();

    await page.evaluate(`
        const card = document.querySelector('[data-card="${card("Ada")}"]');
        const box = card.getBoundingClientRect();
        const at = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, pointerId: 73, pointerType: "mouse", button: 0, buttons: 1, bubbles: true, cancelable: true };
        card.dispatchEvent(new PointerEvent("pointerdown", at));
        card.dispatchEvent(new PointerEvent("pointerup", at));
        return "true";
    `);
    await see(`return JSON.stringify(document.querySelector('[data-card="${card("Ada")}"]')?.dataset.sight === "near")`, "Ada near");
    await pause(300);
    await click(`[data-card="${card("Ada")}"] [data-part="grid-card-more"]`);
    await click('[data-part="grid-sector-new-open"]');
    await fromBelow("grid-sector-new", "grid-sector-make");
    await page.evaluate(`document.querySelector('[data-part="grid-sheet"]').dispatchEvent(new MouseEvent("click", { bubbles: true })); return "true";`);
    await see(gone('[data-part="grid-sector-new"]'), "closed by a tap beside it");
    await until(async () => (await depth()) === steps, "its step back taken off");

    // Wider, the box is where it was: near the top, not over the stage.
    await page.setViewport(VIEWPORTS.desktop);
    await pause(300);
    await click('[data-part="grid-tool-more"]');
    await click('[data-part="grid-guard-open"]');
    await see(exists('[data-part="grid-guard"]'), "the guardrails on a desktop");

    const [layer, sheet] = await Promise.all([box('[data-part="grid-sheet"]'), box('[data-part="grid-guard"]')]);

    assert.equal(layer, null, "no layer of its own on a desktop");
    assert.ok(sheet !== null && sheet.width <= 441 && sheet.top < 200, `the box near the top: ${JSON.stringify(sheet)}`);
    await click('[data-part="grid-guard"] [data-part="grid-sheet-close"]');
    await page.setViewport(VIEWPORTS.mobile);
});
