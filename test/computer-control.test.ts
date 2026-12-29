// Computer control (PP-178) with a stand-in ocu (`test/support/fake-ocu.ts`) in place of the machine: a session shows
// its window on the machine first (and does not start when it cannot), runs one ocu, and checks every call before ocu
// gets it: the session's apps (and, following along, what they open), the Never list, password fields, an element
// still the one Pi read, and the owner's hands while they have the computer. It ends at its time, on Stop on the
// machine, after Pi's run, or when the owner puts its app on the Never list; a restart ends it.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { ComputerControl, type ComputerControlOptions, type ComputerFrame, type ComputerMachine, typesCharacter } from "../src/server/computer-control.ts";
import { parseApps, parseError, parseOutline, pngSize, withoutErrorLine } from "../src/server/computer-outline.ts";
import { answering, NO_ASK } from "./no-card.ts";

const FAKE = join(import.meta.dirname, "support", "fake-ocu.ts");
const root = mkdtempSync(join(tmpdir(), "pi-phone-computer-"));
let made = 0;

/** Every control made, closed at the end: a test that failed half-way leaves no ocu running. */
const controls: ComputerControl[] = [];

after(async () => {
    for (const control of controls) {
        control.close();
    }

    await new Promise((resolve) => setTimeout(resolve, 300));
    rmSync(root, { recursive: true, force: true });
});

