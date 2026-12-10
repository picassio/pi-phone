// The Browser panel's frame takes the page's own shape (PP-627). The owner, build #584: Pi's browser attached to a Chrome
// on the laptop whose window is 988 px wide, and the panel drew it in a phone-shaped frame (about 500 × 1040 on a wide
// screen), squashed and blurred, saying "Pi is not browsing now." while a run used the tab. Here, at a phone's, a
// laptop's and a large screen's width: the frame has the window's aspect (within 2%), is as wide as the panel lets it
// be, a tap lands where it was made, and the status line says Pi works while its run does.
import { type App, cleanUp, cleanUpAll, newSession, openApp, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { type Viewport, VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const FRAME = ".pb-frame";
/** The attached Chrome's window on the owner's laptop. */
const WINDOW = { width: 988, height: 742 };

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let session: ConversationId;

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    session = await newSession(app);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "browser-panel-size-ui-")), load: async () => undefined, save: () => {} });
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

/**
 * The session open at `viewport` with its browser panel showing the attached window (`WINDOW`), taken over or not. No
 * browser runs: the panel's requests are answered in the page, what it sends the page kept in `window.sent`, and
 * `window.showBrowser(patch)` sets its state again.
 */
async function panelAt(viewport: Viewport): Promise<void> {
    await page.setViewport(viewport);
    await page.navigate(`${base}/s/${Number(session)}`);
    await until(async () => await inPage<boolean>(`return JSON.stringify(document.querySelector(".composer textarea") !== null)`), "the session", 20_000);
    await page.evaluate(`
        const { setPiBrowser } = await import("/store.js");
        const { setBrowserOpen } = await import("/browser-panel.js");
        window.browserState = {
            session: ${Number(session)}, place: "phone", where: "the phone", open: true, takenOver: true, doing: null,
            url: "https://abrahamjuliot.github.io/creepjs/", title: "CreepJS", tabs: [{ url: "https://abrahamjuliot.github.io/creepjs/", title: "CreepJS" }], tab: 0,
            viewport: ${JSON.stringify(WINDOW)}, size: "phone", pictureError: null, windowInUse: false,
            attached: "Chrome stealth-622 (pi-phone profile copy) on tualh-laptop",
        };
        const fetched = window.fetch;

        window.sent = [];
        window.fetch = async (input, init) => {
            const url = String(input);

            if (url.includes("/browser/input")) {
                window.sent.push(JSON.parse(init.body));

                return Response.json({ editable: false, password: false });
            }

            if (/^api\\/browser(\\/watch)?\\?/.test(url)) {
                return Response.json(window.browserState);
            }

            return fetched(input, init);
        };
        window.showBrowser = (patch = {}) => {
            window.browserState = { ...window.browserState, ...patch };
            setPiBrowser(window.browserState);
        };
        setBrowserOpen(true);
    `);
    // The panel's own first look (closed, from the server) may land after the state set here: set it until it stays.
    let stayed = 0;

    await until(async () => {
        const shown = await inPage<boolean>(`
            window.showBrowser();
            await new Promise((resolve) => setTimeout(resolve, 300));

            return JSON.stringify(document.querySelector(${JSON.stringify(`${FRAME}.live canvas`)}) !== null);
        `);

        stayed = shown ? stayed + 1 : 0;

        return stayed >= 2;
    }, "the live picture");
}

type Box = { left: number; top: number; width: number; height: number };

const frameBox = () =>
    inPage<{ frame: Box; body: Box }>(`
        const box = (element) => { const b = element.getBoundingClientRect(); return { left: b.left, top: b.top, width: b.width, height: b.height }; };

        return JSON.stringify({ frame: box(document.querySelector(${JSON.stringify(FRAME)})), body: box(document.querySelector(".pb-body")) });
    `);

