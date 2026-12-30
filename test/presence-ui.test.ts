// Who else looks at a session, live in a real Chromium with two devices (PP-732, presence from references): the owner's
// phone and laptop (two browser contexts, each signed in: two devices) on one session, then a guest. The phone's people
// button says the session is open on two of the owner's devices; the laptop's reload (its link drops and comes back) shows
// nothing there; the laptop leaving shows once, about 3 s later; a guest shows at once. With PHONE_SHOTS, pictures at
// 390, 1280 and 1920 px go there.
import { type App, cleanUp, cleanUpAll, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { sessionRef } from "../src/server/references.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;
const SHOTS = process.env.PHONE_SHOTS;

let app: App;
let server: Server;
let browsers: Browsers;
let phone: BrowserPage;
let laptop: BrowserPage;
let base = "";
let session: ConversationId;

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function inPage<T>(page: BrowserPage, script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

/** What a page's people button says, and whether it is quiet. */
const button = (page: BrowserPage) =>
    inPage<{ label: string | null; quiet: boolean } | null>(
        page,
        `const b = document.querySelector(".people-button"); return JSON.stringify(b && { label: b.getAttribute("aria-label"), quiet: b.classList.contains("quiet") });`,
    );

before(async () => {
    if (chromium === undefined) {
        return;
    }

    app = await openApp(scriptedModel());
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "presence-ui-")), load: async () => undefined, save: () => {} });
    session = await newSession(app);
    phone = await browsers.open(1);
    await phone.setViewport(VIEWPORTS.mobile);
    await phone.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    laptop = await browsers.open(2);
    await laptop.setViewport(VIEWPORTS.desktop);
    await laptop.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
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

test("two devices of the owner on a session: one person, two devices; a reload shows nothing; leaving shows once after 3 s", real, async () => {
    await phone.navigate(`${base}/s/${session}`);
    await until(async () => (await button(phone)) !== null, "the phone's people button", 20_000);
    assert.equal((await button(phone))?.quiet, true, "alone on one device: quiet");

    await laptop.navigate(`${base}/s/${session}`);
    await until(async () => (await button(phone))?.label === "Chat · open on 2 of your devices", "the phone sees the laptop", 20_000);
    assert.equal((await button(phone))?.quiet, false);
    assert.deepEqual(
        app.references.people(sessionRef(session)).map((person) => [person.id, person.tabs, person.devices]),
        [[owner(app).id, 2, 2]],
        "one person, two tabs on two devices",
    );

    // Every value the phone shows from now on, as it changes.
    await phone.evaluate(`const { store } = await import("/store.js");
        const devicesOf = (state) => state.presence.find((person) => person.id === state.me?.id)?.devices;
        window.seenDevices = [devicesOf(store.state)];
        store.subscribe((state) => {
            const devices = devicesOf(state);
            if (window.seenDevices.at(-1) !== devices) window.seenDevices.push(devices);
        });
        "null";`);
    const seen = () => inPage<unknown[]>(phone, `return JSON.stringify(window.seenDevices)`);

    assert.deepEqual(await seen(), [2]);

    // The laptop reloads: its link drops, the server says so at once, and it comes back as a new link.
    await laptop.navigate(`${base}/s/${session}`);
    await until(() => app.references.people(sessionRef(session))[0]?.devices === 2, "the laptop back", 20_000);
    await settle(3500);
    assert.deepEqual(await seen(), [2], "the reload did not show on the phone");

    if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });

        for (const [width, height] of [[390, 844], [1280, 800], [1920, 1080]] as const) {
            await phone.setViewport({ width, height, scale: 1, mobile: width < 600 });
            await settle(400);
            writeFileSync(join(SHOTS, `presence-two-devices-${width}.png`), Buffer.from((await phone.screenshot()).data, "base64"));
        }

        await phone.setViewport(VIEWPORTS.mobile);
    }

    // The laptop leaves the session: shown about 3 s later, once.
    const left = Date.now();

    await laptop.navigate("about:blank");
    await until(() => app.references.people(sessionRef(session))[0]?.devices === 1, "the server knows at once", 10_000);
    await settle(1500);
    assert.deepEqual(await seen(), [2], "not yet: under 3 s");
    await until(async () => (await seen()).length > 1, "the departure shows", 10_000);
    const shownAfter = Date.now() - left;

    await settle(500);
    assert.deepEqual(await seen(), [2, 1], "once");
    assert.ok(shownAfter >= 2900, `shown after ${shownAfter} ms`);
    await until(async () => (await button(phone))?.quiet === true, "quiet again");
});

test("a guest who opens the session shows on the owner's phone at once", real, async () => {
    const guest = app.config.addUser("Alex", "guest", [String(session)]);
    const theirs = await browsers.open(3);

    try {
        await theirs.setViewport(VIEWPORTS.desktop);
        await theirs.navigate(`${base}/login?token=${encodeURIComponent(guest.token)}`);
        await theirs.navigate(`${base}/s/${session}`);
        await until(async () => (await button(phone))?.label === "Chat with Alex", "the phone sees the guest", 20_000);

        if (SHOTS !== undefined) {
            writeFileSync(join(SHOTS, "presence-guest-390.png"), Buffer.from((await phone.screenshot()).data, "base64"));
        }
    } finally {
        await theirs.navigate("about:blank");
        app.config.removeUser(guest.user.id);
    }
});
