// Computer control on Windows and macOS in a real browser (PP-692), with the stand-in computer-use driver
// (`test/support/fake-driver.ts`, run by pi-env's daemon) and the stand-in sign: Menu › Computer control lists each
// machine by its driver (installed, missing, or not the version pi-phone takes) with Check (what the driver reads: the
// app in front and those Pi never touches marked); the computer_control card names the driver and the real-mouse mode Pi
// asks for; the panel says when Pi's last action changed what is around it. With PHONE_SHOTS set to a folder,
// screenshots go there.
import { type App, cleanUp, cleanUpAll, lastText, newSession, openApp, owner, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import type { ComputerMachine } from "../src/server/computer-control.ts";
import { driverBackend } from "../src/server/computer/backend.ts";
import { DriverClients } from "../src/server/computer/driver-client.ts";
import { createHandler } from "../src/server/http.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { NO_ASK } from "./no-card.ts";

const skip = findBrowser() === undefined ? "no Chromium-based browser on this machine" : false;
const SHOTS = process.env.PHONE_SHOTS;
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("write a note on the laptop")) {
        return fauxAssistantMessage(
            [fauxToolCall("computer_control", { action: "start", machine: "laptop-01", apps: ["Notepad"], minutes: 10, real_mouse: true, reason: "Write today's note in Notepad." } as never)],
            { stopReason: "toolUse" },
        );
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `told: ${text.slice(0, 200)}` : "ok")]);
};
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let clients: DriverClients;
const connection = new Connection({ command: [localDaemon()] });

