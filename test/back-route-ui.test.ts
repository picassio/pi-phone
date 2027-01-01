// A layer closed as the app goes to another session (PP-751): the session asked for stays, its address too, and back
// does not take the page back to where it was. Each closed layer owes history a step back (web/back.js: a sheet's entry
// comes off with `history.go(-1)` some 40 ms later); a route pushed meanwhile must not be undone by it. In a real
// browser at 390 px, as a person does it: the New session sheet's Open (it closes and opens the new session), the Grid's
// card open over the whole screen and its bar's Open the session (PP-740), and a Grid sheet closed by its Close with a
// session opened at once after. `PI_TEST_CPU=4` runs them on a processor 4 times slower, as a busy runner's;
// `BACK_ROUTE_ROUNDS=<n>` does each n times.
import { type App, cleanUp, cleanUpAll, GRID_FILLED, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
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
const ROUNDS = Number(process.env.BACK_ROUTE_ROUNDS ?? 1);

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let ada: ConversationId;
let bo: ConversationId;

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const see = (script: string, what: string, timeoutMs?: number) => until(async () => (await inPage<boolean>(script)) === true, what, timeoutMs);
const exists = (selector: string) => `return JSON.stringify(document.querySelector(${JSON.stringify(selector)}) !== null)`;
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
/** How many layers the page's history entry stands for (`web/back.js`). */
const depth = () => inPage<number>(`return JSON.stringify(history.state?.pocket?.layers ?? 0)`);
/** What the page shows: its address, the session, an extension's page or sheet over it. */
const shown = () =>
    inPage<{ path: string; session: number | null; page: string | null; sheet: string | null; grid: boolean }>(`
        const { store } = await import("/store.js");
        return JSON.stringify({
            path: location.pathname,
            session: store.state.conversationId,
            page: store.state.page === null || store.state.page === undefined ? null : String(store.state.page.id ?? store.state.page),
            sheet: store.state.sheet?.type ?? null,
            grid: document.querySelector('[data-part="grid-page"]') !== null,
        });
    `);

/** The session `id` shown, its address too, and still so a second later: no step back owed by a layer undid it. */
async function stays(id: number, how: string): Promise<void> {
    const want = { path: `/s/${id}`, session: id, page: null, sheet: null, grid: false };

    await until(async () => JSON.stringify(await shown()) === JSON.stringify(want), `session ${id} shown (${how})`, 15_000).catch(async (error: unknown) => {
        console.log("shown:", JSON.stringify(await shown()), JSON.stringify(page.logs().slice(-8)));
        throw error;
    });
    await pause(1000);
    assert.deepEqual(await shown(), want, `still session ${id} a second later (${how})`);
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

    ada = await newSession(app);
    bo = await newSession(app);
    await app.commands.updateSession(ada, owner(app), { title: "Ada" });
    await app.commands.updateSession(bo, owner(app), { title: "Bo" });
    app.dataFor("grid").set(owner(app).id, "spots", { loose: { [`s${ada}`]: { x: 0, y: 0 }, [`s${bo}`]: { x: 460, y: 0 } } });

    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "back-route-ui-")), load: async () => undefined, save: () => {} });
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

/** A session's page, once a person has touched it: layers get history entries only after a first tap (back.js). */
async function openSession(id: number): Promise<void> {
    await page.navigate(`${base}/s/${id}`);
    await see(`return JSON.stringify((await import("/store.js")).store.state.conversationId === ${id} && document.querySelector("[data-part=boot]") === null)`, `session ${id}`, 20_000);
    await page.evaluate(`document.body.click(); return "true";`);
}

async function openGrid(): Promise<void> {
    await page.evaluate(`localStorage.setItem("pi-phone.grid.place", "loose"); return "true";`);
    await page.navigate(`${base}/?page=grid:main`);
    await see(`return JSON.stringify(document.querySelectorAll(".grid-world > [data-card]").length === 2)`, "the grid with its cards", 20_000);
    await page.evaluate(`document.querySelector('.grid-tools [aria-label="Show every card"]').click(); return "true";`);
    await pause(900);
    // That click was the page's first: its layers get history entries from now on.
    await see(GRID_FILLED, "the cards in sight filled");
}

test("the New session sheet's Open closes it and shows the new session, which stays (PP-751)", real, async () => {
    for (let round = 1; round <= ROUNDS; round++) {
        await openSession(ada);
        const before = new Set(app.sessions(owner(app)).map((each) => each.id));

        await page.evaluate(`(await import("/store.js")).openSheet({ type: "cwd", mode: "new" }); return "true";`);
        await see(exists('.folder-sheet .fp-buttons .button.primary:not([disabled])'), "the sheet, its folder listed", 15_000);
        await until(async () => (await depth()) === 1, "the sheet's step back");
        await page.click({ selector: ".folder-sheet .fp-buttons .button.primary" });
        await until(() => app.sessions(owner(app)).some((each) => !before.has(each.id)), "the new session", 15_000);

        const made = app.sessions(owner(app)).find((each) => !before.has(each.id))!;

        await stays(Number(made.id), `New session, round ${round}`);
    }
});

test("on a phone, Open the session in the bar of a card open over the whole screen shows its session, which stays (PP-740, PP-751)", real, async () => {
    for (let round = 1; round <= ROUNDS; round++) {
        await openGrid();
        const steps = await depth();
        const at = await inPage<{ x: number; y: number }>(`
            const box = document.querySelector('[data-card="s${bo}"]').getBoundingClientRect();
            return JSON.stringify({ x: box.left + box.width / 2, y: box.top + Math.min(box.height / 2, 24) });
        `);

        await page.tap(at);
        await see(exists('[data-part="grid-inside"] [data-part="grid-inside-open"]'), "the card over the whole screen");
        await until(async () => (await depth()) === steps + 1, "its step back");
        await page.click({ selector: '[data-part="grid-inside-open"]' });
        await stays(bo, `Open the session, round ${round}`);
    }
});

test("a Grid sheet closed by its Close, a session opened at once after: the session stays (PP-751)", real, async () => {
    for (let round = 1; round <= ROUNDS; round++) {
        await openGrid();
        const steps = await depth();

        await page.click({ selector: '[data-part="grid-activity-open"]' });
        await see(exists('[data-part="grid-activity"]'), "the Activity sheet");
        await until(async () => (await depth()) === steps + 1, "its step back");
        await page.click({ selector: '[data-part="grid-activity"] [data-part="grid-sheet-close"]' });
        // As the Grid opens a session (`pocket.openConversation`), while the sheet's step back is still owed.
        await page.evaluate(`(await import("/store.js")).navigate(${ada}); return "true";`);
        await stays(ada, `Close, then a session, round ${round}`);
    }
});
