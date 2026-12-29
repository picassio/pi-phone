// Computer control on the computer-use driver (PP-692), with the stand-in driver (`test/support/fake-driver.ts`) run by
// pi-env's daemon as a machine's would be, and the stand-in sign (`fake-ocu.ts sign`): a Windows session starts the
// driver first, then its window; Pi reads numbered elements (a number keeps naming its element), names one by its number
// or its label and role (several that fit come back numbered), and every action says what changed around it, the panel
// too. pi-phone's own checks hold on top: the session's apps, the Never list and administrators' apps, password fields
// (a secret or a card's value typed by the driver itself, never shown), the owner's card before a press that may pay,
// send, book or delete (a menu item or choice too), the real-mouse mode for clicks, Take over. A locked screen is read
// but not acted on; a driver that ended takes its numbers with it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { ComputerControl, ComputerLocked, type ComputerMachine, type ComputerPanel, type ComputerFrame } from "../src/server/computer-control.ts";
import { parseOutline } from "../src/server/computer-outline.ts";
import { driverBackend } from "../src/server/computer/backend.ts";
import { DriverClients } from "../src/server/computer/driver-client.ts";
import { driverKey, driverRead, RefNumbers, surroundingsChange } from "../src/server/computer/driver-view.ts";
import { MACOS_SIGN, signCommand, windowsLauncherScript, windowsSignScript } from "../src/server/computer/sign.ts";
import { answering, NO_ASK } from "./no-card.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "computer-driver-")));
const FAKE = join(import.meta.dirname, "support", "fake-driver.ts");
const SIGN = join(import.meta.dirname, "support", "fake-ocu.ts");
const connection = new Connection({ command: [localDaemon()] });
const made: { control: ComputerControl; clients: DriverClients }[] = [];

after(async () => {
    for (const { control, clients } of made) {
        control.close();
        clients.close();
    }

    await new Promise((resolve) => setTimeout(resolve, 300));
    connection.close();
    rmSync(root, { recursive: true, force: true });
});

const LAPTOP: ComputerMachine = { id: "w1", name: "laptop-01", platform: "windows", connected: true, tools: { "cu-driver": "pp.1" } };
const NOTEPAD = { label: "Untitled - Notepad", name: "Notepad" };
const CALCULATOR = { label: "Calculator", name: "Calculator" };
let count = 0;

/** A control whose Windows machine runs the stand-in driver: what the driver got, what the sign was started with. */
function make(options: { env?: Record<string, string>; sign?: string; machines?: ComputerMachine[] } = {}) {
    const log = join(root, `driver-${++count}.jsonl`);
    const signs: (readonly string[])[] = [];
    const lines: string[] = [];

    writeFileSync(log, "");
    const clients = new DriverClients({
        connection: () => connection,
        command: async () => ({ cwd: root, argv: [process.execPath, FAKE], env: { FAKE_DRIVER_LOG: log, ...options.env } }),
        name: () => "laptop-01",
    });
    const control = new ComputerControl({
        dataDir: mkdtempSync(join(root, "data-")),
        gateway: false,
        machines: () => options.machines ?? [LAPTOP],
        launch: () => {
            throw new Error("nothing goes through ssh's shell on Windows");
        },
        driver: (machine) => driverBackend(clients, machine),
        open: async (_machine, argv) => {
            signs.push(argv);

            return spawn(process.execPath, [SIGN, "sign"], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...(options.sign === undefined ? {} : { FAKE_SIGN: options.sign }) } });
        },
        idleEndMs: 60_000,
        refreshMs: 60_000,
        log: (line) => lines.push(line),
    });
    /** The requests the driver got, but pings. */
    const requests = () =>
        readFileSync(log, "utf8")
            .split("\n")
            .filter((line) => line !== "")
            .map((line) => JSON.parse(line) as Record<string, unknown> | string)
            .filter((each): each is Record<string, unknown> => typeof each === "object" && each.do !== "ping");

    made.push({ control, clients });

    return { control, clients, requests, signs, lines };
}

