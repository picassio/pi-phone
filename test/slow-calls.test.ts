// Timed synchronous calls (PP-612, src/server/slow-calls.ts): each synchronous call the main thread makes into the
// kernel (SQLite, fs, child_process, zlib) is timed; one over 200 ms writes a `pi-phone slow:` line with what it was
// and the code that called it, and the loop watch's stall line names the slow calls it held.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { LoopClock, type GcTotals, type LoopProbe, type LoopReading } from "../src/server/loop-watch-clock.ts";
import {
    addSlowCall,
    CALL_KINDS,
    commandWords,
    describeCalls,
    readSlowCalls,
    readTotals,
    shortFrames,
    slowShared,
    sqlWords,
    writeTotals,
    type CallTotals,
} from "../src/server/slow-calls-shared.ts";

test("a statement's first words, without its values", () => {
    assert.equal(sqlWords("SELECT * FROM entries WHERE id = 42 AND name = 'it''s a secret' AND data = x'00ff'"), "SELECT * FROM entries WHERE id = ? AND name = ? AND data = ?");
    assert.equal(sqlWords("INSERT INTO t2 (x,\n   label)   VALUES (?, -1.5e3)"), "INSERT INTO t2 (x, label) VALUES (?, -?)");
    assert.equal(sqlWords(`SELECT ${"column_name, ".repeat(10)} FROM t`), `SELECT ${"column_name, ".repeat(6)}column_name,…`);
});

test("a command's first two words, each cut", () => {
    assert.equal(commandWords(["git", "status", "--porcelain", "secret"]), "git status");
    assert.equal(commandWords(["sh"]), "sh");
    assert.equal(commandWords(["node", "x".repeat(40)]), `node ${"x".repeat(32)}…`);
});

test("the caller's frames, short: relative to the root, a package's from node_modules/ on", () => {
    const stack = [
        "Error",
        "    at fillTheTable (file:///repo/src/server/store.ts:11:5)",
        "    at Database.query (/repo/node_modules/@earendil-works/chord/dist/sqlite/node.js:80:20)",
        "    at async main (/tmp/other/server.mjs:20:1)",
        "    at node:internal/modules/run_main:123:4",
    ].join("\n");

    assert.deepEqual(shortFrames(stack, "/repo"), [
        "fillTheTable src/server/store.ts:11",
        "Database.query node_modules/@earendil-works/chord/dist/sqlite/node.js:80",
        "async main /tmp/other/server.mjs:20",
        "node:internal/modules/run_main:123",
    ]);
});

const totals = (ms: Partial<Record<(typeof CALL_KINDS)[number], [number, number]>>): CallTotals =>
    Object.fromEntries(CALL_KINDS.map((kind) => [kind, { ms: ms[kind]?.[0] ?? 0, count: ms[kind]?.[1] ?? 0 }])) as CallTotals;

test("the ring keeps the newest slow calls, read whole by another thread; the totals go through the buffer", () => {
    const view = slowShared();

    for (let n = 0; n < 20; n++) {
        addSlowCall(view, { end: 1000 + n, ms: 300 + n, text: `call ${n} é` });
    }

    const calls = readSlowCalls(view);

    assert.equal(calls.length, 16);
    assert.deepEqual(calls[0], { end: 1004, ms: 304, text: "call 4 é" });
    assert.deepEqual(calls.at(-1), { end: 1019, ms: 319, text: "call 19 é" });

    writeTotals(view, Float64Array.from([1500.25, 3, 2, 40, 0, 0, 7, 1]));
    assert.deepEqual(readTotals(view), totals({ sqlite: [1500.25, 3], fs: [2, 40], zlib: [7, 1] }));
});

