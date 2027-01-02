// Computer control in a real browser (PP-178), with stand-in machines whose computer-use drivers are the stand-in driver
// (`test/support/fake-driver.ts`, run by pi-env's daemon: the Linux driver on sandbox-01, PP-694, the Windows one on
// laptop-01, PP-692) and the stand-in window on the machine (`fake-sign.ts`): the computer_control card shows the
// machine and its driver, the apps and the minutes Pi asked for, fits a phone, and Approve and start starts the session;
// the top bar's monitor button opens Pi's computer, the browser panel's parts: the windows as tabs, the picture with the
// box on what Pi pressed, the minutes left and Stop, and a line when Pi's last action changed what is around it; Take
// over makes a tap a click and refuses Pi; Menu › Computer control lists each machine by its driver (installed,
// missing, or not the version pi-phone takes), Linux's desktop setup line, Check (what the driver reads), keeps the
// Never list and stops the session. With PHONE_SHOTS set to a folder, screenshots at 390 and 1280 px go there.
import { type App, cleanUp, cleanUpAll, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
import { CU_DRIVER_TOOL } from "../src/server/machine-tools.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { NO_ASK } from "./no-card.ts";

const skip = findBrowser() === undefined ? "no Chromium-based browser on this machine" : false;
const SHOTS = process.env.PHONE_SHOTS;
const FAKE = join(import.meta.dirname, "support", "fake-driver.ts");
const SIGN = join(import.meta.dirname, "support", "fake-sign.ts");
const VERSION = CU_DRIVER_TOOL.version;

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("write a note on the sandbox")) {
        return fauxAssistantMessage(
            [fauxToolCall("computer_control", { action: "start", machine: "sandbox-01", apps: ["Notepad", "Calculator"], minutes: 15, follow: true, reason: "Write today's note in Notepad and save it." } as never)],
            { stopReason: "toolUse" },
        );
    }

    if (role === "user" && text.endsWith("write a note on the laptop")) {
        return fauxAssistantMessage(
            [fauxToolCall("computer_control", { action: "start", machine: "laptop-01", apps: ["Notepad"], minutes: 10, real_mouse: true, reason: "Write today's note in Notepad." } as never)],
            { stopReason: "toolUse" },
        );
    }

    if (role === "user" && text.endsWith("sign me in on the sandbox")) {
        return fauxAssistantMessage([fauxToolCall("computer_sign_in", { username: 1, password: 4 } as never)], { stopReason: "toolUse" });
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
/** Every request the sandbox's stand-in driver got, one JSON line each (`FAKE_DRIVER_LOG`). */
let driverLog = "";
const driverCalls = (): Record<string, unknown>[] =>
    readFileSync(driverLog, "utf8")
        .split("\n")
        .filter((line) => line !== "")
        .map((line) => JSON.parse(line) as Record<string, unknown> | string)
        .filter((each): each is Record<string, unknown> => typeof each === "object" && each.do !== "ping");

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

    const folder = mkdtempSync(join(root, "computer-ui-"));
    const machines: ComputerMachine[] = [
        { id: "m1", name: "sandbox-01", platform: "linux", connected: true, tools: { "cu-driver": VERSION } },
        { id: "w1", name: "laptop-01", platform: "windows", connected: true, tools: { "cu-driver": VERSION }, user: "Picassio" },
        { id: "w2", name: "office-pc", platform: "windows", connected: true, tools: {} },
        { id: "d1", name: "macbook", platform: "darwin", connected: true, tools: { "cu-driver": "pp.0" } },
    ];

    driverLog = join(folder, "driver.jsonl");
    writeFileSync(driverLog, "");
    clients = new DriverClients({
        connection: () => connection,
        command: async (machine) => ({
            cwd: folder,
            argv: [process.execPath, FAKE],
            env: { FAKE_DRIVER_PICTURE: "real", ...(machine === "m1" ? { FAKE_DRIVER_SYSTEM: "linux", FAKE_DRIVER_LOG: driverLog } : {}) },
        }),
    });
    app = await openApp(scriptedModel(route), join(root, "computer-ui-data"), undefined, {
        computer: {
            machines: () => machines,
            driver: (machine) => driverBackend(clients, machine),
            open: async () => spawn(process.execPath, [SIGN], { stdio: ["pipe", "pipe", "pipe"] }),
            idleEndMs: 600_000,
            refreshMs: 3000,
        },
    });
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "computer-ui-browser-")), load: async () => undefined, save: () => {} });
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
/** A point of the panel's picture, by the window's own points (the picture is 800 x 600 of them). */
const pictureAt = (x: number, y: number) =>
    inPage<{ x: number; y: number }>(`
        const box = document.querySelector("[data-part=computer-panel] .pb-frame img").getBoundingClientRect();

        return JSON.stringify({ x: box.left + box.width * (${x} / 800), y: box.top + box.height * (${y} / 600) });
    `);

