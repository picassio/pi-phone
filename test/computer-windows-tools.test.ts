// Pi's computer tools on a Windows machine (PP-692), in the app, with the stand-in computer-use driver
// (`test/support/fake-driver.ts`, run by pi-env's daemon) and the stand-in sign: status says what the driver says of the
// machine; start shows the owner one card naming the driver and the real-mouse mode Pi asks for; computer_screen reads
// numbered elements, computer_act presses by label and says what changed around it, refuses a click without the mode,
// and a locked screen says how the owner unlocks it. pi-phone's old ocu task is only removed, on a card
// (`test/support/fake-windows.ts`).
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { driverBackend } from "../src/server/computer/backend.ts";
import { DriverClients } from "../src/server/computer/driver-client.ts";
import { type FakeWindows, fakeWindows } from "./support/fake-windows.ts";

const FAKE = join(import.meta.dirname, "support", "fake-driver.ts");
const SIGN = join(import.meta.dirname, "support", "fake-ocu.ts");
const calls: Record<string, [string, Record<string, unknown>]> = {
    "how is it": ["computer_control", { action: "status" }],
    "which apps": ["computer_control", { action: "status", machine: "laptop-01" }],
    "start it": ["computer_control", { action: "start", machine: "laptop-01", apps: ["Notepad"], minutes: 10, real_mouse: false, reason: "Write a note" }],
    "start admin": ["computer_control", { action: "start", machine: "laptop-01", apps: ["Registry Editor"], minutes: 10, reason: "x" }],
    "remove it": ["computer_control", { action: "setup", machine: "laptop-01", task: "remove" }],
    "read it": ["computer_screen", { app: "Notepad" }],
    "save it": ["computer_act", { action: "press", label: "Save", role: "Button" }],
    "which save": ["computer_act", { action: "press", label: "Sav" }],
    "click it": ["computer_act", { action: "click", index: 2 }],
    "type it": ["computer_act", { action: "type", label: "Text editor", text: "hello", replace: true }],
    "stop it": ["computer_control", { action: "stop" }],
};
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    for (const [ask, [tool, args]] of Object.entries(calls)) {
        if (role === "user" && text.endsWith(ask)) {
            return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
        }
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `told: ${text}` : "ok")]);
};
let app: App;
let windows: FakeWindows;
let clients: DriverClients;
const connection = new Connection({ command: [localDaemon()] });
const folder = mkdtempSync(join(root, "computer-windows-driver-"));
const lock = join(folder, "locked");

before(async () => {
    windows = await fakeWindows({ ocuLog: join(folder, "calls.jsonl") });
    clients = new DriverClients({
        connection: () => connection,
        command: async () => ({ cwd: folder, argv: [process.execPath, FAKE], env: { FAKE_DRIVER_LOCK_FILE: lock } }),
    });
    app = await openApp(scriptedModel(route), join(root, "computer-windows-data"), undefined, {
        computer: {
            machines: () => [{ id: "w1", name: "laptop-01", platform: "windows", connected: true, tools: { "cu-driver": "pp.1" }, user: "Picassio" }],
            launch: windows.launch,
            run: windows.run,
            writeFile: windows.writeFile,
            forward: windows.forward,
            driver: (machine) => driverBackend(clients, machine),
            open: async () => spawn(process.execPath, [SIGN, "sign"], { stdio: ["pipe", "pipe", "pipe"] }),
            idleEndMs: 60_000,
            refreshMs: 60_000,
        },
    });
});

after(async () => {
    app.computerControl.close();
    await app?.close();
    clients.close();
    connection.close();
    await windows.close();
    cleanUp();
});

async function turn(id: number, text: string, answer?: boolean) {
    const { submissionId } = await app.commands.submit(id as never, owner(app), { text, requestId: crypto.randomUUID() });
    let card: ReturnType<typeof app.approvals.all>[number] | undefined;

    if (answer !== undefined) {
        await until(() => app.approvals.forConversation(id as never).length > 0, "the card", 20_000);
        card = app.approvals.forConversation(id as never)[0]!;
        await app.answerApproval(card.id, answer, owner(app));
    }

    await (await app.harness.submission(submissionId, context))!.wait(context);

    return { said: (await modelTexts(app, id as never)).at(-1)!, card };
}

test("status says what the driver says; an administrator's app is refused; start's card names the driver; Pi reads, presses by label and hears what changed around it", async () => {
    const id = await newSession(app);

    assert.match((await turn(id, "how is it")).said, /- laptop-01: Windows 10\.0\.26100, computer-use driver fake-driver-v1; ready; Chrome Remote Desktop: /);
    assert.match((await turn(id, "which apps")).said, /Calculator \(Calculator\) - in front: someone uses it[\s\S]*Registry Editor \(Registry Editor\) - never: run as an administrator/);
    assert.match((await turn(id, "start admin")).said, /Registry Editor \(Registry Editor\) is run as an administrator, which the computer-use driver keeps away from: Pi never reads or controls it/);
    assert.equal(app.approvals.forConversation(id as never).length, 0, "no card for it");

    const { said, card } = await turn(id, "start it", true);

    assert.deepEqual(card?.form, {
        type: "computer",
        machine: "w1",
        machineName: "laptop-01",
        platform: "windows",
        ocu: "",
        driver: "pp.1",
        apps: [{ label: "Untitled - Notepad", name: "Notepad" }],
        minutes: 10,
        follow: false,
        realMouse: false,
    });
    assert.match(said, /Computer control is on for 10 minutes \(until \d\d:\d\d\) on laptop-01: Untitled - Notepad \(Notepad\)\. A window there shows it/);

    assert.match((await turn(id, "read it")).said, /\\t2 Button Save Frame[\s\S]*\\t4 TextField Password \[password\] Frame/);
    assert.match((await turn(id, "save it")).said, /Pressed \[2\] Button Save\.\\n\\nSurroundings: unchanged \(in front: Calculator; keyboard: Calculator\)\./);
    assert.match((await turn(id, "which save")).said, /Several elements in Untitled - Notepad fit \\"Sav\\": \[2\] Button Save, \[8\] Button Save as\. Nothing was done/);
    assert.match((await turn(id, "click it")).said, /A click needs the real-mouse mode[\s\S]*press \[2\] instead/);
    assert.match((await turn(id, "type it")).said, /Set \[1\] TextArea Text editor to \\"hello\\"\.[\s\S]*Value: hello/);

    // Locked: reading still works; an action says how the owner unlocks it.
    writeFileSync(lock, "");
    assert.match((await turn(id, "read it")).said, /Screen locked: reading works/);
    assert.match((await turn(id, "save it")).said, /laptop-01's screen is locked: Pi reads its windows, but clicks, keys and typing are refused until the owner unlocks it\. Nothing was done\. Ask the owner to unlock laptop-01\./);
    rmSync(lock);
    assert.match((await turn(id, "stop it")).said, /Computer control on laptop-01 is stopped/);
});

test("computer_control setup with task: remove takes pi-phone's old ocu task off, on the owner's card", async () => {
    const id = await newSession(app);

    windows.state = { task: true, loggedOn: true, locked: false, running: false };
    const removed = await turn(id, "remove it", true);

    assert.match(removed.card?.subject ?? "", /remove pi-phone's computer control/);
    assert.match(removed.said, /are gone from laptop-01/);
});
