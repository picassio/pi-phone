// What sessions' commands leave running (PP-704, `background.ts`): the marks every command carries, the trees of marked
// processes whose command ended, their ports and output, and Stop. The pure parts on made-up `/proc` readings; then a
// real background process on this machine (phone or Linux), found, with its port, and stopped. Windows machines (PP-714)
// on the look's lines and a machine that answers as one: its script, its ports by process, Stop with taskkill.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ExecutionEnv } from "@earendil-works/pi-durable/env";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import {
    BackgroundProcesses,
    commandOf,
    type LeftProcess,
    LINUX_SCRIPT,
    parseLinuxScan,
    parseListening,
    parseMarks,
    parseStat,
    parseWindowsScan,
    PHONE,
    portsNamed,
    type RawProcess,
    tailText,
    treesOf,
    WINDOWS_SCRIPT,
    windowsArgv,
    windowsKillScript,
} from "../src/server/background.ts";
import { Jobs } from "../src/server/jobs.ts";

const raw = (pid: number, ppid: number, run: string, more: Partial<RawProcess> = {}): RawProcess => ({
    pid,
    ppid,
    start: pid * 10,
    state: "S",
    conversation: 7,
    run,
    argv: [`p${pid}`],
    sockets: [],
    ...more,
});

test("stat, marks and listening sockets are read as /proc writes them", () => {
    assert.deepEqual(parseStat("4242 (node (vite) x) S 1 4242 4242 0 -1 4194560 1 0 0 0 5 1 0 0 20 0 11 0 987654 0 0"), { state: "S", ppid: 1, start: 987654 });
    assert.equal(parseStat("garbage"), undefined);
    assert.deepEqual(parseMarks(["PATH=/bin", "PI_PHONE_SESSION=12", "PI_PHONE_RUN=srv1.ab12.3", "PORT=5173"]), { conversation: 12, run: "srv1.ab12.3", port: 5173 });
    assert.equal(parseMarks(["PI_PHONE_SESSION=12"]), undefined, "a run mark is needed too");
    assert.equal(parseMarks(["PI_PHONE_SESSION=12", "PI_PHONE_RUN=$(rm -rf)"]), undefined, "only a token of the app's shape");
    const tcp = [
        "  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode",
        "   0: 0100007F:1F90 00000000:0000 0A 00000000:00000000 00:00000000 00000000  1000        0 55501 1 0000000000000000 100 0 0 10 0",
        "   1: 0100007F:1F91 0100007F:9C40 01 00000000:00000000 00:00000000 00000000  1000        0 55502 1 0000000000000000 100 0 0 10 0",
    ].join("\n");
    assert.deepEqual([...parseListening(tcp)], [[55501, 8080]], "only listening sockets");
});

test("the trees left running: from a process whose parent is not left, without the commands at work or zombies", () => {
    const processes = [
        raw(100, 1, "b.1", { argv: ["npm", "run", "dev"] }),
        raw(101, 100, "b.1"),
        raw(102, 101, "b.1"),
        raw(200, 50, "b.2"),
        raw(300, 1, "b.3", { state: "Z" }),
        raw(400, 1, "b.4"),
    ];
    const trees = treesOf(processes, new Set(["b.2"]));

    assert.deepEqual(trees.map((tree) => tree.map((each) => each.pid)), [[100, 101, 102], [400]]);
    assert.equal(commandOf(trees[0]![0]!.argv), "npm run dev");
    assert.equal(commandOf(["node", "-e", "console.log('hi there')"]), `node -e "console.log('hi there')"`);
});