test("a stall's part: time in calls by kind, and the slow calls in it, longest first", () => {
    const before = totals({ sqlite: [100, 50], fs: [10, 5] });
    const after = totals({ sqlite: [2700, 1550], fs: [10, 5], child_process: [1010, 1] });
    const slow = [
        { end: 900, ms: 300, text: "sqlite get \"SELECT ?\"; from before" },
        { end: 2600, ms: 1500, text: "sqlite run \"INSERT INTO t\"; from fillTheTable a.ts:3" },
        { end: 3700, ms: 1000, text: "child_process spawnSync sleep 1; from wait a.ts:9" },
        { end: 9000, ms: 400, text: "fs readFileSync /x; from after" },
    ];

    assert.equal(
        describeCalls(before, after, slow, 1000, 4000),
        'sync calls in it 3.6 s: sqlite 2.6 s in 1500, child_process 1.0 s in 1; slow calls: 1500 ms sqlite run "INSERT INTO t"; from fillTheTable a.ts:3 | 1000 ms child_process spawnSync sleep 1; from wait a.ts:9',
    );
    assert.equal(describeCalls(before, before, [], 1000, 4000), "sync calls in it: none; no call over 200 ms");
});

const T0 = Date.parse("2026-12-08T10:00:00.000Z");
const NO_GC: GcTotals = { ms: 0, count: 0, longestMs: 0, longestKind: 0 };
const probe = (at: number): LoopProbe => ({ at, mono: at - T0, late: 0, state: "S", user: 0, sys: 0, majflt: 0, processCpu: 0, processMajflt: 0 });

test("the stall line's end names the calls between its last beat and its first after", () => {
    const clock = new LoopClock();
    const slow = [{ end: T0 + 2900, ms: 2700, text: 'sqlite all "SELECT * FROM entries"; from listAll src/server/x.ts:4' }];
    const reading = (now: number, beat: number, calls: CallTotals): LoopReading => ({
        beat,
        label: "GET /api/poll",
        labelAt: T0 - 100,
        memory: () => ({ rss: 400e6, swap: 0 }),
        probe: probe(now),
        gc: NO_GC,
        calls: { totals: calls, slow: () => slow },
    });
    const base = totals({ sqlite: [500, 900] });
    const later = totals({ sqlite: [3250, 920] });

    clock.look(T0, reading(T0, T0, base));
    assert.equal(clock.look(T0 + 2600, reading(T0 + 2600, T0, base)).length, 1);
    assert.deepEqual(clock.look(T0 + 3100, reading(T0 + 3100, T0 + 3000, later)), []);
    const [line] = clock.look(T0 + 3600, reading(T0 + 3600, T0 + 3500, totals({ sqlite: [3300, 960] })));

    assert.match(
        line ?? "",
        /runs again after about 3\.0 s still .*; likely a synchronous wait \(asleep\); sync calls in it 2\.8 s: sqlite 2\.8 s in 20; slow calls: 2700 ms sqlite all "SELECT \* FROM entries"; from listAll src\/server\/x\.ts:4\n$/,
    );
});

const watch = pathToFileURL(join(import.meta.dirname, "../src/server/loop-watch.ts")).href;