async function until(check: () => Promise<boolean> | boolean, what: string, timeoutMs = 20_000): Promise<void> {
    const started = Date.now();

    while (!(await check())) {
        if (Date.now() - started > timeoutMs) {
            const shown = page === undefined ? "" : await page.evaluate(`return JSON.stringify(document.body.innerText.slice(0, 3000))`).catch(() => "");

            throw new Error(`Timed out waiting for ${what}; the page shows: ${shown}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

before(async () => {
    if (skip) {
        return;
    }

    const folder = mkdtempSync(join(root, "computer-windows-ui-"));
    const machines: ComputerMachine[] = [
        { id: "w1", name: "laptop-01", platform: "windows", connected: true, tools: { "cu-driver": "pp.2" }, user: "Picassio" },
        { id: "w2", name: "office-pc", platform: "windows", connected: true, tools: {} },
        { id: "m1", name: "macbook", platform: "darwin", connected: true, tools: { "cu-driver": "pp.0" } },
    ];

    clients = new DriverClients({
        connection: () => connection,
        command: async () => ({ cwd: folder, argv: [process.execPath, join(import.meta.dirname, "support", "fake-driver.ts")], env: { FAKE_DRIVER_PICTURE: "real" } }),
    });
    app = await openApp(scriptedModel(route), join(root, "computer-windows-ui-data"), undefined, {
        computer: {
            machines: () => machines,
            launch: () => {
                throw new Error("nothing goes through ssh's shell on Windows");
            },
            driver: (machine) => driverBackend(clients, machine),
            open: async () => spawn(process.execPath, [join(import.meta.dirname, "support", "fake-ocu.ts"), "sign"], { stdio: ["pipe", "pipe", "pipe"] }),
            idleEndMs: 600_000,
            refreshMs: 60_000,
        },
    });
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "computer-windows-ui-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
});

after(() =>
    cleanUpAll(
        () => app?.computerControl.close(),
        () => clients?.close(),
        () => connection.close(),
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script)) as T;
const text = (selector: string) => inPage<string>(`return JSON.stringify(document.querySelector(${JSON.stringify(selector)})?.innerText ?? "")`);
const rows = () => inPage<string[]>(`return JSON.stringify([...document.querySelectorAll(".computer-control-sheet [data-part=computer-machine]")].map((each) => each.innerText))`);

async function shot(name: string): Promise<void> {
    if (SHOTS !== undefined) {
        mkdirSync(SHOTS, { recursive: true });
        await new Promise((resolve) => setTimeout(resolve, 400));
        writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
    }
}

test("Menu › Computer control: each Windows and Mac machine by its driver; Check says what the driver reads", { skip }, async () => {
    await page.setViewport(VIEWPORTS.mobile);
    await page.evaluate(`(await import("/store.js")).openSheet({ type: "computer-control" })`);
    await until(async () => (await rows()).length === 3, "the machines");
    const [laptop, office, mac] = await rows();

    assert.match(laptop!, /laptop-01\s+Windows · computer-use driver pp\.2/);
    assert.match(office!, /office-pc\s+Windows · computer-use driver not installed/);
    assert.match(mac!, /macbook\s+macOS · computer-use driver pp\.0: install it again/);
    assert.doesNotMatch((await rows()).join("\n"), /Set up|pi-phone's task|Remove/, "no task to set up any more");
    assert.match(await text(".computer-control-sheet"), /the Computer use driver on Windows and macOS, about 1 MB/);

    await page.evaluate(`[...document.querySelectorAll(".computer-control-sheet [data-part=computer-machine] .button")].find((each) => each.innerText === "Check").click()`);
    await until(async () => (await text("[data-part=computer-check]")) !== "", "what the driver reads");
    assert.equal(await text("[data-part=computer-check]"), "The driver reads: Untitled - Notepad, Calculator (in front), 1Password (never), Registry Editor (never)");
    await shot("computer-driver-menu-390");
    await page.evaluate(`(await import("/store.js")).closeSheet()`);
});

test("the card names the driver and the real-mouse mode; the panel says what Pi's last action changed around it", { skip }, async () => {
    const id = Number(await newSession(app));

    await app.commands.submit(id as never, owner(app), { text: "write a note on the laptop", requestId: crypto.randomUUID() });
    await until(() => app.approvals.forConversation(id as never).length > 0, "the card", 30_000);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => (await text(".phone-control-card")) !== "", "the card on a phone");
    const card = await text(".phone-control-card");

    assert.match(card, /Let Pi use laptop-01 for 10 minutes\?/);
    assert.match(card, /laptop-01\s+Windows · computer-use driver pp\.2/);
    assert.match(card, /Untitled - Notepad\s+Notepad/);
    assert.match(await text("[data-part=computer-real-mouse]"), /^Pi also asks to click, which you may notice: a window may come to the front, the pointer may move\.$/);
    assert.match(card, /Pi reads these windows and presses, types and scrolls only in them/);
    await shot("computer-driver-card-390");
    await page.evaluate(`document.querySelector(".phone-control-card .button.primary").click()`);
    await until(() => app.computerControl.view().length === 1, "the session started");

    const session = app.computerControl.sessionOfConversation(id)!;

    assert.equal(session.realMouse, true);
    await app.computerControl.screen(session, "Notepad");
    // Raise is done, but it brings the window above others: the panel says so.
    await app.computerControl.act(session, undefined, { op: "press", label: "Raise" }, NO_ASK).catch(() => undefined);
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/s/${id}`);
    await page.evaluate(`document.querySelector("[data-part=computer-panel]") || document.querySelector(".topbar button[title=\\"Pi's computer\\"]").click()`);
    await until(async () => (await text("[data-part=computer-moved]")) !== "", "the panel's note");
    assert.equal(await text("[data-part=computer-moved]"), "Pi's last action changed what is around it: the windows' order changed.");
    await shot("computer-driver-panel-1280");
    // An action that changes nothing around it takes the note away.
    await app.computerControl.act(session, undefined, { op: "press", label: "Save", role: "Button" }, NO_ASK);
    await until(async () => (await text("[data-part=computer-moved]")) === "", "the note gone");
    await app.computerControl.end("w1", "test over");
});