test("the ports a process names, tried on the phone", () => {
    // (Not the app's own server path: isolation.test.ts takes a test naming it for one that starts a server.)
    assert.deepEqual(portsNamed(["node", "app/server.ts", "--port", "8788"], undefined, undefined), [8788]);
    assert.deepEqual(portsNamed(["vite", "--port=5173"], 3000, undefined), [3000, 5173]);
    assert.deepEqual(portsNamed(["ssh", "-N", "-L", "5173:localhost:5173", "devbox"], undefined, undefined), [5173]);
    assert.deepEqual(portsNamed(["python3", "-m", "http.server", "8000"], undefined, undefined), [8000]);
    assert.deepEqual(portsNamed(["npm", "run", "dev"], undefined, "\u001b[32m  ➜  Local:   http://localhost:5174/\u001b[0m\nListening on port 9229\n"), [5174, 9229]);
    assert.deepEqual(portsNamed(["sleep", "99999"], undefined, "took 123456 ms"), []);
});

test("the end of an output file: escape codes out, a progress line as it ended, its last lines", () => {
    assert.equal(tailText("a\nb\u001b[1mbold\u001b[0m\n10%\r50%\r100%\n\n"), "a\nbbold\n100%");
    assert.equal(tailText(Array.from({ length: 30 }, (_, index) => `line ${index}`).join("\n")).split("\n").length, 12);
});

test("a Linux machine's look is read back from the script's lines", () => {
    const b64 = (text: string) => Buffer.from(text).toString("base64");
    const output = [
        "U 1000.50",
        "N 0100007F:1F90 55501",
        "N 00000000000000000000000000000000:14E9 55502",
        "P 4242",
        "E PI_PHONE_SESSION=12 PI_PHONE_RUN=srv1.ab12.3 ",
        `S ${b64("4242 (node) S 1 4242 4242 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 50000 0 0")}`,
        `C ${b64("node\0server.js\0")}`,
        "F /tmp/server.log",
        "K 55501 77 ",
        `O ${b64("ready on http://localhost:8080\n")}`,
        "P 4243",
        "E PI_PHONE_SESSION=12 PI_PHONE_RUN=srv1.ab12.3 ",
        `S ${b64("4243 (sh) S 4242 4242 4242 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 50010 0 0")}`,
        `C ${b64("sh\0")}`,
        "F pipe:[999]",
        "K ",
    ].join("\n");
    const scan = parseLinuxScan(output);

    assert.equal(scan.uptimeSeconds, 1000.5);
    assert.deepEqual([...scan.listening!], [[55501, 8080], [55502, 5353]]);
    assert.equal(scan.processes.length, 2);
    assert.deepEqual(scan.processes[0], {
        pid: 4242,
        ppid: 1,
        start: 50000,
        state: "S",
        conversation: 12,
        run: "srv1.ab12.3",
        argv: ["node", "server.js"],
        out: "/tmp/server.log",
        tail: "ready on http://localhost:8080\n",
        sockets: [55501, 77],
    });
    assert.throws(() => parseLinuxScan("U \n"), /uptime/);
});

const b64 = (text: string) => Buffer.from(text).toString("base64");
/** The Windows PowerShell a Git Bash line runs (`-EncodedCommand`), as text. */
const powerShellOf = (script: string): string => Buffer.from(/-EncodedCommand (\S+)/.exec(script)?.[1] ?? "", "base64").toString("utf16le");

test("a Windows command line is split into words as programs read it", () => {
    assert.deepEqual(windowsArgv(String.raw`"C:\Program Files\nodejs\node.exe" server.js --port 5173`), [String.raw`C:\Program Files\nodejs\node.exe`, "server.js", "--port", "5173"]);
    assert.deepEqual(windowsArgv(String.raw`node.exe -e "console.log(\"hi there\")"`), ["node.exe", "-e", 'console.log("hi there")']);
    assert.deepEqual(windowsArgv(String.raw`C:\x\a.exe "C:\dir with space\\" b\c "say ""hi"""`), [String.raw`C:\x\a.exe`, "C:\\dir with space\\", String.raw`b\c`, 'say "hi"']);
    assert.deepEqual(windowsArgv("python.exe  -m   http.server 8000 "), ["python.exe", "-m", "http.server", "8000"]);
    assert.deepEqual(windowsArgv(""), []);
});