async function eventually(check: () => boolean, what: string): Promise<void> {
    for (const started = Date.now(); !check(); ) {
        if (Date.now() - started > 10_000) {
            throw new Error(`Timed out waiting for ${what}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

const SANDBOX: ComputerMachine = { id: "m1", name: "sandbox-01", platform: "linux", connected: true, tools: { ocu: "1.1.2-pp.1" } };

/** A control with the stand-in machine: what it was asked to run on it, and what ocu got (from the log). */
function make(options: { sign?: string; machines?: ComputerMachine[]; idleEndMs?: number; dataDir?: string; env?: Record<string, string> } = {}) {
    const dataDir = options.dataDir ?? mkdtempSync(join(root, "data-"));
    const logFile = join(root, `ocu-${++made}.log`);
    const scripts: string[] = [];
    const launch: ComputerControlOptions["launch"] = (_machine, script) => {
        scripts.push(script);

        return spawn(process.execPath, [FAKE, script.includes("python3 -c") ? "sign" : "mcp"], {
            stdio: ["pipe", "pipe", "pipe"],
            env: { ...process.env, FAKE_OCU_LOG: logFile, ...(options.sign === undefined ? {} : { FAKE_SIGN: options.sign }), ...options.env },
        });
    };
    const lines: string[] = [];
    const control = new ComputerControl({ dataDir, gateway: false, machines: () => options.machines ?? [SANDBOX], launch, idleEndMs: options.idleEndMs ?? 60_000, refreshMs: 60_000, log: (line) => lines.push(line) });
    /** What ocu got, as it got it. */
    const rawCalls = () => (existsSync(logFile) ? readFileSync(logFile, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line) as { tool: string; args: Record<string, unknown> }) : []);
    /** The same without the newest read's snapshot_id every action names (PP-270, tested on its own below). */
    const calls = () =>
        rawCalls().map(({ tool, args }) => {
            const { snapshot_id: _, ...rest } = args;

            return { tool, args: rest };
        });

    controls.push(control);

    return { control, scripts, calls, rawCalls, dataDir, lines };
}

const DEMO = { label: "Pi OCU Demo", name: "demo_app.py" };
const SESSION_BASE = { machine: "m1", machineName: "sandbox-01", conversationId: 7, session: 7, approvedBy: "owner", apps: [DEMO], reason: "greet", minutes: 15 };
const start = (control: ComputerControl, extra: { follow?: boolean; apps?: { label: string; name: string }[]; conversationId?: number } = {}) =>
    control.start({
        machine: "m1",
        machineName: "sandbox-01",
        conversationId: extra.conversationId ?? 7,
        session: extra.conversationId ?? 7,
        approvedBy: "owner",
        apps: extra.apps ?? [DEMO, { label: "Ticker", name: "ticker" }],
        follow: extra.follow ?? false,
        reason: "greet",
        minutes: 15,
    });

test("the outline: elements with frames, password fields, the focus, the window's size; apps from list_apps; a PNG's size", () => {
    const outline = parseOutline(
        [
            "App=demo_app.py (pid 27702)",
            'Window: "Pi OCU Demo", App: demo_app.py.',
            "\t0 frame Pi OCU Demo Frame: {x: 0, y: 0, width: 420, height: 220}",
            "\t\t\t3 password text [password] Secondary Actions: activate Frame: {x: 12, y: 54, width: 396, height: 34}",
            "",
            "The focused UI element is password text [password].",
        ].join("\n"),
    );

    assert.equal(outline.app, "demo_app.py");
    assert.equal(outline.window, "Pi OCU Demo");
    assert.deepEqual(outline.size, { width: 420, height: 220 });
    assert.deepEqual(outline.elements[1], {
        index: 3,
        what: "password text [password] Secondary Actions: activate",
        name: "password text [password]",
        frame: { x: 12, y: 54, width: 396, height: 34 },
        password: true,
    });
    // What an element is leaves out what was typed into it.
    assert.deepEqual(
        parseOutline("App=a\nWindow: \"A\", App: a.\n\t2 text  Value: Tuan Secondary Actions: activate Frame: {x: 1, y: 2, width: 3, height: 4}").elements[0]?.what,
        "text  Secondary Actions: activate",
    );
    assert.equal(outline.focusedPassword, true);
    assert.deepEqual(parseApps("demo_app.py -- demo_app.py [running, pid=27702, window=Pi OCU Demo]"), [{ name: "demo_app.py", id: "demo_app.py", window: "Pi OCU Demo", running: true }]);
    assert.deepEqual(pngSize("iVBORw0KGgoAAAANSUhEUgAAAaQAAADcCAIAAAA"), { width: 420, height: 220 });
    assert.equal(pngSize("aGVsbG8gd29ybGQ="), undefined);
    assert.equal(typesCharacter("a") && typesCharacter("shift+a") && typesCharacter("space") && typesCharacter("KP_1"), true);
    assert.equal(typesCharacter("Return") || typesCharacter("ctrl+a") || typesCharacter("BackSpace"), false);
});

test("a machine must be connected, Linux with ocu, Windows or macOS with the computer-use driver at pi-phone's version; its desktop setup line runs before ocu", async () => {
    const { control } = make({
        machines: [
            SANDBOX,
            { id: "m2", name: "laptop", platform: "windows", connected: true, tools: { ocu: "1.1.2-pp.1", "cu-driver": "pp.1" } },
            { id: "m3", name: "devbox", platform: "linux", connected: true, tools: {} },
            { id: "m4", name: "off", connected: false },
            { id: "m5", name: "mac", platform: "darwin", connected: true, tools: { ocu: "1.1.2-pp.1" } },
            { id: "m6", name: "old-laptop", platform: "windows", connected: true, tools: { "cu-driver": "pp.0" } },
            { id: "m7", name: "phone", platform: "android", connected: true, tools: {} },
        ],
    });

    assert.equal(control.machine("SANDBOX-01").id, "m1");
    // Windows and macOS on the computer-use driver (PP-692, computer-driver.test.ts); ocu is not asked for there.
    assert.equal(control.machine("laptop").id, "m2");
    assert.throws(() => control.machine("mac"), /The computer-use driver is not installed on mac: install it in Settings › Machines › mac › Install tools \(Computer use driver\)/);
    assert.throws(() => control.machine("old-laptop"), /The computer-use driver on old-laptop is pp\.0, not pp\.1/);
    assert.throws(() => control.machine("phone"), /Computer control runs on Linux, Windows and macOS machines; phone is android/);
    assert.throws(() => control.machine("devbox"), /ocu\) is not installed on devbox: install it in Settings › Machines › Install tools/);
    assert.throws(() => control.machine("off"), /off is not connected/);
    assert.throws(() => control.machine("nope"), /There is no machine nope/);
    assert.throws(() => control.setPrepare("m1", "a\nb"), /one shell line/);
});

test("ocu installed since the app last looked at the machine's tools: it asks the machine again before refusing", async () => {
    const devbox: ComputerMachine = { id: "m3", name: "devbox", platform: "linux", connected: true, tools: {} };
    const asked: string[] = [];
    const control = new ComputerControl({
        dataDir: mkdtempSync(join(root, "data-")),
        gateway: false,
        machines: () => [devbox],
        launch: () => {
            throw new Error("not started here");
        },
        refreshTools: async (id) => {
            asked.push(id);
            devbox.tools = { ocu: "1.1.2-pp.1" };
        },
    });

    controls.push(control);
    assert.throws(() => control.machine("devbox"), /not installed on devbox/);
    assert.equal((await control.ready("devbox")).id, "m3");
    assert.deepEqual(asked, ["m3"]);
    // Known now: no second look.
    await control.ready("devbox");
    assert.deepEqual(asked, ["m3"]);
});

test("the apps on the desktop, each with why it is never controlled; the setup line goes first", async () => {
    const { control, scripts } = make();

    control.setPrepare("m1", ". ~/tmp/ocu/env.sh");
    const apps = await control.apps("m1");

    assert.deepEqual(
        apps.map((each) => [each.name, each.never]),
        [
            ["demo_app.py", null],
            ["gedit", null],
            ["1password", "a password manager or authenticator"],
            ["ticker", null],
        ],
    );
    assert.match(scripts[0]!, /^if \[ ! -x "\$HOME\/\.pi\/mobile\/tools\/bin\/ocu" \]; then .*\n\. ~\/tmp\/ocu\/env\.sh\nexec "\$HOME\/\.pi\/mobile\/tools\/bin\/ocu" mcp$/);
    assert.equal(control.neverReason({ name: "pi-phone" }), "pi-phone itself");
    assert.equal(control.neverReason({ name: "x", window: "Bitwarden" }), "a password manager or authenticator");
    assert.equal(control.neverReason({ name: "chrome", window: "Vietcombank - Google Chrome" }), "a banking or payment app");
});

test("a session shows its window on the machine before ocu starts; without it nothing starts", async () => {
    const failing = make({ sign: "fail" });

    await assert.rejects(start(failing.control), /sandbox-01 could not show that Pi is using it, so the session did not start: ModuleNotFoundError: No module named 'gi'/);
    assert.equal(failing.control.sessions().length, 0);
    assert.equal(failing.scripts.filter((each) => each.includes("ocu\" mcp")).length, 0, "no ocu started");

    const { control, scripts } = make();
    const session = await start(control);

    assert.match(scripts[0]!, /exec python3 -c '.*set_keep_above\(True\).*' 'Pi is using this computer until \d\d:\d\d \(pi-phone\)'$/s);
    assert.match(scripts[1]!, /ocu" mcp$/);
    assert.equal(control.active("m1"), session);
    assert.equal(session.until - session.startedAt, 15 * 60_000);
    await control.end("m1", "test over");
});

test("Pi reads and acts in its apps only; never a password field; [n] only while it is still what Pi read", async () => {
    const { control, calls } = make();
    const frames: ComputerFrame[] = [];

    control.onFrame((frame) => frames.push(frame));
    const session = await start(control);

    await assert.rejects(control.screen(session, "gedit"), /gedit is not in this session/);
    await assert.rejects(control.screen(session, "1password"), /not in this session/);
    const { text } = await control.screen(session, "Pi OCU Demo");

    assert.match(text, /3 password text \[password\]/);
    await control.act(session, undefined, { op: "type", index: 2, text: "Tuan", replace: true }, NO_ASK);
    const greeted = await control.act(session, undefined, { op: "press", index: 5 }, NO_ASK);

    assert.match(greeted.text, /label Hello, Tuan!/);
    assert.equal(greeted.did, "Pressed [5] push button Greet.");
    // The picture after it, with the box on Greet (window fractions).
    const last = frames.at(-1)!;

    assert.equal(last.app, "demo_app.py");
    assert.deepEqual([last.width, last.height], [420, 220]);
    assert.deepEqual(last.hit, { x: 12 / 420, y: 125 / 220, width: 396 / 420, height: 34 / 220, label: "press [5]" });

    // Password fields: refused here, before ocu gets them.
    const before = calls().length;

    await assert.rejects(control.act(session, undefined, { op: "type", index: 3, text: "hunter2", replace: true }, NO_ASK), /\[3\] is a password field: Pi never types a password as text\. Fill it with a saved secret by name/);
    await control.act(session, undefined, { op: "key", key: "Tab" }, NO_ASK);
    await assert.rejects(control.act(session, undefined, { op: "type", text: "hunter2" }, NO_ASK), /The field in focus is a password field: Pi never types a password as text/);
    await assert.rejects(control.act(session, undefined, { op: "key", key: "h" }, NO_ASK), /a key at a time either/);
    assert.deepEqual(calls().slice(before).map((each) => each.tool), ["press_key"], "only Tab reached ocu");
    await control.act(session, undefined, { op: "key", key: "Return" }, NO_ASK);
    // Pi's own calls never tell ocu it may type into a password field: only a saved secret by name does (its name in
    // what Pi is told, its value in the field).
    assert.equal(calls().filter((each) => "allow_password_input" in each.args).length, 0);
    await control.screen(session, "demo_app.py");
    const filled = await control.act(session, undefined, { op: "type", index: 3, text: "s3cret-55", secret: "DEMO_PW", replace: true }, NO_ASK);

    assert.equal(filled.did, "Set [3] password text [password] to [secret DEMO_PW].");
    assert.deepEqual(calls().at(-1), { tool: "set_value", args: { app: "demo_app.py", element_index: "3", value: "s3cret-55", allow_password_input: true } });
    assert.ok(!filled.text.includes("s3cret-55"));
    assert.ok(!JSON.stringify(frames.map((each) => each.hit)).includes("s3cret-55"));

    // The ticker's numbers move with each read: after the panel read it again, Pi's [1] is no longer its [1].
    await control.screen(session, "ticker");
    await control.setTab(7, "ticker");
    await assert.rejects(control.act(session, "ticker", { op: "press", index: 1 }, NO_ASK), /\[1\] in Ticker is no longer what you read \(the window changed\): read it again/);
    await control.end("m1", "test over");
});

test("on Linux the driver's vocabulary maps onto ocu: a label finds an element in Pi's newest read (several fit: refused, numbered); what ocu cannot do is refused before it is asked", async () => {
    const { control, calls } = make();
    const session = await start(control);

    await assert.rejects(control.act(session, undefined, { op: "press", label: "Greet" }, NO_ASK), /Read Pi OCU Demo first \(computer_screen\): a label is found in your newest read/);
    await control.screen(session, "demo_app.py");
    const greeted = await control.act(session, undefined, { op: "press", label: "greet", role: "Button" }, NO_ASK);

    assert.equal(greeted.did, "Pressed [5] push button Greet.");
    assert.deepEqual(calls().at(-1), { tool: "click", args: { app: "demo_app.py", element_index: "5" } });

    const before = calls().length;

    await assert.rejects(control.act(session, undefined, { op: "press", label: "nothing like it" }, NO_ASK), /Nothing in Pi OCU Demo is labelled "nothing like it": nothing was done/);
    await assert.rejects(control.act(session, undefined, { op: "press", label: "e", role: "push button" }, NO_ASK), /Several elements in Pi OCU Demo fit "e" \(push button\): \[5\] push button Greet, \[7\] push button Help\. Nothing was done: name one by its number/);
    await assert.rejects(control.act(session, undefined, { op: "press", index: 5, label: "Greet" }, NO_ASK), /by its number \(index\) or by its label \(and role\), not both/);
    await assert.rejects(control.act(session, undefined, { op: "press", menu: "File > Save" }, NO_ASK), /menu and choose work with the computer-use driver \(Windows, macOS\); on Linux, press the menu/);
    await assert.rejects(control.act(session, undefined, { op: "type", index: 2, text: "x" }, NO_ASK), /On Linux, ocu puts text into an element in place of what is there: say replace: true/);
    await assert.rejects(control.act(session, undefined, { op: "key", index: 2, key: "a" }, NO_ASK), /On Linux, ocu presses keys in the field in focus: press \[2\] first/);
    await assert.rejects(control.act(session, undefined, { op: "key", key: "Tab", count: 3 }, NO_ASK), /presses a key once a call/);
    await assert.rejects(control.act(session, undefined, { op: "scroll", direction: "down" }, NO_ASK), /On Linux, scroll needs the element to scroll/);
    await assert.rejects(control.screen(session, "demo_app.py", false, "2"), /window works with the computer-use driver \(Windows, macOS\)/);
    assert.equal(calls().length, before, "none of them reached ocu");

    // A context menu is ocu's right click.
    await control.act(session, undefined, { op: "press", index: 5, contextMenu: true }, NO_ASK);
    assert.deepEqual(calls().at(-1), { tool: "click", args: { app: "demo_app.py", element_index: "5", mouse_button: "right" } });
    await control.end("m1", "test over");
});

test("while the owner has the computer, Pi waits; their taps and keys go through ocu, into a password field too, and nowhere else", async () => {
    const { control, calls, lines } = make();
    const panels: unknown[] = [];
    const frames: ComputerFrame[] = [];

    control.onPanel((panel) => panels.push(panel));
    control.onFrame((frame) => frames.push(frame));
    const session = await start(control);

    await control.screen(session, "demo_app.py");
    assert.equal(control.takeOver(7, true).takenOver, true);
    await assert.rejects(control.screen(session, "demo_app.py"), /The owner took the computer over: wait until they hand it back/);
    await control.input(7, { type: "tap", x: 200, y: 140 });
    // The owner's tap is a real click at that point: the one call that tells ocu headed (PP-270).
    assert.deepEqual(calls().at(-1), { tool: "click", args: { app: "demo_app.py", x: 200, y: 140, headed: true } });
    assert.equal((await control.input(7, { type: "text", text: "Tu" })).password, false);
    assert.deepEqual(calls().at(-1), { tool: "type_text", args: { app: "demo_app.py", text: "Tu", allow_password_input: true } });
    // Into the password field: the owner's own, so ocu is told this call may.
    assert.equal((await control.input(7, { type: "key", key: "Tab" })).password, true);
    assert.equal((await control.input(7, { type: "text", text: "owner-pass-42" })).password, true);
    assert.deepEqual(calls().at(-1), { tool: "type_text", args: { app: "demo_app.py", text: "owner-pass-42", allow_password_input: true } });
    await control.input(7, { type: "key", key: "Backspace" });
    assert.deepEqual(calls().at(-1), { tool: "press_key", args: { app: "demo_app.py", key: "BackSpace", allow_password_input: true } });
    await assert.rejects(control.input(7, { type: "key", key: "F13" }), /The keys are Enter/);
    control.takeOver(7, false);
    // What the owner typed into the password field: in ocu's calls only, never in what Pi reads, the panel or the log.
    const read = (await control.screen(session, "demo_app.py")).text;

    assert.match(read, /text {2}Value: Tu/);
    assert.ok(!read.includes("owner-pass-42"), read);
    assert.ok(!JSON.stringify([panels, frames.map((each) => each.hit)]).includes("owner-pass-42"));
    assert.ok(!lines.join("\n").includes("owner-pass-42"));
    // Pi's own calls never carry headed, nor the opt-out.
    assert.deepEqual(
        calls().filter((each) => each.args.headed !== undefined),
        [{ tool: "click", args: { app: "demo_app.py", x: 200, y: 140, headed: true } }],
    );
    assert.equal(calls().filter((each) => each.args.allow_password_input !== undefined && !["type_text", "press_key"].includes(each.tool)).length, 0);
    await control.end("m1", "test over");
});

test("following along: an app the named one opens joins, one step", async () => {
    const { control } = make();
    const session = await start(control, { follow: true, apps: [DEMO] });

    await control.screen(session, "demo_app.py");
    const done = await control.act(session, undefined, { op: "press", index: 7 }, NO_ASK);

    assert.deepEqual(done.joined, [{ label: "Help", name: "help-viewer" }]);
    assert.deepEqual(session.followed, [{ label: "Help", name: "help-viewer" }]);
    assert.match((await control.screen(session, "Help")).text, /Window: "Help"/);
    await control.end("m1", "test over");
});

test("it ends after Pi's run unless another starts, on Stop on the machine, and when its app goes on the Never list", async () => {
    const idle = make({ idleEndMs: 100 });

    await start(idle.control);
    idle.control.runEnded(7);
    idle.control.runStarted(7);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.ok(idle.control.active("m1"), "a new run keeps it");
    idle.control.runEnded(7);
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(idle.control.active("m1"), undefined);
    assert.match(idle.control.noSession("m1"), /ended at \d\d:\d\d: Pi's turn ended/);

    const stopped = make({ sign: "stop" });

    // Stop may come while ocu still starts: then start says so, and it is stopped all the same.
    await start(stopped.control).catch((error: Error) => assert.match(error.message, /Stop was pressed on sandbox-01 as the session started/));
    await eventually(() => stopped.control.active("m1") === undefined, "Stop on the machine");
    assert.match(stopped.control.noSession("m1"), /Stop on the computer/);

    const never = make();

    await start(never.control);
    await never.control.addNever("OCU Demo");
    assert.equal(never.control.active("m1"), undefined);
    assert.match(never.control.noSession("m1"), /the owner put Pi OCU Demo on the Never list/);
    assert.equal(never.control.neverReason({ name: "demo_app.py", window: "Pi OCU Demo" }), "on the owner's Never list");
    never.control.removeNever("ocu demo");
    assert.equal(never.control.neverReason({ name: "demo_app.py", window: "Pi OCU Demo" }), undefined);
});

test("a restart ends the session (its ocu and window went with the server); the Never list and setup lines stay", async () => {
    const first = make();

    first.control.setPrepare("m1", ". ~/env.sh");
    await first.control.addNever("Outlook");
    await start(first.control);
    const again = make({ dataDir: first.dataDir });

    assert.equal(again.control.sessions().length, 0);
    assert.match(again.control.noSession("m1"), /pi-phone restarted/);
    assert.equal(again.control.prepareOf("m1"), ". ~/env.sh");
    assert.deepEqual(again.control.neverList().own, [{ label: "Outlook" }]);
    await first.control.end("m1", "test over");
});

// ─── ocu 1.1.2-pp.3 (PP-270): snapshot ids, states, covered windows, headed, Error lines ───

test("the outline of ocu 1.1.2-pp.3: states left out of what an element is, the snapshot, the window ids, what covers it, an Error line", () => {
    const outline = parseOutline(
        [
            "App=demo_app.py (pid 27702)",
            'Window: "Pi OCU Demo", App: demo_app.py.',
            "Snapshot: 7a6b3001",
            "Window id: 27702:6",
            'Other windows: 27702:9 "Help" (demo_app.py), 4242:6 "Pi OCU Demo \\"2\\"" (python3)',
            "Covered: [{x: 240, y: 90, width: 122, height: 173}, {x: 0, y: 0, width: 10, height: 10}] (other windows; blacked out in the screenshot)",
            "\t0 frame Pi OCU Demo Frame: {x: 0, y: 0, width: 420, height: 220}",
            "\t\t\t2 text  Value: Tuan Secondary Actions: activate States: focused Frame: {x: 12, y: 12, width: 396, height: 34}",
            "\t\t\t4 check box Shout Secondary Actions: click States: checked, focused Frame: {x: 12, y: 96, width: 396, height: 21}",
            "\t\t\t5 label States: of the union Frame: {x: 12, y: 167, width: 396, height: 17}",
        ].join("\n"),
    );

    assert.deepEqual(outline.elements[1], {
        index: 2,
        what: "text  Secondary Actions: activate",
        name: "text",
        value: "Tuan",
        frame: { x: 12, y: 12, width: 396, height: 34 },
        password: false,
        states: ["focused"],
    });
    assert.equal(outline.elements[2]!.what, "check box Shout Secondary Actions: click");
    assert.deepEqual(outline.elements[2]!.states, ["checked", "focused"]);
    // Words that are no states stay in the name.
    assert.equal(outline.elements[3]!.name, "label States: of the union");
    assert.equal(outline.elements[3]!.states, undefined);
    assert.equal(outline.snapshot, "7a6b3001");
    assert.equal(outline.windowId, "27702:6");
    assert.deepEqual(outline.otherWindows, [
        { id: "27702:9", title: "Help", app: "demo_app.py" },
        { id: "4242:6", title: 'Pi OCU Demo "2"', app: "python3" },
    ]);
    assert.equal(outline.cover, "partial");
    assert.deepEqual(outline.covered, [
        { x: 240, y: 90, width: 122, height: 173 },
        { x: 0, y: 0, width: 10, height: 10 },
    ]);

    const full = parseOutline('App=a\nWindow: "A", App: a.\nSnapshot: s1\nCovered: [{x: 0, y: 0, width: 420, height: 220}] (the whole window)\nScreenshot omitted: other windows cover the whole window. Bring it to the front, then read it again.');

    assert.equal(full.cover, "full");
    assert.equal(full.omitted, "Screenshot omitted: other windows cover the whole window. Bring it to the front, then read it again.");
    assert.equal(parseOutline('App=a\nWindow: "A", App: a.\nScreenshot omitted: the window is minimised. Restore it, then read it again.').cover, "minimized");
    assert.equal(parseOutline('App=a\nWindow: "A", App: a.\nCovered: unknown (the window stacking could not be read)').cover, "unknown");
    assert.equal(parseOutline('App=a\nWindow: "A", App: a.\nScreenshot omitted by include_screenshot=false').omitted, undefined);

    const refused = "Snapshot s1 of demo_app.py was replaced by s2.\nError: stale_ref retry=safe suggestion=Call get_app_state again and act on its element numbers and snapshot id.";

    assert.deepEqual(parseError(refused), { code: "stale_ref", retry: "safe", suggestion: "Call get_app_state again and act on its element numbers and snapshot id." });
    assert.equal(withoutErrorLine(refused), "Snapshot s1 of demo_app.py was replaced by s2.");
    assert.equal(parseError("input failed"), undefined);
});

const VIEWER = { label: "Viewer", name: "viewer" };
const NOTES = { label: "Notes", name: "notes" };

test("an element whose states changed (focus moved, a tick) is still the element Pi read", async () => {
    const { control, calls } = make();
    const session = await start(control);

    // Pi reads the name field [2] in focus; the owner then clicks into the password field.
    const { text } = await control.screen(session, "demo_app.py");

    assert.match(text, /2 text {2}Secondary Actions: activate States: focused/);
    control.takeOver(7, true);
    await control.input(7, { type: "tap", x: 100, y: 70 });
    control.takeOver(7, false);
    assert.doesNotMatch(control.outlineOf(session, DEMO)!.elements.find((each) => each.index === 2)!.what, /focused/);
    await control.act(session, undefined, { op: "type", index: 2, text: "Tuan", replace: true }, NO_ASK);
    assert.deepEqual(calls().at(-1), { tool: "set_value", args: { app: "demo_app.py", element_index: "2", value: "Tuan" } });
    // A tick shows as a state of the same element.
    const ticked = await control.act(session, undefined, { op: "press", index: 4 }, NO_ASK);

    assert.match(ticked.text, /4 check box Shout Secondary Actions: click States: checked/);
    assert.deepEqual(control.outlineOf(session, DEMO)!.elements.find((each) => each.index === 4)!.states, ["checked"]);
    await control.end("m1", "test over");
});

test("an action names the newest read of its app (the panel's too), and the window when its app has several", async () => {
    const { control, rawCalls } = make({ env: { FAKE_OCU_COVER: "1" } });
    const session = await start(control, { apps: [DEMO, VIEWER] });

    await control.screen(session, "demo_app.py");
    const pis = control.outlineOf(session, DEMO)!.snapshot;

    // The panel reads the window again: that read is ocu's newest, so the action names it (Pi's own read is no longer
    // ocu's latest), and pi-phone still checks [2] is what Pi read.
    await control.setTab(7, "demo_app.py");
    const newest = control.outlineOf(session, DEMO)!.snapshot;

    assert.ok(pis !== undefined && newest !== undefined && pis !== newest);
    await control.act(session, undefined, { op: "type", index: 2, text: "Tuan", replace: true }, NO_ASK);
    assert.deepEqual(rawCalls().at(-1), { tool: "set_value", args: { app: "demo_app.py", element_index: "2", value: "Tuan", snapshot_id: newest } });
    // Viewer's name matches two windows: the action names the one read.
    await control.screen(session, "viewer");
    await control.act(session, "viewer", { op: "press", index: 1 }, NO_ASK);
    assert.equal(rawCalls().at(-1)!.args.window_id, control.outlineOf(session, VIEWER)!.windowId);
    assert.match(String(rawCalls().at(-1)!.args.window_id), /^4242:\d+$/);
    // Reads name no snapshot.
    assert.ok(rawCalls().filter((each) => each.tool === "get_app_state").every((each) => each.args.snapshot_id === undefined));
    await control.end("m1", "test over");
});

test("a read of the panel's sent just before Pi acts: the action takes its turn after it, names it, and checks its element in it (PP-470)", async () => {
    const { control, rawCalls } = make();
    const session = await start(control);

    await control.screen(session, "demo_app.py");
    // The tab starts watching: its read goes to ocu at once, and Pi's click comes before ocu has answered it. The click
    // names that read (ocu's newest), not Pi's, which ocu would refuse as stale.
    control.watch(7, true);
    const greeted = await control.act(session, undefined, { op: "press", index: 5 }, NO_ASK);

    assert.match(greeted.text, /label Hello, stranger!/);
    assert.deepEqual(
        rawCalls()
            .slice(-2)
            .map((each) => [each.tool, each.args.snapshot_id]),
        [
            ["get_app_state", undefined],
            ["click", "s2"],
        ],
    );
    // Ticker's numbers move with every read: in the panel's read, [2] is no longer the OK Pi read, so the click is
    // refused before ocu gets it.
    assert.match((await control.screen(session, "ticker")).text, /2 push button OK/);
    control.watch(7, true);
    await assert.rejects(control.act(session, "ticker", { op: "press", index: 2 }, NO_ASK), /^Error: \[2\] in Ticker is no longer what you read \(the window changed\): read it again with computer_screen\.$/);
    assert.deepEqual(
        rawCalls()
            .filter((each) => each.args.app === "ticker")
            .map((each) => each.tool),
        ["get_app_state", "get_app_state"],
    );
    await control.end("m1", "test over");
});

test("ocu's stale_ref (the window changed under the read): Pi is told plainly to read it again, and nothing was done", async () => {
    const staleFile = join(root, `stale-${++made}`);
    const { control, calls } = make({ env: { FAKE_OCU_STALE: staleFile } });
    const session = await start(control);

    await control.screen(session, "demo_app.py");
    writeFileSync(staleFile, "");
    const refused = await control.act(session, undefined, { op: "press", index: 5 }, NO_ASK).then(
        () => assert.fail("the click went through"),
        (error: Error) => error.message,
    );

    assert.equal(refused, "Pi OCU Demo changed since it was read (that element is no longer there as you read it, or its window was replaced): nothing was done. Read it again with computer_screen and use the new numbers.");
    assert.doesNotMatch((await control.screen(session, "demo_app.py")).text, /Hello/);
    assert.equal(calls().filter((each) => each.tool === "click").length, 1);
    await control.end("m1", "test over");
});

test("Pi's click at a point needs the session's real-mouse mode (the owner's yes on the card): without it refused before ocu; with it, headed", async () => {
    const { control, calls } = make();
    const session = await start(control);

    await control.screen(session, "demo_app.py");
    await assert.rejects(
        control.act(session, undefined, { op: "click", x: 200, y: 140 }, NO_ASK),
        /Clicking a point \(200,140\) needs the real-mouse mode, which this session has not got: press an element by its number or label instead, ask for a session with real_mouse: true/,
    );
    assert.equal(calls().filter((each) => each.tool === "click").length, 0, "no click reached ocu");
    // An element's click is ocu's own, in the background: no real-mouse mode needed on Linux.
    await control.act(session, undefined, { op: "click", index: 5 }, NO_ASK);
    assert.equal(calls().at(-1)!.args.headed, undefined);
    control.takeOver(7, true);
    await control.input(7, { type: "tap", x: 200, y: 140 });
    assert.equal(calls().at(-1)!.args.headed, true);
    control.takeOver(7, false);
    await control.end("m1", "test over");

    const mouse = make();
    const real = await mouse.control.start({ ...SESSION_BASE, realMouse: true });

    await mouse.control.screen(real, "demo_app.py");
    const clicked = await mouse.control.act(real, undefined, { op: "click", x: 200, y: 140, count: 2 }, NO_ASK);

    assert.equal(clicked.did, "Double-clicked (200,140).");
    assert.deepEqual(mouse.calls().at(-1), { tool: "click", args: { app: "demo_app.py", x: 200, y: 140, headed: true, click_count: 2 } });
    await mouse.control.end("m1", "test over");
});

test("a covered window: black parts listed in the picture, the panel's note; a minimised one: ocu's reason, no picture", async () => {
    const { control } = make({ env: { FAKE_OCU_COVER: "1" } });
    const session = await start(control, { apps: [DEMO, VIEWER, NOTES] });

    assert.equal(control.panelOf("m1")!.cover, null);
    const shot = await control.picture(session, "viewer");

    assert.deepEqual(shot.covered, [{ x: 300, y: 0, width: 120, height: 80 }]);
    assert.equal(control.panelOf("m1")!.tab, "viewer");
    assert.equal(control.panelOf("m1")!.cover, "partial");
    await assert.rejects(control.picture(session, "notes"), /^Error: ocu sent no picture of Notes: Screenshot omitted: the window is minimised\. Restore it, then read it again\.$/);
    assert.equal(control.panelOf("m1")!.cover, "minimized");
    await control.setTab(7, "demo_app.py");
    assert.equal(control.panelOf("m1")!.cover, null);
    await control.end("m1", "test over");
});

test("computer_act on Send asks the owner first (PP-455): denied, ocu never gets it; approved, it is done once, and the next asks again; Save draft does not ask", async () => {
    const { control, calls } = make({ env: { FAKE_OCU_MAIL: "1" } });
    const MAIL = { label: "Mail", name: "mail" };
    const session = await start(control, { apps: [MAIL] });

    await control.screen(session, "mail");
    const denied = answering("Tuan denied it on the card:");

    await assert.rejects(
        control.act(session, undefined, { op: "press", index: 1 }, { tool: "computer_act", approve: denied }),
        /^Error: Tuan denied it on the card: nothing was done \(the action: Pressed \[1\] push button Send; it may pay, send, book or delete: send\)\.$/,
    );
    assert.deepEqual(denied.asked, [{ tool: "computer_act", control: "push button Send", risk: { word: "send", found: "name" }, where: "Mail \u2014 Mail", place: "computer" }]);
    // Enter on the focused Send, its click, and a press found by its label, ask as a press does.
    await assert.rejects(control.act(session, undefined, { op: "key", key: "Return" }, { tool: "computer_act", approve: denied }), /nothing was done/);
    await assert.rejects(control.act(session, undefined, { op: "click", index: 1 }, { tool: "computer_act", approve: denied }), /nothing was done/);
    await assert.rejects(control.act(session, undefined, { op: "press", label: "Send" }, { tool: "computer_act", approve: denied }), /nothing was done/);
    assert.equal(calls().filter((each) => each.tool !== "get_app_state").length, 0, "ocu got none of them");
    assert.match((await control.screen(session, "mail")).text, /label Draft/);

    const approve = answering();
    const sent = await control.act(session, undefined, { op: "press", index: 1 }, { tool: "computer_run", approve });

    assert.match(sent.text, /label Sent/);
    assert.deepEqual(approve.asked.map((step) => step.tool), ["computer_run"]);
    await control.act(session, undefined, { op: "press", index: 1 }, { tool: "computer_act", approve });
    assert.equal(approve.asked.length, 2, "each Send asks again");
    assert.equal(calls().filter((each) => each.tool === "click").length, 2);
    await control.act(session, undefined, { op: "press", index: 2 }, NO_ASK);
    await control.end("m1", "test over");
});
