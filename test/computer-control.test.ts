// Computer control (PP-178) on a Linux machine's computer-use driver (PP-694), with the stand-in driver
// (`test/support/fake-driver.ts`, as the Linux driver) started as pi-phone starts it (`cuDriverStart`: the machine's
// desktop setup line first, then the tool's wrapper) by pi-env's local daemon, and the stand-in window on the machine
// (`fake-sign.ts`). A machine needs the driver at pi-phone's version; a session asks the driver first (a Wayland desktop
// is refused in the driver's words), then shows its window (nothing starts without it); the setup line goes before both,
// and setting it ends the driver so the next call starts it with the line. It ends at its time, on Stop on the machine,
// after Pi's run, or when the owner puts its app on the Never list; a restart ends it, the Never list and setup lines stay.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { Connection, localDaemon } from "@earendil-works/pi-env";
import { ComputerControl, type ComputerMachine, typesCharacter } from "../src/server/computer-control.ts";
import { parseOutline, pngSize } from "../src/server/computer-outline.ts";
import { driverBackend } from "../src/server/computer/backend.ts";
import { DriverClients } from "../src/server/computer/driver-client.ts";
import { LINUX_SIGN, signCommand } from "../src/server/computer/sign.ts";
import { CU_DRIVER_TOOL, cuDriverStart, TOOLS_BIN } from "../src/server/machine-tools.ts";
import { NO_ASK } from "./no-card.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "computer-linux-")));
const FAKE = join(import.meta.dirname, "support", "fake-driver.ts");
const SIGN = join(import.meta.dirname, "support", "fake-sign.ts");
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

async function eventually(check: () => boolean, what: string): Promise<void> {
    for (const started = Date.now(); !check(); ) {
        if (Date.now() - started > 10_000) {
            throw new Error(`Timed out waiting for ${what}`);
        }

        await new Promise((resolve) => setTimeout(resolve, 50));
    }
}

const DRIVER = { [CU_DRIVER_TOOL.id]: CU_DRIVER_TOOL.version };
const SANDBOX: ComputerMachine = { id: "m1", name: "sandbox-01", platform: "linux", connected: true, tools: DRIVER };
const NOTEPAD = { label: "Untitled - Notepad", name: "Notepad" };
let count = 0;

/**
 * A control whose Linux machine runs the stand-in driver from a home of its own, through the cu-driver wrapper there, as
 * `app.ts` starts it: what the driver got, what its environment was as it started, and what the window was started with.
 */