const start = (control: ComputerControl, extra: { apps?: { label: string; name: string }[]; realMouse?: boolean; follow?: boolean } = {}) =>
    control.start({
        machine: "w1",
        machineName: "laptop-01",
        conversationId: 7,
        session: 7,
        approvedBy: "owner",
        apps: extra.apps ?? [NOTEPAD, CALCULATOR],
        ...(extra.follow === undefined ? {} : { follow: extra.follow }),
        ...(extra.realMouse === undefined ? {} : { realMouse: extra.realMouse }),
        reason: "write",
        minutes: 15,
    });

test("a driver's read as Pi reads it: numbered as ocu's, a number kept by its ref, toggles as checked, password fields marked, values on one line", () => {
    const numbers = new RefNumbers();
    const window = { window: 1, title: "Untitled - Notepad", at: [0, 0, 800, 600] as const, onScreen: true };
    const read = driverRead({
        tree: {
            app: "Notepad",
            window,
            elements: [
                { ref: "e1", role: "TextArea", at: [0, 40, 800, 500], label: "Text editor", value: "line one\nline two", states: ["focused"] },
                { ref: "e4", role: "TextField", at: [0, 560, 300, 30], label: "Password", value: "secret", states: ["password"] },
                { ref: "e12", role: "CheckBox", at: [320, 560, 120, 30], label: "Word wrap", value: "1" },
            ],
            more: 3,
        },
        numbers,
        pid: 4242,
        others: [{ window: 5, title: 'Save "As"' }],
        inFront: true,
    });

    assert.equal(
        read.text,
        [
            "App=Notepad (pid 4242)",
            'Window: "Untitled - Notepad", App: Notepad.',
            "Window id: 1",
            'Other windows: 5 "Save \\"As\\"" (Notepad)',
            "In front: someone is using Notepad now, so actions in it are refused until another app is in front.",
            "\t1 TextArea Text editor Value: line one\\nline two States: focused Frame: {x: 0, y: 40, width: 800, height: 500}",
            "\t2 TextField Password [password] Frame: {x: 0, y: 560, width: 300, height: 30}",
            "\t3 CheckBox Word wrap States: checked Frame: {x: 320, y: 560, width: 120, height: 30}",
            "More: 3 more elements than the 300 read (computer_screen with full: true reads more).",
            "",
            "The focused UI element is TextArea Text editor.",
        ].join("\n"),
    );
    // pi-phone's own parse of it is what it checks against.
    const parsed = parseOutline(read.text);

    assert.deepEqual(parsed.elements.map((each) => [each.index, each.name, each.password, each.states ?? []]), read.outline.elements.map((each) => [each.index, each.name, each.password, each.states ?? []]));
    assert.deepEqual(parsed.otherWindows, [{ id: "5", title: 'Save "As"', app: "Notepad" }]);
    assert.deepEqual(read.outline.size, { width: 800, height: 600 });
    // A ref keeps its number in a later read, whatever came before it; a new one gets the next.
    const later = driverRead({ tree: { app: "Notepad", window, elements: [{ ref: "e9", role: "Button", at: [0, 0, 1, 1], label: "Delete all" }, { ref: "e4", role: "TextField", at: [0, 0, 1, 1], states: ["password", "focused"] }] }, numbers });

    assert.deepEqual(later.outline.elements.map((each) => each.index), [4, 2]);
    assert.equal(later.outline.focusedPassword, true);
    assert.match(driverRead({ tree: { app: "Notepad", window, elements: [], locked: true }, numbers }).text, /Screen locked: reading works, but clicks, keys and typing are refused/);
    assert.equal(
        surroundingsChange({ before: { front: "A", keyboard: "A", pointer: [1, 2], windowOrder: [1, 2] }, after: { front: "B", keyboard: "A", pointer: [3, 4], windowOrder: [2, 1] } }),
        "in front: A → B; pointer: (1, 2) → (3, 4); the windows' order changed",
    );
    assert.equal(driverKey("ctrl+Page_Down"), "ctrl+pagedown");
    assert.equal(driverKey("ctrl++"), "ctrl++");
    assert.equal(driverKey("Return"), "Return");
});