async function shot(name: string): Promise<void> {
    if (SHOTS === undefined) {
        return;
    }

    mkdirSync(SHOTS, { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    writeFileSync(join(SHOTS, `${name}.jpg`), Buffer.from((await page.screenshot()).data, "base64"));
}

test("Menu › Computer control: each machine by its driver, Linux's setup line; Check says what the driver reads", { skip }, async () => {
    await page.setViewport(VIEWPORTS.mobile);
    await page.evaluate(`(await import("/store.js")).openSheet({ type: "computer-control" })`);
    await until(async () => (await rows()).length === 4, "the machines");
    const [sandbox, laptop, office, mac] = await rows();

    assert.match(sandbox!, new RegExp(`sandbox-01\\s+Linux · computer-use driver ${VERSION.replace(".", "\\.")}`));
    assert.match(laptop!, new RegExp(`laptop-01\\s+Windows · computer-use driver ${VERSION.replace(".", "\\.")}`));
    assert.match(office!, /office-pc\s+Windows · computer-use driver not installed/);
    assert.match(mac!, /macbook\s+macOS · computer-use driver pp\.0: install it again/);
    assert.doesNotMatch((await rows()).join("\n"), /\bocu\b|Set up|pi-phone's task/, "no ocu, no task to set up");
    assert.match(await text(".computer-control-sheet"), /the Computer use driver, about 2 MB, on Linux, Windows and macOS/);
    // The setup line is Linux's alone.
    assert.equal(await inPage<number>(`return JSON.stringify(document.querySelectorAll(".computer-control-sheet [data-part=computer-machine] input.mono").length)`), 1);
    assert.match(sandbox!, /Before the driver starts \(one shell line, for its desktop\)/);

    await page.evaluate(`[...document.querySelectorAll(".computer-control-sheet [data-part=computer-machine]")][1].querySelector(".button").click()`);
    await until(async () => (await text("[data-part=computer-check]")) !== "", "what the driver reads");
    assert.equal(await text("[data-part=computer-check]"), "The driver reads: Untitled - Notepad, Calculator (in front), 1Password (never), Registry Editor (never)");
    await shot("computer-menu-390");
    await page.evaluate(`(await import("/store.js")).closeSheet()`);
});

test("the card, the panel with its picture and box, take over, and Menu › Computer control's Never list and Stop", { skip }, async () => {
    const id = Number(await newSession(app));

    await app.commands.submit(id as never, owner(app), { text: "write a note on the sandbox", requestId: crypto.randomUUID() });
    await until(() => app.approvals.forConversation(id as never).length > 0, "the card", 30_000);

    // The card on a phone: the machine and its driver, the apps with their names, the minutes Pi asked for, no picker.
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => (await text(".phone-control-card")) !== "", "the card on a phone");
    const card = await text(".phone-control-card");

    assert.match(card, /Let Pi use sandbox-01 for 15 minutes\?/);
    assert.match(card, /Write today's note in Notepad and save it\./);
    assert.match(card, new RegExp(`sandbox-01\\s+Linux · computer-use driver ${VERSION.replace(".", "\\.")}`));
    assert.match(card, /Untitled - Notepad\s+Notepad/);
    assert.match(card, /and the windows these open while Pi works in them/);
    assert.match(card, /15 minutes, from when you approve\s+as Pi asked; for more, Pi asks again/);
    assert.equal(await inPage<number>(`return JSON.stringify(document.querySelectorAll(".phone-control-card input, .phone-control-card select").length)`), 0, "no minutes picker");
    const fits = await inPage<{ right: number; column: number; page: number; screen: number }>(`
        const box = document.querySelector(".phone-control-card").getBoundingClientRect();

        return JSON.stringify({ right: box.right, column: document.querySelector(".phone-control-card").parentElement.getBoundingClientRect().right, page: document.documentElement.scrollWidth, screen: innerWidth });
    `);

    assert.ok(fits.right <= fits.column + 1 && fits.page <= fits.screen, JSON.stringify(fits));
    await shot("computer-card-390");
    await until(async () => inPage<boolean>(`return JSON.stringify(document.querySelector(".phone-control-card .button.primary")?.disabled === false)`), "Approve enabled");
    await page.evaluate(`document.querySelector(".phone-control-card .button.primary").click()`);
    await until(() => app.computerControl.view().length === 1, "the session started");

    // Pi reads the window and presses Save: the panel's picture shows the box on it.
    const session = app.computerControl.sessionOfConversation(id)!;

    await app.computerControl.screen(session, "Notepad");
    await app.computerControl.act(session, undefined, { op: "type", index: 1, text: "Tuan", replace: true }, NO_ASK);
    await app.computerControl.act(session, undefined, { op: "press", index: 2 }, NO_ASK);

    // On a desktop: the top bar's monitor button opens the panel beside the conversation.
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => inPage<boolean>(`return JSON.stringify(document.querySelector(".topbar button[title=\\"Pi's computer\\"]") !== null)`), "the monitor button");
    // On a wide screen the panel may already have opened by itself (Pi acted a moment ago): the button would then close it.
    await page.evaluate(`document.querySelector("[data-part=computer-panel]") || document.querySelector(".topbar button[title=\\"Pi's computer\\"]").click()`);
    await until(async () => (await text("[data-part=computer-panel]")) !== "", "the panel");
    await until(async () => inPage<boolean>(`return JSON.stringify(document.querySelector("[data-part=computer-panel] .pb-frame img") !== null)`), "the picture");
    const panel = await text("[data-part=computer-panel]");

    assert.match(panel, /Pi's computer/);
    assert.match(panel, /sandbox-01 · Untitled - Notepad/);
    assert.match(panel, /Untitled - Notepad\s+Calculator/, "the windows as tabs");
    assert.match(panel, /This session · 1[45] min left/);
    await until(async () => /press \[2\]/.test(await text("[data-part=computer-panel] .cu-hit-tag")), "the box on Save");
    await shot("computer-panel-1280");

    // Take over: Pi waits; a tap is a click at that point of the picture.
    await page.evaluate(`[...document.querySelectorAll("[data-part=computer-panel] .button")].find((each) => each.innerText === "Take over").click()`);
    await until(async () => (await text("[data-part=computer-panel] .pb-status")).includes("You have the window"), "taken over");
    await assert.rejects(app.computerControl.screen(session, "Notepad"), /The owner took the computer over/);
    const middle = await pictureAt(400, 290);

    await page.evaluate(`
        const image = document.querySelector("[data-part=computer-panel] .pb-frame img");

        image.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: ${middle.x}, clientY: ${middle.y} }));
    `);
    await until(async () => (await text("[data-part=computer-panel] .pb-takeover")).includes("a password field too: what you type there is never shown to Pi"), "the take-over bar");
    await shot("computer-takeover-1280");
    await page.evaluate(`[...document.querySelectorAll("[data-part=computer-panel] .button")].find((each) => each.innerText === "Hand back").click()`);
    await until(async () => !(await text("[data-part=computer-panel] .pb-status")).includes("You have the window"), "handed back");

    // On a phone the panel covers the screen.
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => (await text("[data-part=computer-panel]")) !== "", "the panel on a phone");
    await shot("computer-panel-390");

    // Taken over on a phone, with a finger: a tap on the picture brings the keyboard up (the hidden field takes the focus),
    // and it stays up through the taps that follow and while pictures and the panel's status come, so what the phone's
    // keyboard types gets there. A press on the picture never takes the focus from the field, not even for a moment: on
    // a phone, the keyboard goes when the focus leaves a text field.
    // Where the button is once the panel has come in: it slides over the conversation, so a point read during that moves.
    const takeOverAt = () => inPage<{ x: number; y: number }>(`const b = [...document.querySelectorAll("[data-part=computer-panel] .button")].find((each) => each.innerText === "Take over").getBoundingClientRect(); return JSON.stringify({ x: b.x + b.width / 2, y: b.y + b.height / 2 })`);
    let at = await takeOverAt();

    for (let still = 0; still < 3; ) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const now = await takeOverAt();

        still = now.x === at.x && now.y === at.y ? still + 1 : 0;
        at = now;
    }

    await page.tap(at);
    await until(async () => inPage<boolean>(`return JSON.stringify(document.querySelector("[data-part=computer-panel] .pb-capture") !== null && document.querySelector("[data-part=computer-panel] .pb-frame img") !== null)`), "taken over on a phone");
    const clicks = () => driverCalls().filter((each) => each.do === "click").length;
    const focused = () => inPage<string>(`return JSON.stringify(document.activeElement?.className ?? "")`);
    const before = clicks();

    await page.evaluate(`
        window.__left = [];
        document.addEventListener("focusout", (event) => event.target.matches(".pb-capture") && __left.push(event.relatedTarget?.className ?? null), true);
    `);
    // Elsewhere first (the Save button), then the text.
    await page.tap(await pictureAt(740, 15));
    await until(() => clicks() > before, "the first tap as the driver's click");
    assert.equal(await focused(), "pb-capture", "the keyboard's field has the focus after a tap");
    await page.tap(await pictureAt(400, 290));
    await until(() => clicks() > before + 1, "the tap on the text as the driver's click");
    assert.equal(await focused(), "pb-capture", "the keyboard's field has the focus after the next tap");
    // A new picture, and the panel's status.
    const pictures = driverCalls().filter((each) => each.do === "screenshot").length;

    await app.computerControl.setTab(session.session, "Notepad");
    await until(() => driverCalls().filter((each) => each.do === "screenshot").length > pictures, "a new picture");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(await focused(), "pb-capture", "the keyboard's field keeps the focus as pictures and status come");
    assert.deepEqual(await inPage<unknown[]>(`return JSON.stringify(__left)`), [], "the field never lost the focus");
    await page.input([{ type: "text", text: "abc" }]);
    await until(() => driverCalls().some((each) => each.do === "type" && each.text === "abc"), "what the keyboard typed as the driver's type");
    const capture = () => inPage<{ type: string; autocomplete: string }>(`const field = document.querySelector("[data-part=computer-panel] .pb-capture"); return JSON.stringify({ type: field.type, autocomplete: field.autocomplete })`);

    assert.deepEqual(await capture(), { type: "text", autocomplete: "off" });
    // The password field (the owner may type their own there): the keyboard stays, in password mode, and what they type
    // reaches the driver.
    const tapped = clicks();

    await page.tap(await pictureAt(150, 575));
    await until(() => clicks() > tapped, "the tap on the password field as the driver's click");
    await until(async () => (await capture()).type === "password", "the keyboard's field in password mode");
    assert.deepEqual(await capture(), { type: "password", autocomplete: "new-password" });
    assert.equal(await focused(), "pb-capture", "the keyboard's field keeps the focus over a password field");
    assert.deepEqual(await inPage<unknown[]>(`return JSON.stringify(__left)`), [], "the field never lost the focus over a password field");
    await page.input([{ type: "text", text: "owner-pw-9" }]);
    await until(() => driverCalls().some((each) => each.do === "type" && each.text === "owner-pw-9"), "the password as the driver's type");
    assert.equal(driverCalls().find((each) => each.do === "type" && each.text === "owner-pw-9")?.mayDisturb, true);
    assert.ok(!(await inPage<string>(`return JSON.stringify(document.body.innerText + document.querySelector("[data-part=computer-panel] .pb-capture").value)`)).includes("owner-pw-9"), "nothing typed stays on the page");
    await page.evaluate(`[...document.querySelectorAll("[data-part=computer-panel] .button")].find((each) => each.innerText === "Hand back").click()`);
    await until(async () => !(await text("[data-part=computer-panel] .pb-status")).includes("You have the window"), "handed back on a phone");

    // Menu › Computer control: the machine and its session, the Never list kept by the owner, Stop.
    await page.evaluate(`
        sessionStorage.removeItem("pocket.piComputer");
        (await import("/store.js")).openSheet({ type: "computer-control" });
    `);
    // innerText as shown: the section titles are in capitals.
    await until(async () => (await text(".computer-control-sheet")).toLowerCase().includes("never these apps"), "the sheet");
    const sheet = await text(".computer-control-sheet");

    // Its end in clockTime's form: the time, after the date when it falls on another day (a run near midnight).
    assert.match(sheet, new RegExp(`sandbox-01\\s+Linux · computer-use driver ${VERSION.replace(".", "\\.")} · in use by session #\\d+ until (?:[A-Z][a-z]{2} \\d{1,2} )?\\d{1,2}:\\d\\d`));
    assert.match(sheet, /Banking and payment apps/);
    assert.match(sheet, /Password managers and authenticators/);
    await page.evaluate(`[...document.querySelectorAll(".computer-control-sheet button.chip")].find((each) => each.innerText.includes("Add")).click()`);
    await until(async () => inPage<boolean>(`return JSON.stringify(document.querySelector(".computer-control-sheet form input") !== null)`), "the field");
    await page.evaluate(`
        const input = document.querySelector(".computer-control-sheet form input");

        input.value = "Outlook";
        input.dispatchEvent(new Event("input", { bubbles: true }));
    `);
    // The form submits with the name once it is drawn with it.
    await new Promise((resolve) => setTimeout(resolve, 200));
    await page.evaluate(`document.querySelector(".computer-control-sheet form").requestSubmit()`);
    await until(() => app.computerControl.neverList().own.some((each) => each.label === "Outlook"), "Outlook on the Never list");
    await shot("computer-sheet-390");
    await page.evaluate(`[...document.querySelectorAll(".computer-control-sheet [data-part=computer-machine] .button")].find((each) => each.innerText === "Stop").click()`);
    await until(() => app.computerControl.view().length === 0, "stopped");
    await page.evaluate(`(await import("/store.js")).closeSheet()`);
});

// computer_sign_in's card (PP-183): the app and the machine, the fields in the app's own words, Remember; what the owner
// types goes into the window, typed by the driver, and stays nowhere on the page or in what Pi was told.
test("computer_sign_in's card on a phone: fixed labels, the values into the window through the driver, none of them on the page", { skip }, async () => {
    await app.computerControl.end("m1", "the test before");
    const id = Number(await newSession(app));
    const start = await app.commands.submit(id as never, owner(app), { text: "write a note on the sandbox", requestId: crypto.randomUUID() });

    await until(() => app.approvals.forConversation(id as never).length > 0, "the control card", 30_000);
    await app.answerApproval(app.approvals.forConversation(id as never)[0]!.id, true, owner(app));
    await (await app.harness.submission(start.submissionId, context))!.wait(context);
    const session = app.computerControl.sessionOfConversation(id)!;

    // Pi read the window (its numbers), then asks.
    await app.computerControl.screen(session, "Notepad");
    const asked = await app.commands.submit(id as never, owner(app), { text: "sign me in on the sandbox", requestId: crypto.randomUUID() });

    await until(() => app.approvals.forConversation(id as never).length > 0, "the sign-in card", 30_000);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => (await text(".computer-sign-in-card")) !== "", "the card on a phone");
    const card = await text(".computer-sign-in-card");

    assert.match(card, /Sign in to Untitled - Notepad on sandbox-01/);
    assert.match(card, /What you type goes into the window on the computer; Pi never sees it\./);
    assert.match(card, /Remember in Secrets for next time/);
    assert.match(card, /Not now/);
    assert.deepEqual(
        await inPage<{ type: string; placeholder: string; autocomplete: string }[]>(`return JSON.stringify([...document.querySelectorAll(".computer-sign-in-card form input:not([type=checkbox])")].map((each) => ({ type: each.type, placeholder: each.placeholder, autocomplete: each.autocomplete })))`),
        [
            { type: "text", placeholder: "Username", autocomplete: "username" },
            { type: "password", placeholder: "Password", autocomplete: "current-password" },
        ],
    );
    const primary = () => inPage<{ text: string; disabled: boolean }>(`const b = document.querySelector(".computer-sign-in-card .button.primary"); return JSON.stringify({ text: b.innerText, disabled: b.disabled })`);

    assert.deepEqual(await primary(), { text: "Sign in", disabled: true }, "Sign in waits for both fields");
    const fits = await inPage<{ right: number; column: number; page: number; screen: number }>(`
        const box = document.querySelector(".computer-sign-in-card").getBoundingClientRect();

        return JSON.stringify({ right: box.right, column: document.querySelector(".computer-sign-in-card").parentElement.getBoundingClientRect().right, page: document.documentElement.scrollWidth, screen: innerWidth });
    `);

    assert.ok(fits.right <= fits.column + 1 && fits.page <= fits.screen, JSON.stringify(fits));
    await shot("computer-sign-in-390");
    await page.evaluate(`
        const [user, password] = document.querySelectorAll(".computer-sign-in-card form input:not([type=checkbox])");

        user.value = "ui-user@example.test";
        user.dispatchEvent(new Event("input", { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 100));
        password.value = "ui-pass-31337";
        password.dispatchEvent(new Event("input", { bubbles: true }));
    `);
    await until(async () => !(await primary()).disabled, "Sign in enabled");
    await page.evaluate(`document.querySelector(".computer-sign-in-card .button.primary").click()`);
    await until(
        () =>
            driverCalls().some((each) => each.do === "type" && each.ref === "e1" && each.text === "ui-user@example.test" && each.replace === true) &&
            driverCalls().some((each) => each.do === "type" && each.ref === "e4" && each.text === "ui-pass-31337" && each.replace === true),
        "both values as the driver's type",
    );
    await (await app.harness.submission(asked.submissionId, context))!.wait(context);
    await until(async () => (await text(".computer-sign-in-card")) === "", "the card answered");
    const shown = await inPage<string>(`return JSON.stringify(document.body.innerText + [...document.querySelectorAll("input")].map((each) => each.value).join(" "))`);
    const told = JSON.stringify(await modelTexts(app, id as never));

    for (const value of ["ui-user@example.test", "ui-pass-31337"]) {
        assert.ok(!shown.includes(value), `${value} stayed on the page`);
        assert.ok(!told.includes(value), `${value} reached Pi`);
    }

    assert.match(told, /\[username for Untitled - Notepad\]/);
    await app.computerControl.end("m1", "the test is done");
});