test("a Windows machine's look is read back from its lines: start in hundredths since 1601, ports by process", () => {
    const output = [
        "U 13412345678.5",
        "P 9100",
        "E PI_PHONE_SESSION=12 PI_PHONE_RUN=srv1.ab12.3",
        "W 8000 1341234500000 R",
        `C ${b64(String.raw`"C:\Program Files\nodejs\node.exe" server.js`)}`,
        `F ${b64(String.raw`C:\Users\Tú\work\server.log`)}`,
        `O ${b64("ready on http://localhost:5173\r\n")}`,
        "P 9101",
        "E PI_PHONE_SESSION=12 PI_PHONE_RUN=srv1.ab12.3",
        "W 9100 1341234500050 Z",
        `C ${b64("conhost.exe 0x4")}`,
        "P 9102",
        "E PI_PHONE_RUN=srv1.ab12.3",
        "W 1 1341234500060 R",
        "T 9100 5173",
        "T 9100 5173",
        "T 9100 9229",
        "T 4 445",
        "",
    ].join("\r\n");
    const scan = parseWindowsScan(output);

    assert.equal(scan.uptimeSeconds, 13412345678.5);
    assert.deepEqual([...scan.listening!], [], "ports are known by process, not by socket");
    assert.deepEqual(scan.processes, [
        {
            pid: 9100,
            ppid: 8000,
            start: 1341234500000,
            state: "R",
            conversation: 12,
            run: "srv1.ab12.3",
            argv: [String.raw`C:\Program Files\nodejs\node.exe`, "server.js"],
            out: String.raw`C:\Users\Tú\work\server.log`,
            tail: "ready on http://localhost:5173\r\n",
            sockets: [],
            listens: [5173, 9229],
        },
        { pid: 9101, ppid: 9100, start: 1341234500050, state: "Z", conversation: 12, run: "srv1.ab12.3", argv: ["conhost.exe", "0x4"], sockets: [] },
    ], "one without its session's mark is not a session's");
    assert.throws(() => parseWindowsScan("P 1\n"), /did not say its time/);
});

test("the Windows look runs Windows PowerShell from Git Bash with the C# and Get-NetTCPConnection; Stop is taskkill, then Stop-Process", () => {
    assert.match(WINDOWS_SCRIPT, /^command -v powershell\.exe /);
    assert.match(WINDOWS_SCRIPT, /\nexport MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='\*'\nexec powershell\.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand [A-Za-z0-9+/=]+$/);
    const script = powerShellOf(WINDOWS_SCRIPT);

    assert.match(script, /\[Environment\]::Is64BitProcess/);
    assert.match(script, /NtQueryInformationProcess/);
    assert.match(script, /\[PiPhoneLeft\]::Scan\('PI_PHONE_SESSION=', 'PI_PHONE_RUN=', 4096\)/);
    assert.match(script, /Get-NetTCPConnection -State Listen/);
    assert.match(script, /if \(text\.StartsWith\(@"\\\\\?\\UNC\\"\)\) return @"\\\\" \+ text\.Substring\(8\);/, "the C#'s verbatim strings keep their backslashes");
    assert.ok(WINDOWS_SCRIPT.length < 30_000, `a Windows command line holds 32,767 characters: ${WINDOWS_SCRIPT.length}`);
    assert.match(powerShellOf(windowsKillScript([12, 34], "TERM")), /^foreach \(\$id in @\(12,34\)\) \{ & taskkill\.exe \/PID \$id 2>&1 \| Out-Null \}\nexit 0$/);
    assert.match(powerShellOf(windowsKillScript([12, 34], "KILL")), /^Stop-Process -Id 12,34 -Force -ErrorAction SilentlyContinue\nexit 0$/);
});

/** The module on this machine's own processes, as the app wires it (without a session list or machines). */
function local(changes: { count: number }, dataDir = mkdtempSync(join(tmpdir(), "background-"))) {
    const jobs = new Jobs({ dataDir });
    const background = new BackgroundProcesses({
        dataDir,
        jobs,
        rootOf: (conversation) => (conversation === 987_658 ? 987_657 : conversation),
        machineOf: () => undefined,
        envOf: () => {
            throw new Error("no machines here");
        },
        machine: () => undefined,
        redact: (text) => text.replaceAll("s3cret", "[secret]"),
        ownPort: () => undefined,
        changed: () => {
            changes.count++;
        },
        log: () => {},
    });

    return { background, dataDir, jobs };
}

