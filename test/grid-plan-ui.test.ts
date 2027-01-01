// A session's plan on its card, and a path in its answer opening the file over the grid (PP-742, as Kurowire 0.17 and
// 0.18: `glance/plan.tsx`, `grid/large.tsx`), in a real browser. Pi gives its seven steps with plan_steps, then "3 done":
// the card says the step it is at, the bar in seven parts three filled, and "3 of 7"; it stops there, and the plan goes
// grey, the pill says Answered, not Done; a press opens every step. A path in its answer opens the file of that card's
// session (its own folder, not the session open in the app) in the viewer over the grid; Escape closes it, and the grid
// is as it was: where it looked, the plan open, a draft in the card's box. Counted in the page (`window.piGridWork()`):
// a pan draws no card. With `GRID_SHOTS=<folder>`, pictures at 390, 1280 and 1920 px for the ticket.
import { type App, cleanUp, cleanUpAll, GRID_FILLED, lastText, newSession, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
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

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const shots = process.env.GRID_SHOTS;
const WIDTHS = [VIEWPORTS.mobile, VIEWPORTS.desktop, { ...VIEWPORTS.desktop, width: 1920, height: 1080 }];
const STEPS = ["Read the card", "Write the test", "Make it pass", "Check the layout", "Take the pictures", "Commit", "Report"];

/** Its run holds at the third step until the test lets it go. */
let letGo = () => {};
const held = new Promise<void>((resolve) => (letGo = resolve));

const route: FauxResponseStep = async (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.includes("plan seven")) {
        return fauxAssistantMessage([fauxToolCall("plan_steps", { steps: STEPS })], { stopReason: "toolUse" });
    }

    if (role === "toolResult" && text.startsWith("0 of 7 done")) {
        return fauxAssistantMessage([fauxToolCall("plan_steps", { done: 3 })], { stopReason: "toolUse" });
    }

    if (role === "toolResult" && text.startsWith("3 of 7 done")) {
        await held;

        return fauxAssistantMessage([fauxText("Three of seven are done. The seats are in `notes.md`.")]);
    }

    return fauxAssistantMessage([fauxText("Ready when you are.")]);
};

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
const ids: Record<"ada" | "bo", ConversationId> = {} as never;
const card = (name: keyof typeof ids) => `s${ids[name]}`;

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
type Work = Record<string, number>;
const counts = () => inPage<Work>(`return JSON.stringify(window.piGridWork())`);
const since = (before: Work, after: Work) =>
    Object.fromEntries(Object.keys({ ...before, ...after }).flatMap((name) => ((after[name] ?? 0) === (before[name] ?? 0) ? [] : [[name, (after[name] ?? 0) - (before[name] ?? 0)]])));

/** What Ada's card shows of its plan, and its pill's word. */
type Shown = { at: string; count: string; look: string; parts: number; filled: number; pill: string; steps: string[]; current: string };
const shown = () =>
    inPage<Shown | null>(`
        const card = document.querySelector('[data-card="${card("ada")}"]');
        const plan = card?.querySelector('[data-part="grid-plan"]');
        if (!plan) return JSON.stringify(null);
        return JSON.stringify({
            at: plan.querySelector(".grid-plan-at").textContent,
            count: plan.querySelector('[data-part="grid-plan-count"]').textContent,
            look: plan.dataset.plan,
            parts: plan.querySelectorAll(".grid-steps-part").length,
            filled: plan.querySelectorAll(".grid-steps-part[data-done]").length,
            pill: card.querySelector(".grid-card-head .grid-pill-word").textContent,
            steps: [...plan.querySelectorAll('[data-part="grid-plan-steps"] > li')].map((li) => li.dataset.step + ":" + li.textContent.trim()),
            current: plan.querySelector('[aria-current="step"]')?.textContent.trim() ?? "",
        });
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

    // Ada works in a folder of her own, where notes.md is; Bo, the session open in the app, in another without one.
    const ada = join(work, "plan-ada");

    mkdirSync(ada, { recursive: true });
    writeFileSync(join(ada, "notes.md"), "# Seat map\n\nRow A: Ada, Bo\n");
    ids.ada = await newSession(app, ada);
    ids.bo = await newSession(app);

    for (const name of ["ada", "bo"] as const) {
        await app.commands.submit(ids[name], owner(app), { text: `hello ${name}`, requestId: `hello-${name}` });
        await until(() => !app.isBusy(ids[name]), `${name} idle`, 20_000);
        await app.commands.updateSession(ids[name], owner(app), { title: name === "ada" ? "Ada" : "Bo" });
    }

    app.dataFor("grid").set(owner(app).id, "spots", { loose: { [card("ada")]: { x: 0, y: 0 }, [card("bo")]: { x: 720, y: 0 } } });

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "grid-plan-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.me?.role === "owner")`, "signed in");
});