test("on Windows, the card names the driver and the real-mouse mode; the panel says what Pi's last action changed around it", { skip }, async () => {
    const id = Number(await newSession(app));

    await app.commands.submit(id as never, owner(app), { text: "write a note on the laptop", requestId: crypto.randomUUID() });
    await until(() => app.approvals.forConversation(id as never).length > 0, "the card", 30_000);
    await page.setViewport(VIEWPORTS.mobile);
    await page.navigate(`${base}/s/${id}`);
    await until(async () => (await text(".phone-control-card")) !== "", "the card on a phone");
    const card = await text(".phone-control-card");

    assert.match(card, /Let Pi use laptop-01 for 10 minutes\?/);
    assert.match(card, new RegExp(`laptop-01\\s+Windows · computer-use driver ${VERSION.replace(".", "\\.")}`));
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

test("a panel the tab already has newer is kept: an answer made before a push, arriving after it, does not take it back (PP-278)", { skip }, async () => {
    const kept = await inPage<{ tab: string; moved: string | null }>(`
        const { setComputer, store } = await import("/store.js");
        const panel = { session: 9901, conversationId: 9901, machine: "m9", machineName: "box", apps: [], doing: null, takenOver: false, until: 0, open: true };

        // The push: the window Pi reads now, nothing changed around it.
        setComputer({ ...panel, tab: "Notepad", moved: null, seq: 7 });
        // The answer to the tab's watch, made before that push: the window before, with a change around it.
        setComputer({ ...panel, tab: "Calculator", moved: "the windows' order changed", seq: 5 });

        const now = store.state.computers[9901];

        return JSON.stringify({ tab: now.tab, moved: now.moved });
    `);

    assert.deepEqual(kept, { tab: "Notepad", moved: null });
});