test("a command's background process is found once the command ended, with its port and output, and Stop ends it", { skip: !["linux", "android"].includes(process.platform) }, async () => {
    const changes = { count: 0 };
    const { background, dataDir, jobs } = local(changes);
    const work = mkdtempSync(join(tmpdir(), "background-work-"));
    const env = background.wrap(new NodeExecutionEnv({ cwd: work }), 987_658, work);
    const port = 20000 + Math.floor(Math.random() * 20000);
    const server = `require("http").createServer((q, r) => r.end("ok")).listen(${port}, "127.0.0.1", () => console.log("listening on port ${port} s3cret"))`;

    background.start();

    try {
        // Left running: the subshell ends at once, the server runs on with the command's marks.
        const result = await env.exec(`(setsid node -e '${server}' > server.log 2>&1 &); sleep 1; echo started`, {}, BACKGROUND_CONTEXT);

        assert.ok(result.ok);
        const ours = async () => (await background.look(PHONE)).filter((each) => each.conversation === 987_658);
        let found = await ours();

        for (let tries = 0; tries < 20 && (found.length === 0 || found[0]!.ports.length === 0); tries++) {
            await new Promise((resolve) => setTimeout(resolve, 250));
            found = await ours();
        }

        assert.equal(found.length, 1, JSON.stringify(found));
        const [left] = found;

        assert.equal(left!.session, 987_657, "a subagent's process shows on its session");
        assert.equal(left!.conversation, 987_658);
        assert.match(left!.command, /^node -e /);
        assert.deepEqual(left!.ports, [port]);
        assert.equal(left!.file, join(work, "server.log"));
        assert.match(left!.tail ?? "", /listening on port \d+ \[secret\]/, "its keys hidden");
        assert.ok(Math.abs(Date.now() - left!.since) < 60_000, `since ${left!.since}`);
        assert.deepEqual(background.counts().get(987_657), { count: 1, ports: [port] });
        assert.ok(changes.count > 0, "the session list hears of it");

        // A command at work is not left running.
        const running = env.exec("sleep 2", {}, BACKGROUND_CONTEXT);
        await new Promise((resolve) => setTimeout(resolve, 500));
        assert.equal((await ours()).length, 1, "the sleep at work is not counted");
        await running;

        assert.deepEqual(await background.stop(left!.key), { stopped: true, left: 0 });
        assert.deepEqual(await ours(), []);

        // Stop is a job (PP-731): the tree's output and the signal are kept after it is gone.
        const [stop] = jobs.list({ kind: "background.stop" });

        assert.equal(stop?.phase, "done");
        assert.equal(stop?.conversation, 987_658);
        assert.deepEqual(stop?.result, { stopped: true, left: 0 });
        assert.match(stop?.output.text ?? "", /listening on port \d+ \[secret\][\s\S]*\[pi-phone\] SIGTERM to \d+/);
        assert.equal(background.counts().get(987_657), undefined);
    } finally {
        background.close();
        rmSync(work, { recursive: true, force: true });
        rmSync(dataDir, { recursive: true, force: true });
    }
});