after(() =>
    cleanUpAll(
        () => letGo(),
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

/** The grid from Bo's session (the one open in the app), near Ada's card: its conversation and box show. */
async function openGrid(): Promise<void> {
    await page.evaluate(
        `localStorage.setItem("pi-phone.grid.place", "loose"); localStorage.setItem("pi-phone.grid.collapsed", "false"); localStorage.setItem("pi-phone.grid.camera.loose", ${JSON.stringify(JSON.stringify({ x: 40, y: 40, zoom: 1 }))}); return "true";`,
    );
    // Bo's session, then the Grid's page over it (`/s/<id>?page=…` keeps the session).
    await page.navigate(`${base}/s/${ids.bo}?page=grid:main`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.conversationId === ${ids.bo})`, "Bo open under the grid", 20_000);
    await see(`return JSON.stringify(document.querySelectorAll(".grid-world > [data-card]").length === 2)`, "the grid with its cards", 20_000);
    await see(GRID_FILLED, "the cards in sight filled");
    await see(`return JSON.stringify(document.querySelector('[data-card="${card("ada")}"] [data-part="grid-card-composer"] textarea') !== null)`, "Ada's box", 20_000);
}

async function pictures(name: string): Promise<void> {
    if (shots === undefined) {
        return;
    }

    mkdirSync(shots, { recursive: true });

    for (const viewport of WIDTHS) {
        await page.setViewport(viewport);
        await pause(700);
        writeFileSync(join(shots, `grid-plan-${name}-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
    }

    await page.setViewport(VIEWPORTS.desktop);
    await pause(700);
}

test("seven steps with three done: the step, the bar and 3 of 7; grey and Answered once it stops; a path opens the card's file over the grid, and Escape leaves the grid as it was (PP-742)", real, async () => {
    await openGrid();
    await app.commands.submit(ids.ada, owner(app), { text: "plan seven", requestId: "plan-seven" });
    await until(async () => (await shown())?.count === "3 of 7", "3 of 7 on Ada's card", 20_000);

    // At work: the step it is at (the fourth), seven parts three filled, in the accent; its pill Running.
    assert.deepEqual(
        { ...(await shown())!, steps: [] },
        { at: "Check the layout", count: "3 of 7", look: "goes", parts: 7, filled: 3, pill: "Running", steps: [], current: "" },
    );
    await pictures("working");

    // A pan draws no card, its plan with it (PP-715's counters).
    const before = await counts();

    await page.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", x: 900, y: 500, deltaX: 30, deltaY: 30 });
    await pause(600);
    assert.equal(since(before, await counts()).card ?? 0, 0, "a pan draws no card");

    // A draft in Ada's box, which the file's sheet leaves where it was.
    await page.type({ selector: `[data-card="${card("ada")}"] [data-part="grid-card-composer"] textarea` }, "half a thought");

    // It stops with four steps left: grey (old), Answered, not Done; still 3 of 7.
    letGo();
    await until(() => !app.isBusy(ids.ada), "Ada answered", 20_000);
    await until(async () => (await shown())?.look === "old", "the plan grey", 20_000);
    assert.deepEqual({ ...(await shown())!, steps: [] }, { at: "Check the layout", count: "3 of 7", look: "old", parts: 7, filled: 3, pill: "Answered", steps: [], current: "" });

    // A press opens every step: three ticked, the fourth the one it is at, three to come.
    await page.evaluate(`document.querySelector('[data-card="${card("ada")}"] [data-part="grid-plan-line"]').click(); return "true";`);
    await until(async () => (await shown())?.steps.length === 7, "its steps open");
    const open = (await shown())!;

    assert.equal(open.at, "Plan");
    assert.deepEqual(open.steps, STEPS.map((step, at) => `${at < 3 ? "done" : at === 3 ? "next" : "later"}:${step}`));
    assert.equal(open.current, "Check the layout");
    await pictures("answered");

    // The path in its answer opens Ada's notes.md, read through Ada's session (Bo's folder has none), over the grid.
    const camera = await inPage<string>(`return JSON.stringify(document.querySelector(".grid-world").style.transform)`);

    await see(`return JSON.stringify(document.querySelector('[data-card="${card("ada")}"] .grid-talk code[data-path="notes.md"]') !== null)`, "the path in Ada's answer", 20_000);
    await page.click({ selector: `[data-card="${card("ada")}"] .grid-talk code[data-path="notes.md"]` });
    await see(`return JSON.stringify(document.querySelector(".file-viewer")?.textContent.includes("Seat map") === true)`, "Ada's notes.md in the viewer", 20_000);
    assert.equal(await inPage<boolean>(`return JSON.stringify(document.querySelector(".grid-page") !== null)`), true, "the grid stays under it");
    await pictures("file");

    await page.press("Escape");
    await see(`return JSON.stringify(document.querySelector(".file-viewer") === null)`, "the viewer closed");
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector(".grid-world").style.transform)`), camera, "the grid looks where it did");
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector('[data-card="${card("ada")}"] [data-part="grid-card-composer"] textarea').value)`), "half a thought", "the draft stays");
    assert.equal((await shown())?.steps.length, 7, "its plan stays open");
});
