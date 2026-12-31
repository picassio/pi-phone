// What sessions' commands leave running (PP-704, `background.ts`): the marks every command carries, the trees of marked
// processes whose command ended, their ports and output, and Stop. The pure parts on made-up `/proc` readings; then a
// real background process on this machine (phone or Linux), found, with its port, and stopped.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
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
    PHONE,
    portsNamed,
    type RawProcess,
    tailText,
    treesOf,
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