test("another pi-phone's processes on the same machine are not its; its own are found again after a restart", { skip: !["linux", "android"].includes(process.platform) }, async () => {
    const changes = { count: 0 };
    const mine = local(changes);
    const theirs = local(changes);
    const work = mkdtempSync(join(tmpdir(), "background-work-"));
    const ofTheirs = (list: LeftProcess[]) => list.filter((each) => each.conversation === 987_660);
    let again: BackgroundProcesses | undefined;

    try {
        await theirs.background.wrap(new NodeExecutionEnv({ cwd: work }), 987_660, work).exec("(setsid sleep 60 > /dev/null 2>&1 &); sleep 0.3", {}, BACKGROUND_CONTEXT);
        let found = ofTheirs(await theirs.background.look(PHONE));

        for (let tries = 0; tries < 20 && found.length === 0; tries++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            found = ofTheirs(await theirs.background.look(PHONE));
        }

        assert.equal(found.length, 1);
        mine.background.start();
        assert.deepEqual(ofTheirs(await mine.background.look(PHONE)), [], "not this pi-phone's");

        // The same data folder after a restart: the same id, so the process is its own still.
        theirs.background.close();
        again = local(changes, theirs.dataDir).background;
        again.start();
        const after = ofTheirs(await again.look(PHONE));

        assert.deepEqual(after.map((each) => each.key), found.map((each) => each.key));
        assert.deepEqual(await again.stop(after[0]!.key), { stopped: true, left: 0 });
    } finally {
        mine.background.close();
        again?.close();
        rmSync(work, { recursive: true, force: true });
        rmSync(mine.dataDir, { recursive: true, force: true });
        rmSync(theirs.dataDir, { recursive: true, force: true });
    }
});

test("on a Windows machine: a command's process left running is found with its ports and output, and Stop ends it with taskkill, then Stop-Process", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "background-"));
    const machine = { id: "win1", cwd: "machine:win1:C:/Users/x/work", platform: "windows" };
    const sent: string[] = [];
    let alive = new Set([9100, 9101]);
    let failure: string | undefined;
    // Its run tokens start with this pi-phone's id, which the first command gives away.
    let run = "";
    const answer = (command: string): { exitCode: number; stdout: string; stderr?: string } => {
        if (command === WINDOWS_SCRIPT) {
            if (failure !== undefined) {
                return { exitCode: 1, stdout: "", stderr: `Add-Type : Cannot add type.\r\n${failure}\r\n` };
            }

            const lines = ["U 13412345678.5"];

            if (alive.has(9100)) {
                lines.push("P 9100", `E PI_PHONE_SESSION=31 PI_PHONE_RUN=${run}`, "W 8000 1341234500000 R", `C ${b64('"C:\\Program Files\\nodejs\\node.exe" server.js s3cret')}`);
                lines.push(`F ${b64("C:\\Users\\x\\work\\server.log")}`, `O ${b64("listening s3cret\r\n")}`);
            }

            if (alive.has(9101)) {
                lines.push("P 9101", `E PI_PHONE_SESSION=31 PI_PHONE_RUN=${run}`, "W 9100 1341234500050 R", `C ${b64("node.exe worker.js")}`);
            }

            lines.push("T 9101 5173");

            return { exitCode: 0, stdout: `${lines.join("\r\n")}\r\n` };
        }

        if (command.includes("-EncodedCommand")) {
            const said = powerShellOf(command);

            sent.push(said);

            if (said.startsWith("Stop-Process")) {
                alive = new Set();
            }

            return { exitCode: 0, stdout: "" };
        }

        // The session's own command: what it leaves running carries its marks.
        return { exitCode: 0, stdout: "started\n" };
    };
    const env = {
        exec: async (command: string | readonly string[], options: Parameters<ExecutionEnv["exec"]>[1]) => {
            const text = typeof command === "string" ? command : command.join(" ");

            if (options?.env?.PI_PHONE_RUN !== undefined) {
                run = options.env.PI_PHONE_RUN;
            }

            const { exitCode, stdout, stderr } = answer(text);

            options?.onOutput?.(stdout, BACKGROUND_CONTEXT, { stream: "stdout" });

            if (stderr !== undefined) {
                options?.onOutput?.(stderr, BACKGROUND_CONTEXT, { stream: "stderr" });
            }

            return { ok: true as const, value: { exitCode } };
        },
    } as unknown as ExecutionEnv;
    const background = new BackgroundProcesses({
        dataDir,
        jobs: new Jobs({ dataDir }),
        rootOf: (conversation) => conversation,
        machineOf: (cwd) => (cwd.startsWith("machine:win1:") ? machine.id : undefined),
        envOf: () => env,
        machine: (id) => (id === machine.id ? { name: "laptop", platform: machine.platform } : undefined),
        redact: (text) => text.replaceAll("s3cret", "[secret]"),
        ownPort: () => undefined,
        changed: () => {},
        log: () => {},
    });

    try {
        const result = await background.wrap(env, 31, machine.cwd).exec("node server.js > server.log 2>&1 &", {}, BACKGROUND_CONTEXT);

        assert.ok(result.ok);
        assert.match(run, /^[a-z0-9]+\.[a-z0-9]+\.1$/);
        const [left, ...more] = await background.look(machine.id);

        assert.deepEqual(more, []);
        assert.equal(left!.machine, "laptop");
        assert.equal(left!.session, 31);
        assert.equal(left!.key, "win1.9100.1341234500000");
        assert.deepEqual(left!.pids, [{ pid: 9100, start: 1341234500000 }, { pid: 9101, start: 1341234500050 }]);
        assert.equal(left!.command, String.raw`"C:\Program Files\nodejs\node.exe" server.js [secret]`, "its words, its keys hidden");
        assert.deepEqual(left!.ports, [5173], "the tree's ports, by process");
        assert.equal(left!.file, String.raw`C:\Users\x\work\server.log`);
        assert.equal(left!.tail, "listening [secret]");
        // Started 13412345678.5 - 13412345000.00 s = 678.5 s before the machine's now.
        assert.ok(Math.abs(Date.now() - 678_500 - left!.since) < 5000, `since ${left!.since}`);

        assert.deepEqual(await background.stop(left!.key), { stopped: true, left: 0 });
        assert.deepEqual(sent, ["foreach ($id in @(9100,9101)) { & taskkill.exe /PID $id 2>&1 | Out-Null }\nexit 0", "Stop-Process -Id 9100,9101 -Force -ErrorAction SilentlyContinue\nexit 0"]);
        assert.deepEqual(background.problems(), []);

        // A look that fails says why, in Windows PowerShell's words.
        failure = "error CS0103: The name 'x' does not exist";
        assert.deepEqual(await background.look(machine.id), []);
        assert.deepEqual(background.problems(), [
            { place: "win1", machine: "laptop", error: "The look on Windows ended with exit code 1: Add-Type : Cannot add type.\nerror CS0103: The name 'x' does not exist" },
        ]);
    } finally {
        background.close();
        rmSync(dataDir, { recursive: true, force: true });
    }
});