test("the sign on Windows: a one-shot task as the user, in the signed-in desktop, deleted once the window answered; a pipe only the user opens; on macOS a dialog", () => {
    const argv = signCommand("windows", "Pi is using this computer until 14:05 (pi-phone)");

    assert.deepEqual(argv.slice(0, 9), ["powershell.exe", "-NoLogo", "-NoProfile", "-NonInteractive", "-InputFormat", "None", "-ExecutionPolicy", "Bypass", "-EncodedCommand"]);
    assert.ok(argv.join(" ").length < 32_767, "it fits a Windows command line");
    const launcher = Buffer.from(argv[9]!, "base64").toString("utf16le");
    const pipe = /\$name = '(pi-phone-sign-[0-9a-f]{24})'/.exec(launcher)?.[1];

    assert.ok(pipe !== undefined, "a random pipe name");
    assert.notEqual(pipe, /\$name = '([^']+)'/.exec(Buffer.from(signCommand("windows", "x")[9]!, "base64").toString("utf16le"))?.[1], "a new one each time");
    assert.match(launcher, /New-ScheduledTaskPrincipal -UserId \$me\.Name -LogonType Interactive -RunLevel Limited/);
    assert.match(launcher, /New-ScheduledTaskAction -Execute 'conhost\.exe' -Argument \('--headless powershell\.exe .*-File/);
    assert.match(launcher, /try \{\n {4}Start-ScheduledTask -TaskName \$name\n {4}try \{ \$pipe\.Connect\(20000\); \$shown = \$true \} catch \{ \}\n\} finally \{\n {4}Unregister-ScheduledTask -TaskName \$name -Confirm:\$false/);
    assert.match(launcher, /Remove-Item -LiteralPath \$file/);
    assert.equal(launcher, windowsLauncherScript(pipe!, "Pi is using this computer until 14:05 (pi-phone)"));
    // The window: topmost, never activated, titled pi-phone, the pipe's server end for the user alone.
    const sign = windowsSignScript(pipe!, "it's on");

    assert.match(sign, /PipeAccessRule\(\$me, 'ReadWrite', 'Allow'\)/);
    assert.match(sign, /NamedPipeServerStream\('pi-phone-sign-[0-9a-f]+', 'InOut', 1, 'Byte', 'Asynchronous', 4096, 4096, \$security\)/);
    assert.match(sign, /New-Object PiPhoneSign\('it''s on'\)/);
    assert.match(sign, /ShowWithoutActivation \{ get \{ return true; \} \}/);
    assert.match(sign, /Text = "pi-phone";/);
    assert.ok(/^[\x00-\x7f]*$/.test(launcher), "ASCII, as Windows PowerShell reads it");
    assert.deepEqual(signCommand("darwin", "hello"), ["/bin/sh", "-c", MACOS_SIGN, "pi-phone-sign", "hello"]);
    assert.match(MACOS_SIGN, /osascript .*display dialog \(item 1 of argv\) with title "pi-phone" buttons \{"Stop"\}/);
});

test("a session starts the driver, then its window (nothing starts without it); Pi reads numbered elements and names one by number or label", async () => {
    const failing = make({ sign: "fail" });

    await assert.rejects(start(failing.control), /laptop-01 could not show that Pi is using it, so the session did not start: .*It is a small Windows Forms window/);
    assert.equal(failing.control.sessions().length, 0);
    assert.equal(failing.requests()[0]?.do, "status", "the driver was asked first");

    const { control, requests, signs } = make();
    const panels: ComputerPanel[] = [];

    control.onPanel((panel) => panels.push(panel));
    const session = await start(control);

    assert.equal(session.engine, "driver");
    assert.equal(signs[0]![0], "powershell.exe");
    const { text } = await control.screen(session, "Notepad");

    assert.match(text, /^App=Notepad \(pid 4242\)\nWindow: "Untitled - Notepad", App: Notepad\.\nWindow id: 1\n\t1 TextArea Text editor Frame/);
    assert.match(text, /\t4 TextField Password \[password\] Frame/);
    assert.match(text, /\t12 CheckBox Word wrap States: checked Frame/);
    assert.deepEqual(
        requests().slice(-2).map((each) => [each.do, each.app]),
        [
            ["apps", "Notepad"],
            ["tree", "Notepad"],
        ],
    );

    // By number: the driver gets its ref and the window it was read in; what changed around it comes back.
    const saved = await control.act(session, undefined, { op: "press", index: 2 }, NO_ASK);

    assert.equal(saved.did, "Pressed [2] Button Save.");
    assert.match(saved.text, /^Surroundings: unchanged \(in front: Calculator; keyboard: Calculator\)\.\n\nApp=Notepad/);
    assert.deepEqual(
        (({ do: what, app, window, ref }) => ({ do: what, app, window, ref }))(requests().findLast((each) => each.do === "press")!),
        { do: "press", app: "Notepad", window: "1", ref: "e2" },
    );
    // By label and role: the driver reads for it; the same label wins over one that starts with it.
    const byLabel = await control.act(session, undefined, { op: "press", label: "save", role: "Button" }, NO_ASK);

    assert.equal(byLabel.did, "Pressed [2] Button Save.");
    assert.deepEqual(
        (({ label, role, limit }) => ({ label, role, limit }))(requests().findLast((each) => each.do === "tree" && each.label !== undefined)!),
        { label: "save", role: "Button", limit: 50 },
    );
    await assert.rejects(control.act(session, undefined, { op: "press", label: "sav" }, NO_ASK), /Several elements in Untitled - Notepad fit "sav": \[2\] Button Save, \[8\] Button Save as\. Nothing was done: name one by its number \(index\)/);
    await assert.rejects(control.act(session, undefined, { op: "press", label: "Nope" }, NO_ASK), /Nothing in Untitled - Notepad is labelled "Nope": nothing was done/);
    // A number from the candidates works at once.
    assert.equal((await control.act(session, undefined, { op: "press", index: 8 }, NO_ASK)).did, "Pressed [8] Button Save as.");
    await assert.rejects(control.act(session, undefined, { op: "press", index: 99 }, NO_ASK), /There is no \[99\] in Untitled - Notepad as you read it/);
    assert.ok(panels.some((panel) => panel.doing === "Pressed [2] Button Save"), "the panel says what Pi does");
    await control.end("w1", "test over");
    assert.ok(requests().length > 0);
});

test("typing: replace or add, never a password field as text; a secret is typed by the driver and never shown; a character key into a password field is refused", async () => {
    const { control, requests } = make();
    const session = await start(control);

    await control.screen(session, "Notepad");
    const typed = await control.act(session, undefined, { op: "type", index: 1, text: "hello", replace: true }, NO_ASK);

    assert.equal(typed.did, 'Set [1] TextArea Text editor to "hello".');
    assert.match(typed.text, /1 TextArea Text editor Value: hello States: focused/);
    await control.act(session, undefined, { op: "type", text: " world" }, NO_ASK);
    assert.deepEqual(
        (({ text, ref, replace }) => ({ text, ref, replace }))(requests().findLast((each) => each.do === "type")!),
        { text: " world", ref: undefined, replace: undefined },
    );

    const before = requests().length;

    await assert.rejects(control.act(session, undefined, { op: "type", index: 4, text: "hunter2" }, NO_ASK), /\[4\] is a password field: Pi never types a password as text/);
    // The focus in the password field (a press puts it there): the field in focus refuses plain text, a key at a time too.
    await control.act(session, undefined, { op: "press", index: 4 }, NO_ASK);
    await assert.rejects(control.act(session, undefined, { op: "type", text: "hunter2" }, NO_ASK), /The field in focus is a password field/);
    await assert.rejects(control.act(session, undefined, { op: "key", key: "h" }, NO_ASK), /a key at a time either/);
    assert.deepEqual(
        requests().slice(before).map((each) => each.do),
        ["press", "apps", "tree"],
        "only the press reached the driver, and the read after it",
    );
    await control.act(session, undefined, { op: "key", key: "Tab" }, NO_ASK);

    const secret = await control.act(session, undefined, { op: "type", index: 4, text: "s3cret-77-Xq", secret: "LOGIN", replace: true }, NO_ASK);

    assert.equal(secret.did, "Set [4] TextField Password [password] to [secret LOGIN].");
    assert.equal(requests().findLast((each) => each.do === "type")!.text, "s3cret-77-Xq", "the driver types it itself");
    assert.ok(!secret.text.includes("s3cret-77-Xq"));
    // A key goes to the element named (the driver focuses it first), with how often.
    await control.act(session, undefined, { op: "key", index: 1, key: "ctrl+End", count: 2 }, NO_ASK);
    assert.deepEqual(
        (({ key, count, ref }) => ({ key, count, ref }))(requests().findLast((each) => each.do === "key")!),
        { key: "ctrl+End", count: 2, ref: "e1" },
    );
    await control.end("w1", "test over");
});

test("menus by path and choose, a menu's items when nothing is chosen; the owner's card before a press, a menu item or a choice that may delete", async () => {
    const { control, requests } = make();
    const session = await start(control);

    await control.screen(session, "Notepad");
    const menu = await control.act(session, undefined, { op: "press", menu: "File > Save" }, NO_ASK);

    assert.equal(menu.did, "Pressed File > Save.");
    assert.equal(requests().findLast((each) => each.do === "press")!.menu, "File > Save");
    const items = await control.act(session, undefined, { op: "press", index: 3 }, NO_ASK);

    assert.match(items.text, /It opened a menu, closed again: Open, Delete file, Print \(disabled\)\. Press again with choose: "<item>" to take one\./);
    const chose = await control.act(session, undefined, { op: "press", index: 3, choose: "Open" }, NO_ASK);

    assert.match(chose.text, /^Chose "Open"\./);

    const denied = answering("Tuan denied it on the card:");
    const presses = requests().filter((each) => each.do === "press").length;

    await assert.rejects(control.act(session, undefined, { op: "press", index: 9 }, { tool: "computer_act", approve: denied }), /Tuan denied it on the card: nothing was done \(the action: Pressed \[9\] Button Delete all; it may pay, send, book or delete: delete\)/);
    await assert.rejects(control.act(session, undefined, { op: "press", index: 3, choose: "Delete file" }, { tool: "computer_act", approve: denied }), /nothing was done/);
    await assert.rejects(control.act(session, undefined, { op: "press", menu: "File > Delete file" }, { tool: "computer_act", approve: denied }), /nothing was done/);
    assert.deepEqual(
        denied.asked.map((each) => each.control),
        ["Button Delete all", "Delete file", "Delete file"],
    );
    assert.equal(requests().filter((each) => each.do === "press").length, presses, "the driver got none of them");
    await assert.rejects(control.act(session, undefined, { op: "press", menu: "File > Save", index: 2 }, NO_ASK), /press takes an element or menu/);
    await control.end("w1", "test over");
});

test("clicks need the real-mouse mode (the owner's yes on the card); a point is in the picture's pixels; scrolling by pages of what scrolls", async () => {
    const plain = make();
    const session = await start(plain.control);

    await plain.control.screen(session, "Notepad");
    await assert.rejects(plain.control.act(session, undefined, { op: "click", index: 2 }, NO_ASK), /A click needs the real-mouse mode \(it can bring the window above the owner's\), which this session has not got: press \[2\] instead/);
    await plain.control.act(session, undefined, { op: "scroll", index: 1, direction: "down", pages: 2 }, NO_ASK);
    assert.equal(plain.requests().findLast((each) => each.do === "scroll")!.dy, 900, "2 pages of its 500 points, 90 % each");
    await plain.control.act(session, undefined, { op: "scroll", direction: "up" }, NO_ASK);
    assert.equal(plain.requests().findLast((each) => each.do === "scroll")!.dy, -540, "the window's 600 points");
    assert.equal(plain.requests().filter((each) => each.mayDisturb !== undefined).length, 0, "nothing may disturb without the mode");
    await plain.control.end("w1", "test over");

    const mouse = make();
    const real = await start(mouse.control, { realMouse: true });

    await mouse.control.screen(real, "Notepad");
    await assert.rejects(mouse.control.act(real, undefined, { op: "click", x: 400, y: 300 }, NO_ASK), /Look at Untitled - Notepad first \(computer_screenshot\): x and y are in its picture's pixels/);
    const shot = await mouse.control.picture(real, "Notepad");

    assert.deepEqual([shot.width, shot.height, shot.scale, shot.covered], [800, 600, 1, []]);
    const clicked = await mouse.control.act(real, undefined, { op: "click", x: 400, y: 300, count: 2 }, NO_ASK);

    assert.equal(clicked.did, "Double-clicked (400,300).");
    assert.deepEqual(
        (({ x, y, count, mayDisturb }) => ({ x, y, count, mayDisturb }))(mouse.requests().findLast((each) => each.do === "click")!),
        { x: 400, y: 300, count: 2, mayDisturb: true },
    );
    await mouse.control.act(real, undefined, { op: "press", index: 2 }, NO_ASK);
    assert.equal(mouse.requests().findLast((each) => each.do === "press")!.mayDisturb, true, "the mode goes with every action");
    await mouse.control.end("w1", "test over");
});

test("what the driver refuses, in Pi's words: the app in front, a broken promise (to the panel too), a locked screen read but not acted on", async () => {
    const lock = join(root, `lock-${++count}`);
    const { control } = make({ env: { FAKE_DRIVER_LOCK_FILE: lock } });
    const panels: ComputerPanel[] = [];

    control.onPanel((panel) => panels.push(panel));
    const session = await start(control);

    await assert.rejects(control.act(session, "Calculator", { op: "key", key: "7" }, NO_ASK), /Calculator is in front on laptop-01: someone is using it, so Pi does not act in it\. Nothing was done\./);
    await control.screen(session, "Notepad");
    await assert.rejects(control.act(session, undefined, { op: "press", index: 10 }, NO_ASK), /It was done, but it broke the promise to leave the person at laptop-01 alone: The action was done, but it brought the window above others\. Surroundings changed: the windows' order changed\. Read the window again/);
    assert.equal(control.panelOf("w1")!.moved, "the windows' order changed");
    assert.ok(panels.some((panel) => panel.moved === "the windows' order changed"));
    await control.act(session, undefined, { op: "press", index: 2 }, NO_ASK);
    assert.equal(control.panelOf("w1")!.moved, null, "an action that changed nothing clears it");

    writeFileSync(lock, "");
    assert.match((await control.screen(session, "Notepad")).text, /Screen locked: reading works, but clicks, keys and typing are refused until the owner unlocks it/);
    const refused = await control.act(session, undefined, { op: "press", index: 2 }, NO_ASK).catch((error: unknown) => error);

    assert.ok(refused instanceof ComputerLocked);
    assert.equal(refused.machine, "w1");
    assert.match(refused.message, /laptop-01's screen is locked: Pi reads its windows, but clicks, keys and typing are refused until the owner unlocks it\. Nothing was done\./);
    assert.equal(await control.locked("w1"), true);
    rmSync(lock);
    await control.end("w1", "test over");
});

test("the machine's apps: the Never list and administrators' apps refused, the one in front said; following along into an app opened from a named one", async () => {
    const { control } = make();
    const apps = await control.apps("w1");

    assert.deepEqual(
        apps.map((each) => [each.name, each.never, each.inFront]),
        [
            ["Notepad", null, false],
            ["Calculator", null, true],
            ["1Password", "a password manager or authenticator", false],
            ["Registry Editor", "run as an administrator, which the computer-use driver keeps away from", false],
        ],
    );

    const session = await start(control, { apps: [NOTEPAD], follow: true });

    await control.screen(session, "Notepad");
    const done = await control.act(session, undefined, { op: "press", index: 11 }, NO_ASK);

    assert.deepEqual(done.joined, [{ label: "Notepad Help", name: "Help Viewer" }]);
    assert.match((await control.screen(session, "Help Viewer")).text, /Window: "Notepad Help"[\s\S]*\t1 StaticText Notepad Help/);
    assert.throws(() => control.app(session, "Registry Editor"), /not in this session/);
    await control.end("w1", "test over");
});

test("Take over on the driver: Pi waits; the owner's tap is a click that may disturb, their text and keys go to the field in focus; a sign-in card's values are typed and hidden", async () => {
    const { control, requests } = make();
    const frames: ComputerFrame[] = [];

    control.onFrame((frame) => frames.push(frame));
    const session = await start(control);

    await control.picture(session, "Notepad");
    control.takeOver(7, true);
    await assert.rejects(control.screen(session, "Notepad"), /The owner took the computer over/);
    // A tap on the text area: the focus goes there, which the panel's keyboard follows.
    assert.equal((await control.input(7, { type: "tap", x: 10, y: 100 })).password, false);
    assert.deepEqual(
        (({ do: what, x, y, mayDisturb }) => ({ do: what, x, y, mayDisturb }))(requests().findLast((each) => each.do === "click")!),
        { do: "click", x: 10, y: 100, mayDisturb: true },
    );
    assert.equal((await control.input(7, { type: "text", text: "owner-typed-55" })).password, false);
    assert.equal(requests().findLast((each) => each.do === "type")!.text, "owner-typed-55");
    assert.equal((await control.input(7, { type: "key", key: "Enter" })).password, false);
    assert.equal(requests().findLast((each) => each.do === "key")!.key, "Return");
    // On the password field: the owner's own to type into.
    assert.equal((await control.input(7, { type: "tap", x: 10, y: 570 })).password, true);
    control.takeOver(7, false);
    assert.ok(frames.length > 0, "the panel got its pictures");

    // computer_sign_in: the owner's value into the element Pi named, typed by the driver; never in what Pi reads after.
    await control.screen(session, "Notepad");
    await control.fill(session, "Notepad", [{ name: "username", index: 1, value: "tuan.le@example.test" }]);
    assert.deepEqual(
        (({ ref, text, replace }) => ({ ref, text, replace }))(requests().findLast((each) => each.do === "type")!),
        { ref: "e1", text: "tuan.le@example.test", replace: true },
    );
    const after = (await control.screen(session, "Notepad")).text;

    assert.ok(!after.includes("tuan.le@example.test"), after);
    assert.match(after, /\[username for Untitled - Notepad\]/);
    await control.end("w1", "test over");
});

test("a driver that ended takes its numbers with it: an old number names nothing until the window is read again", async () => {
    const { control, lines } = make();
    const session = await start(control);

    await control.screen(session, "Notepad");
    await assert.rejects(control.act(session, undefined, { op: "press", index: 7 }, NO_ASK), /Die pressed|ended/);
    await new Promise((resolve) => setTimeout(resolve, 200));
    await assert.rejects(control.act(session, undefined, { op: "press", index: 2 }, NO_ASK), /There is no \[2\] in Untitled - Notepad as you read it: read it again/);
    assert.ok(lines.some((line) => /its computer-use driver ended/.test(line)));
    assert.match((await control.screen(session, "Notepad")).text, /\t1 TextArea Text editor/);
    assert.equal((await control.act(session, undefined, { op: "press", index: 2 }, NO_ASK)).did, "Pressed [2] Button Save.");
    await control.end("w1", "test over");
});

test("a Windows or Mac machine needs the computer-use driver; a session ends with the driver let go, its window closed", async () => {
    const { control, clients } = make({ machines: [LAPTOP, { id: "w2", name: "old", platform: "windows", connected: true, tools: { ocu: "1.1.2-pp.3" } }] });

    assert.throws(() => control.machine("old"), /The computer-use driver is not installed on old/);
    await start(control);
    assert.ok(clients.running("w1") !== undefined);
    await control.end("w1", "Pi stopped it");
    assert.equal(control.panelOf("w1"), undefined);
    assert.ok(existsSync(root));
});