test("a server's slow SQLite query, big read and child process are logged with the code that called them, fast calls are not, and the stall names them", () => {
    const folder = mkdtempSync(join(tmpdir(), "pi-phone-slow-"));
    // A FIFO that a child fills with 64 MB after a second: a big read that stands for that long.
    const script = `import { loopLabel, startLoopWatch } from ${JSON.stringify(watch)};
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { exec, spawn, spawnSync, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { gzipSync } from "node:zlib";
startLoopWatch();
// A timed function keeps what was on it: exec's promisified form resolves with stdout and stderr.
const { stdout } = await promisify(exec)("echo timed");
if (stdout !== "timed\\n") throw new Error("exec lost its promisified form: " + JSON.stringify(stdout));
const idle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const db = new DatabaseSync(${JSON.stringify(join(folder, "test.db"))});
db.exec("CREATE TABLE t (x INTEGER, label TEXT)");
const many = "WITH RECURSIVE c(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM c WHERE x < 3000000)";
function fastCalls() {
    writeFileSync(${JSON.stringify(join(folder, "small.txt"))}, "small");
    const statement = db.prepare("SELECT 1 + ? AS two");
    for (let n = 0; n < 2000; n++) {
        readFileSync(${JSON.stringify(join(folder, "small.txt"))});
        statement.get(n);
    }
    gzipSync("small");
}
function fillTheTable() {
    db.prepare(many + " INSERT INTO t SELECT x, 'secret-value' || x FROM c WHERE x > 424242").run();
}
function countThemOneByOne() {
    let rows = 0;
    for (const row of db.prepare(many + " SELECT count(*) AS n FROM c CROSS JOIN (SELECT 1 UNION ALL SELECT 2)").iterate()) rows += row.n;
    return rows;
}
function readTheBigFile() {
    spawn("sh", ["-c", 'sleep 1; exec head -c 67108864 /dev/zero > "$0"', ${JSON.stringify(join(folder, "fifo"))}], { stdio: "ignore" });
    return readFileSync(${JSON.stringify(join(folder, "fifo"))}).length;
}
function waitForAChild() {
    spawnSync("sleep", ["1"]);
}
execFileSync("mkfifo", [${JSON.stringify(join(folder, "fifo"))}]);
fastCalls();
await idle(1500);
loopLabel("doing slow things");
fillTheTable();
countThemOneByOne();
readTheBigFile();
waitForAChild();
await idle(2500);`;
    const file = join(folder, "server.mjs");

    writeFileSync(file, script);
    const ran = spawnSync(process.execPath, [file], { encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: folder } });
    const out = `${ran.stdout}${ran.stderr}`;

    rmSync(folder, { recursive: true, force: true });
    assert.equal(ran.status, 0, out);
    const lines = out.split("\n");
    const slowLine = (pattern: RegExp) => {
        const line = lines.find((each) => pattern.test(each));

        assert.ok(line !== undefined, `${pattern}\n${out}`);
        assert.match(line, /^pi-phone slow: \d{4}-\d\d-\d\dT[\d:.]+Z \d+ ms /, line);
        assert.ok(Number(/ (\d+) ms /.exec(line)![1]) > 200, line);

        return line;
    };
    const run = slowLine(/ sqlite run "WITH RECURSIVE c\(x\) AS \(SELECT \? UNION ALL SELECT x \+ \? FROM c WHERE x < \?\) INSERT INTO t [^"]*"; from fillTheTable \S+server\.mjs:\d+ < \S+server\.mjs:\d+/);
    const step = slowLine(/ sqlite iterate \(a step\) "WITH RECURSIVE .*"; from countThemOneByOne \S+server\.mjs:\d+ < /);
    const read = slowLine(/ fs readFileSync \S+\/fifo; from readTheBigFile \S+server\.mjs:\d+ < /);
    const child = slowLine(/ child_process spawnSync sleep 1; from waitForAChild \S+server\.mjs:\d+ < /);

    for (const line of [run, step, read, child]) {
        assert.doesNotMatch(line, /secret-value|424242|3000000/, "no values");
        assert.ok(line.split(" < ").length <= 6, line);
        assert.doesNotMatch(line, /slow-calls\.ts/, "not the timing's own frames");
    }

    assert.deepEqual(
        lines.filter((each) => each.includes("fastCalls")),
        [],
        "a fast call writes nothing",
    );
    const stall = lines.find((each) => each.includes(" runs again after about ") && each.includes("last started: doing slow things ("));

    assert.ok(stall !== undefined, out);
    assert.match(stall, /; sync calls in it [\d.]+ s: sqlite [\d.]+ s in \d+, fs [\d.]+ s in \d+, child_process [\d.]+ s in \d+; slow calls: /, stall);

    for (const caller of ["fillTheTable", "countThemOneByOne", "readTheBigFile", "waitForAChild"]) {
        assert.match(stall, new RegExp(`\\d+ ms [a-z_]+ [^|]*; from ${caller} `), caller);
    }
});