test("the Linux script finds what the phone's reading finds", { skip: process.platform !== "linux" }, async () => {
    const changes = { count: 0 };
    const { background, dataDir } = local(changes);
    const work = mkdtempSync(join(tmpdir(), "background-work-"));
    const env = background.wrap(new NodeExecutionEnv({ cwd: work }), 987_659, work);

    try {
        await env.exec("(setsid sleep 30 > sleep.log 2>&1 &)", {}, BACKGROUND_CONTEXT);
        const look = async () => {
            let output = "";
            const result = await new NodeExecutionEnv({ cwd: work }).exec(LINUX_SCRIPT, { onOutput: (text, _context, info) => (output += info.stream === "stdout" ? text : "") }, BACKGROUND_CONTEXT);

            assert.ok(result.ok);

            return { output, sleep: parseLinuxScan(output).processes.find((each) => each.argv[0] === "sleep" && each.argv[1] === "30" && each.conversation === 987_659) };
        };
        // The subshell forks before sleep runs: until then the marked process is the shell.
        let seen = await look();

        for (let tries = 0; tries < 20 && seen.sleep === undefined; tries++) {
            await new Promise((resolve) => setTimeout(resolve, 100));
            seen = await look();
        }

        const { sleep, output } = seen;

        assert.ok(sleep !== undefined, output);
        assert.equal(sleep.conversation, 987_659);
        assert.equal(sleep.out, join(work, "sleep.log"));
        process.kill(sleep.pid, "SIGKILL");
    } finally {
        background.close();
        rmSync(work, { recursive: true, force: true });
        rmSync(dataDir, { recursive: true, force: true });
    }
});