function make(options: { env?: Record<string, string>; sign?: string; machines?: ComputerMachine[]; idleEndMs?: number; dataDir?: string } = {}) {
    const n = ++count;
    const home = join(root, `home-${n}`);
    const log = join(root, `driver-${n}.jsonl`);
    const envLog = join(root, `env-${n}.jsonl`);
    const signs: (readonly string[])[] = [];
    const lines: string[] = [];

    mkdirSync(join(home, TOOLS_BIN), { recursive: true });
    writeFileSync(join(home, TOOLS_BIN, "cu-driver"), `#!/bin/sh\nexec '${process.execPath}' '${FAKE}'\n`);
    chmodSync(join(home, TOOLS_BIN, "cu-driver"), 0o755);
    writeFileSync(log, "");
    const dataDir = options.dataDir ?? mkdtempSync(join(root, "data-"));
    let control: ComputerControl;
    const clients = new DriverClients({
        connection: () => connection,
        command: async (id) => ({
            cwd: home,
            argv: cuDriverStart({ name: "sandbox-01", remote: { platform: "linux", arch: "x64", home }, tools: DRIVER }, control.prepareOf(id)),
            env: { FAKE_DRIVER_LOG: log, FAKE_DRIVER_ENV_LOG: envLog, FAKE_DRIVER_SYSTEM: "linux", ...options.env },
        }),
        name: () => "sandbox-01",
    });

    control = new ComputerControl({
        dataDir,
        gateway: false,
        machines: () => options.machines ?? [SANDBOX],
        driver: (machine) => driverBackend(clients, machine),
        open: async (_machine, argv) => {
            signs.push(argv);

            return spawn(process.execPath, [SIGN], { stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, ...(options.sign === undefined ? {} : { FAKE_SIGN: options.sign }) } });
        },
        idleEndMs: options.idleEndMs ?? 60_000,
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
    /** The driver's environment, each time it started. */
    const starts = () =>
        existsSync(envLog)
            ? readFileSync(envLog, "utf8")
                  .trim()
                  .split("\n")
                  .map((line) => JSON.parse(line) as { DISPLAY: string | null; DBUS_SESSION_BUS_ADDRESS: string | null })
            : [];

    made.push({ control, clients });

    return { control, clients, requests, starts, signs, lines, dataDir };
}

const start = (control: ComputerControl, extra: { apps?: { label: string; name: string }[]; follow?: boolean } = {}) =>
    control.start({
        machine: "m1",
        machineName: "sandbox-01",
        conversationId: 7,
        session: 7,
        approvedBy: "owner",
        apps: extra.apps ?? [NOTEPAD],
        ...(extra.follow === undefined ? {} : { follow: extra.follow }),
        reason: "write",
        minutes: 15,
    });

test("the read as pi-phone parses it back: elements with frames and states, password fields, the focus, the window's number; a PNG's size; keys that type", () => {
    const outline = parseOutline(
        [
            "App=gedit (pid 27702)",
            'Window: "Notes", App: gedit.',
            "Window id: 4",
            'Other windows: 5 "Save \\"As\\"" (gedit)',
            "\t1 TextField Name Value: Ada States: focused Frame: {x: 12, y: 54, width: 396, height: 34}",
            "\t2 TextField Password [password] Frame: {x: 12, y: 96, width: 396, height: 34}",
            "\t3 Button States: of the union Frame: {x: 12, y: 140, width: 80, height: 30}",
            "",
            "The focused UI element is TextField Password [password].",
        ].join("\n"),
    );

    assert.equal(outline.app, "gedit");
    assert.equal(outline.window, "Notes");
    assert.equal(outline.windowId, "4");
    assert.deepEqual(outline.otherWindows, [{ id: "5", title: 'Save "As"', app: "gedit" }]);
    // What an element is leaves out what was typed into it and its states.
    assert.deepEqual(outline.elements[0], { index: 1, what: "TextField Name", name: "TextField Name", value: "Ada", frame: { x: 12, y: 54, width: 396, height: 34 }, password: false, states: ["focused"] });
    assert.equal(outline.elements[1]!.password, true);
    // Words that are no states stay in the name.
    assert.equal(outline.elements[2]!.name, "Button States: of the union");
    assert.equal(outline.focusedPassword, true);
    assert.deepEqual(pngSize("iVBORw0KGgoAAAANSUhEUgAAAaQAAADcCAIAAAA"), { width: 420, height: 220 });
    assert.equal(pngSize("aGVsbG8gd29ybGQ="), undefined);
    assert.equal(typesCharacter("a") && typesCharacter("shift+a") && typesCharacter("space") && typesCharacter("KP_1"), true);
    assert.equal(typesCharacter("Return") || typesCharacter("ctrl+a") || typesCharacter("BackSpace"), false);
});

test("a machine must be connected, on Linux, Windows or macOS, with the computer-use driver at pi-phone's version (ocu is not asked for)", () => {
    const { control } = make({
        machines: [
            SANDBOX,
            { id: "m2", name: "laptop", platform: "windows", connected: true, tools: DRIVER },
            { id: "m3", name: "devbox", platform: "linux", connected: true, tools: { ocu: "1.1.2-pp.3" } },
            { id: "m4", name: "off", connected: false },
            { id: "m5", name: "mac", platform: "darwin", connected: true, tools: {} },
            { id: "m6", name: "old-box", platform: "linux", connected: true, tools: { "cu-driver": "pp.1" } },
            { id: "m7", name: "phone", platform: "android", connected: true, tools: {} },
        ],
    });

    assert.equal(control.machine("SANDBOX-01").id, "m1");
    assert.equal(control.machine("laptop").id, "m2");
    assert.throws(() => control.machine("devbox"), /^Error: The computer-use driver is not installed on devbox: install it in Settings › Machines › devbox › Install tools \(Computer use driver\)\.$/);
    assert.throws(() => control.machine("mac"), /The computer-use driver is not installed on mac/);
    assert.throws(() => control.machine("old-box"), new RegExp(`The computer-use driver on old-box is pp\\.1, not ${CU_DRIVER_TOOL.version.replace(".", "\\.")}`));
    assert.throws(() => control.machine("phone"), /Computer control runs on Linux, Windows and macOS machines; phone is android/);
    assert.throws(() => control.machine("off"), /off is not connected/);
    assert.throws(() => control.machine("nope"), /There is no machine nope/);
    assert.deepEqual(
        control.machinesView().map((each) => [each.name, each.supported, each.driver, each.ready]),
        [
            ["sandbox-01", true, CU_DRIVER_TOOL.version, true],
            ["laptop", true, CU_DRIVER_TOOL.version, true],
            ["devbox", true, null, false],
            ["off", false, null, false],
            ["mac", true, null, false],
            ["old-box", true, "pp.1", false],
            ["phone", false, null, false],
        ],
    );
    // A desktop setup line is Linux's: the other drivers find their desktop themselves.
    assert.throws(() => control.setPrepare("m1", "a\nb"), /one shell line/);
    assert.throws(() => control.setPrepare("m2", "export DISPLAY=:1"), /A desktop setup line is for Linux machines; this one is Windows/);
    control.setPrepare("m2", "");
});

test("the driver installed since the app last looked at the machine's tools: it asks the machine again before refusing", async () => {
    const devbox: ComputerMachine = { id: "m3", name: "devbox", platform: "linux", connected: true, tools: {} };
    const asked: string[] = [];
    const control = new ComputerControl({
        dataDir: mkdtempSync(join(root, "data-")),
        gateway: false,
        machines: () => [devbox],
        driver: () => {
            throw new Error("not started here");
        },
        open: () => {
            throw new Error("not started here");
        },
        refreshTools: async (id) => {
            asked.push(id);
            devbox.tools = DRIVER;
        },
    });

    made.push({ control, clients: new DriverClients({ connection: () => connection, command: async () => ({ cwd: root, argv: [] }), name: () => "devbox" }) });
    assert.throws(() => control.machine("devbox"), /not installed on devbox/);
    assert.equal((await control.ready("devbox")).id, "m3");
    assert.deepEqual(asked, ["m3"]);
    // Known now: no second look.
    await control.ready("devbox");
    assert.deepEqual(asked, ["m3"]);
});

test("the desktop setup line runs before the driver (in its shell) and before the window; setting it ends the driver, which starts again with it", async () => {
    const { control, starts, signs } = make();

    control.setPrepare("m1", "export DISPLAY=:99 DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/pp694-bus");
    const apps = await control.apps("m1");

    assert.deepEqual(
        apps.map((each) => [each.name, each.never]),
        [
            ["Notepad", null],
            ["Calculator", null],
            ["1Password", "a password manager or authenticator"],
            ["Registry Editor", "run as an administrator, which the computer-use driver keeps away from"],
        ],
    );
    assert.deepEqual(starts(), [{ DISPLAY: ":99", DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/pp694-bus" }]);

    const session = await start(control);
    const text = `Pi is using this computer until ${/\d\d:\d\d/.exec(signs[0]![4]!)?.[0]} (pi-phone)`;

    assert.deepEqual(signs[0], ["/bin/sh", "-c", 'export DISPLAY=:99 DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/pp694-bus\nexec python3 -c "$0" "$1"', LINUX_SIGN, text]);
    assert.deepEqual(signCommand("linux", "hi"), ["/bin/sh", "-c", 'exec python3 -c "$0" "$1"', LINUX_SIGN, "hi"]);
    assert.match(LINUX_SIGN, /GLib\.set_prgname\("pi-phone"\)[\s\S]*set_keep_above\(True\)[\s\S]*set_accept_focus\(False\)/);
    assert.match((await control.screen(session, "Notepad")).text, /\t1 TextArea Text editor/);

    // A new line: the driver ends, and the next call starts it with the line (its numbers start again too).
    control.setPrepare("m1", "export DISPLAY=:7");
    await control.screen(session, "Notepad");
    assert.deepEqual(
        starts().map((each) => each.DISPLAY),
        [":99", ":7"],
    );
    await control.end("m1", "test over");
});

test("the setup line really runs first: the window's command and the driver's, run by sh, get the line's environment and the text as it is", async () => {
    const bin = join(root, "bin");
    const said = join(root, "said.txt");

    mkdirSync(bin, { recursive: true });
    // A python3 that says what it got, and the environment the line set.
    writeFileSync(join(bin, "python3"), `#!/bin/sh\nprintf '%s|%s|%s\\n' "$1" "$3" "$PP694" > '${said}'\n[ "$2" = "$PI_SIGN" ] && echo ready\n`);
    chmodSync(join(bin, "python3"), 0o755);
    const argv = signCommand("linux", "Pi's 'quoted' $HOME text", `export PATH='${bin}':$PATH PP694=yes`);
    const out = await new Promise<string>((resolve) => {
        const child = spawn(argv[0]!, argv.slice(1), { env: { ...process.env, PI_SIGN: LINUX_SIGN } });
        let text = "";

        child.stdout.on("data", (chunk: Buffer) => (text += chunk.toString()));
        child.on("exit", () => resolve(text));
    });

    assert.equal(out, "ready\n");
    assert.equal(readFileSync(said, "utf8"), "-c|Pi's 'quoted' $HOME text|yes\n");
});

test("a session asks the driver first: a Wayland desktop is refused in its words, nothing shown there; Linux's accessibility switch does not hold it up", async () => {
    const wayland = make({ env: { FAKE_DRIVER_PROBLEM: "this desktop runs Wayland, which the Linux driver does not support yet: it works on X11." } });

    await assert.rejects(start(wayland.control), /^Error: sandbox-01: this desktop runs Wayland, which the Linux driver does not support yet: it works on X11\.$/);
    assert.equal(wayland.signs.length, 0, "no window was shown");
    assert.equal(wayland.control.sessions().length, 0);
    assert.match((await wayland.control.driverState("m1")).line, /^Linux Ubuntu 24\.04 LTS \(6\.8\.0\), computer-use driver fake-driver-v1; this desktop runs Wayland/);

    const failing = make({ sign: "fail" });

    await assert.rejects(start(failing.control), /sandbox-01 could not show that Pi is using it, so the session did not start: ModuleNotFoundError: No module named 'gi'\. It needs python3 with GTK 3 \(python3-gi\) on its desktop\./);
    assert.equal(failing.control.sessions().length, 0);

    const { control, requests } = make();
    const session = await start(control);

    assert.equal(requests()[0]?.do, "status");
    assert.equal(control.active("m1"), session);
    assert.equal(session.until - session.startedAt, 15 * 60_000);
    assert.match((await control.driverState("m1")).line, /; ready; Apps that ask first show their accessibility not granted$/);
    // On the driver as everywhere: a password field takes no text of Pi's.
    await control.screen(session, "Notepad");
    await assert.rejects(control.act(session, undefined, { op: "type", index: 4, text: "hunter2" }, NO_ASK), /\[4\] is a password field: Pi never types a password as text/);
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

    // Stop may come before the session is up: then start says so, and it is stopped all the same.
    await start(stopped.control).catch((error: Error) => assert.match(error.message, /Stop was pressed on sandbox-01 as the session started/));
    await eventually(() => stopped.control.active("m1") === undefined, "Stop on the machine");
    assert.match(stopped.control.noSession("m1"), /Stop on the computer/);

    const never = make();

    await start(never.control);
    await never.control.addNever("Notepad");
    assert.equal(never.control.active("m1"), undefined);
    assert.match(never.control.noSession("m1"), /the owner put Untitled - Notepad on the Never list/);
    assert.equal(never.control.neverReason({ name: "Notepad", window: "Untitled - Notepad" }), "on the owner's Never list");
    never.control.removeNever("notepad");
    assert.equal(never.control.neverReason({ name: "Notepad", window: "Untitled - Notepad" }), undefined);
    assert.equal(never.control.neverReason({ name: "pi-phone" }), "pi-phone itself");
    assert.equal(never.control.neverReason({ name: "chrome", window: "Vietcombank - Google Chrome" }), "a banking or payment app");
});

test("a restart ends the session (its hold on the driver and its window went with the server); the Never list and setup lines stay", async () => {
    const first = make();

    // A line that fails stops the driver from starting, said with the shell's words.
    first.control.setPrepare("m1", ". ~/no-such-env.sh");
    await assert.rejects(start(first.control), /^Error: The computer-use driver did not start on sandbox-01: .*no-such-env\.sh/);
    first.control.setPrepare("m1", "export PP694=1");
    await first.control.addNever("Outlook");
    await start(first.control);
    const again = make({ dataDir: first.dataDir });

    assert.equal(again.control.sessions().length, 0);
    assert.match(again.control.noSession("m1"), /pi-phone restarted/);
    assert.equal(again.control.prepareOf("m1"), "export PP694=1");
    assert.deepEqual(again.control.neverList().own, [{ label: "Outlook" }]);
    await first.control.end("m1", "test over");
});