for (const [name, viewport] of [
    ["a phone", VIEWPORTS.mobile],
    ["a laptop", VIEWPORTS.desktop],
    ["a large screen", { width: 1920, height: 1080, scale: 1, mobile: false }],
] as const) {
    test(`at ${name}'s width (${viewport.width} px): the frame has the attached window's shape, as wide as the panel lets it be, and a tap lands where it was made`, real, async () => {
        await panelAt(viewport);

        const { frame, body } = await frameBox();
        const want = WINDOW.width / WINDOW.height;
        const got = frame.width / frame.height;

        assert.ok(Math.abs(got - want) / want < 0.02, `the frame is ${frame.width.toFixed(1)} × ${frame.height.toFixed(1)} (${got.toFixed(3)}), the window ${want.toFixed(3)}`);
        // Fitted to the panel's body (12 px padding each side): its width or its height is all there is.
        const room = { width: body.width - 24, height: body.height - 24 };

        assert.ok(frame.width <= room.width + 1 && frame.height <= room.height + 1, `inside the panel: ${JSON.stringify({ frame, room })}`);
        assert.ok(frame.width >= room.width - 2 || frame.height >= room.height - 2, `as big as the panel lets it be, not capped at a phone's 460 px: ${JSON.stringify({ frame, room })}`);

        if (process.env.PHONE_SHOTS !== undefined) {
            writeFileSync(join(process.env.PHONE_SHOTS, `browser-panel-${viewport.width}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
        }

        // A tap a quarter across and half down the picture: there in the window's CSS pixels.
        await page.evaluate(`
            const picture = document.querySelector(${JSON.stringify(`${FRAME}.live canvas`)});
            const box = picture.parentElement.getBoundingClientRect();

            picture.dispatchEvent(new MouseEvent("click", { clientX: box.left + box.width / 4, clientY: box.top + box.height / 2, bubbles: true }));
        `);
        await until(async () => (await inPage<unknown[]>(`return JSON.stringify(window.sent)`)).length === 1, "the tap sent");

        const [tap] = await inPage<{ type: string; x: number; y: number }[]>(`return JSON.stringify(window.sent)`);

        assert.equal(tap!.type, "tap");
        assert.ok(Math.abs(tap!.x - WINDOW.width / 4) <= 1 && Math.abs(tap!.y - WINDOW.height / 2) <= 1, `at ${tap!.x},${tap!.y}, made at ${WINDOW.width / 4},${WINDOW.height / 2}`);
    });
}

test("a phone-sized page keeps a phone's frame, at most 460 px wide, on a large screen", real, async () => {
    await panelAt({ width: 1920, height: 1080, scale: 1, mobile: false });
    await page.evaluate(`window.showBrowser({ viewport: { width: 412, height: 860 }, attached: null })`);
    await until(async () => (await frameBox()).frame.width < 470, "the phone's frame");

    const { frame } = await frameBox();

    assert.ok(Math.abs(frame.width / frame.height - 412 / 860) / (412 / 860) < 0.02, JSON.stringify(frame));
    assert.ok(frame.width <= 460.5, `${frame.width}`);
});

test("the status line: Pi's run at work between its steps on the page says so, not \"Pi is not browsing now.\"", real, async () => {
    await panelAt(VIEWPORTS.desktop);

    const status = () => inPage<string>(`return JSON.stringify(document.querySelector(".pb-status").innerText.trim())`);
    const run = (busy: boolean) => page.evaluate(`
        const { store } = await import("/store.js");

        store.set((state) => ({ view: { ...state.view, live: { ...state.view.live, busy: ${busy} } } }));
    `);

    await page.evaluate(`window.showBrowser({ takenOver: false })`);
    await run(true);
    await until(async () => (await status()) === "Pi is working: the page waits for its next step.", "working, between steps");

    await page.evaluate(`window.showBrowser({ doing: "Clicking [3] Search" })`);
    await until(async () => (await status()) === "Clicking [3] Search", "what Pi does on the page");

    await page.evaluate(`window.showBrowser({ doing: null })`);
    await run(false);
    await until(async () => (await status()) === "Pi is not browsing now.", "not browsing, the run over");
});
