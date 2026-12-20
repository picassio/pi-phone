// The loop watch (PP-606, src/server/loop-watch.ts): a worker sees the server's event loop stand still past 2 s and
// writes it to server.log with the time, how long, and what the main thread last started (an HTTP route, a session's
// event stream, a tool); again when the loop runs, at most 20 stalls an hour. Each line says what the main thread did
// while it stood (PP-611): its CPU time, major faults, state, the collector's time, and whether the phone slept.
import { cleanUpAll, newSession, openApp, say, scriptedModel, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { constants } from "node:perf_hooks";
import { LoopClock, LOOP_WATCH, stallCause, type GcTotals, type LoopProbe, type LoopReading, type StallMeasures } from "../src/server/loop-watch-clock.ts";
import { loopLabel, loopLabelNow } from "../src/server/loop-watch.ts";
import { createHandler } from "../src/server/http.ts";

const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const NO_GC: GcTotals = { ms: 0, count: 0, longestMs: 0, longestKind: 0 };
/** A probe of a main thread asleep with no CPU time, unless told otherwise. */
const probe = (at: number, more: Partial<LoopProbe> = {}): LoopProbe => ({
    at,
    mono: at - T0,
    late: 0,
    state: "S",
    user: 0,
    sys: 0,
    majflt: 0,
    processCpu: 0,
    processMajflt: 0,
    ...more,
});
const reading = (now: number, beat: number, more: Partial<LoopReading> = {}): LoopReading => ({
    beat,
    label: "GET /s/993",
    labelAt: T0 - 300,
    memory: () => ({ rss: 812e6, swap: 1.5e9 }),
    probe: probe(now),
    gc: NO_GC,
    ...more,
});
const asleep = "cpu 0.0 s of 2.6 s (sys 0.0 s; process 0.0 s), majflt 0 (main 0), state S 2, GC not known yet, slept 0.0 s, watch late 0.0 s; likely a synchronous wait (asleep)";

test("a stall past 2 s is logged as it is seen, again at 10 s, and when the loop runs again and has beaten once more", () => {
    const clock = new LoopClock();

    assert.deepEqual(clock.look(T0, reading(T0, T0)), []);
    assert.deepEqual(clock.look(T0 + 1900, reading(T0 + 1900, T0)), [], "a beat 1.9 s old is no stall");
    assert.deepEqual(clock.look(T0 + 2600, reading(T0 + 2600, T0)), [
        `pi-phone loop: 2026-12-07T10:00:02.600Z the server's event loop has stood still for 2.6 s (since 2026-12-07T10:00:00.000Z); last started: GET /s/993 (0.3 s before it stood still); rss 812 MB, swap 1500 MB; while still: ${asleep}\n`,
    ]);
    assert.deepEqual(clock.look(T0 + 3600, reading(T0 + 3600, T0)), [], "once per stall, until a mark");
    assert.match(clock.look(T0 + 10_100, reading(T0 + 10_100, T0)).join(""), /^pi-phone loop: 2026-12-07T10:00:10\.100Z the server's event loop still stands, 10\.1 s now .*cpu 0\.0 s of 10\.1 s .*state S 4,/);
    assert.deepEqual(clock.look(T0 + 11_100, reading(T0 + 11_100, T0)), []);
    assert.deepEqual(clock.look(T0 + 14_500, reading(T0 + 14_500, T0 + 14_200)), [], "the line waits for the collector's report, a beat later");
    assert.deepEqual(clock.look(T0 + 15_000, reading(T0 + 15_000, T0 + 14_700)), [
        "pi-phone loop: 2026-12-07T10:00:15.000Z the server's event loop runs again after about 14.2 s still (since 2026-12-07T10:00:00.000Z); last started: GET /s/993 (0.3 s before it stood still); rss 812 MB, swap 1500 MB; while still: cpu 0.0 s of 14.5 s (sys 0.0 s; process 0.0 s), majflt 0 (main 0), state S 5, GC 0.0 s in 0, slept 0.0 s, watch late 0.0 s; likely a synchronous wait (asleep)\n",
    ]);
    assert.deepEqual(clock.look(T0 + 16_000, reading(T0 + 16_000, T0 + 15_700)), [], "a running loop says nothing");
});

test("a stall's measures run from the last probe before it to the first after; its collections come with the next beat", () => {
    const clock = new LoopClock();
    // The main thread busy from T0 + 100: its CPU time grows with the clock, 1200 faults in the stall.
    const busy = (at: number, gc = NO_GC) =>
        reading(at, Math.min(T0, at), {
            probe: probe(at, { state: "R", user: Math.max(0, at - T0 - 100), processCpu: Math.max(0, at - T0 - 100) + 300, processMajflt: at > T0 ? 1200 : 0 }),
            gc,
        });

    clock.look(T0, busy(T0));

    for (let at = T0 + 1000; at < T0 + 5000; at += 250) {
        clock.look(at, busy(at, { ms: 40, count: 3, longestMs: 0, longestKind: 0 }));
    }

    // It runs again at T0 + 5000; the main thread reports the collections of the stall by its next beat.
    const resumed = reading(T0 + 5100, T0 + 5000, { probe: probe(T0 + 5100, { state: "S", user: 4900, processCpu: 5200, processMajflt: 1200 }) });

    assert.deepEqual(clock.look(T0 + 5100, resumed), []);
    const gc = { ms: 3040, count: 9, longestMs: 1200, longestKind: constants.NODE_PERFORMANCE_GC_MAJOR };
    const [line, ...rest] = clock.look(T0 + 6100, reading(T0 + 6100, T0 + 5500, { probe: probe(T0 + 6100, { user: 5000, processCpu: 5400 }), gc }));

    assert.deepEqual(rest, []);
    assert.match(
        line ?? "",
        /runs again after about 5\.0 s still .*; while still: cpu 4\.9 s of 5\.1 s \(sys 0\.0 s; process 4\.9 s\), majflt 1200 \(main 0\), state R 16, GC 3\.0 s in 6 \(longest 1\.2 s, major\), slept 0\.0 s, watch late 0\.0 s; likely garbage collection\n$/,
    );
});

test("a loop that stands again before its next beat: the last line goes without the collector's time, and a new stall begins", () => {
    const clock = new LoopClock();

    clock.look(T0, reading(T0, T0));
    assert.equal(clock.look(T0 + 2600, reading(T0 + 2600, T0)).length, 1);
    assert.deepEqual(clock.look(T0 + 3100, reading(T0 + 3100, T0 + 3000)), []);
    const lines = clock.look(T0 + 5100, reading(T0 + 5100, T0 + 3000));

    assert.equal(lines.length, 2, lines.join(""));
    assert.match(lines[0]!, /runs again after about 3\.0 s still .*GC not known yet/);
    assert.match(lines[1]!, /has stood still for 2\.1 s \(since 2026-12-07T10:00:03\.000Z\)/);
    assert.equal(clock.stalledSince, T0 + 3000);
});

const measures = (more: Partial<StallMeasures>): StallMeasures => ({
    ms: 8000,
    sleptMs: 0,
    lateMs: 0,
    cpuMs: 0,
    sysMs: 0,
    processCpuMs: 0,
    majflt: 0,
    mainMajflt: 0,
    states: {},
    gc: undefined,
    ...more,
});

test("the likeliest cause of a stall, from what was measured in it", () => {
    const gc = (ms: number) => ({ ms, count: 3, longestMs: ms, longestKind: constants.NODE_PERFORMANCE_GC_MAJOR });
    const cases: [Partial<StallMeasures>, string][] = [
        [{ ms: 300, sleptMs: 30_000 }, "the phone slept"],
        [{ lateMs: 7000, states: { R: 1 } }, "the whole process stood (frozen, or no CPU for it)"],
        [{ cpuMs: 7800, gc: gc(5000), states: { R: 20 } }, "garbage collection"],
        [{ cpuMs: 7800, gc: gc(400), states: { R: 20 } }, "synchronous work"],
        [{ cpuMs: 900, sysMs: 800, majflt: 4000, states: { D: 12, R: 4, S: 2 } }, "swap-in (waiting on pages)"],
        [{ states: { D: 12 } }, "waiting on I/O"],
        [{ cpuMs: 7000, sysMs: 6000, majflt: 90_000, states: { R: 30 } }, "swap-in (in the kernel)"],
        [{ cpuMs: 7000, sysMs: 6000, majflt: 20, states: { R: 30 } }, "work in the kernel"],
        [{ cpuMs: 1000, states: { R: 25, S: 5 } }, "runnable but no CPU"],
        [{ cpuMs: 10, states: { S: 30 } }, "a synchronous wait (asleep)"],
        [{ cpuMs: 1000, states: {} }, "unclear"],
    ];

    for (const [more, cause] of cases) {
        assert.equal(stallCause(measures(more)), cause, JSON.stringify(more));
    }
});

test("past 20 stalls an hour, the rest are counted, and the next line logged says how many", () => {
    const clock = new LoopClock();
    let now = T0;
    const stall = () => {
        const beat = now;
        const lines = [
            ...clock.look(now + 3000, reading(now + 3000, beat)),
            ...clock.look(now + 4000, reading(now + 4000, now + 3900)),
            ...clock.look(now + 4500, reading(now + 4500, now + 4400)),
        ];

        now += 60_000;

        return lines;
    };

    for (let n = 0; n < LOOP_WATCH.perHour; n++) {
        assert.equal(stall().length, 2);
    }

    assert.deepEqual(stall(), [], "the 21st in the hour");
    assert.deepEqual(stall(), []);
    now = T0 + 3_600_000 + 1000;
    assert.match(stall()[0] ?? "", /stood still for 3\.0 s .*\(2 stalls before this one not logged: more than 20 an hour\)/);
});

test("the label: one line, cut to what fits, read whole by the worker", () => {
    loopLabel("GET /s/12\nsecond line", T0);
    assert.deepEqual(loopLabelNow(), { label: "GET /s/12 second line", labelAt: T0 });
    loopLabel("é".repeat(500), T0 + 1);
    assert.equal(loopLabelNow()?.label, "é".repeat(120));
});

const watch = pathToFileURL(join(import.meta.dirname, "../src/server/loop-watch.ts")).href;

/**
 * A server's main thread in a Node of its own (and a HOME of its own, as every process a test starts:
 * isolation.test.ts): it starts the watch, idles so the worker probes it, labels what it does next and runs `stall`,
 * then idles until the worker has written the stall's last line. Its output.
 */
function serve(stall: string, flags: string[] = []): string {
    const script = `import { loopLabel, startLoopWatch } from ${JSON.stringify(watch)};
startLoopWatch();
const idle = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
${stall}
await idle(2500);`;
    // A file, not `-e`: a worker takes its parent's flags, and `--input-type` is for `-e` alone.
    const folder = mkdtempSync(join(tmpdir(), "pi-phone-loop-"));
    const file = join(folder, "server.mjs");

    writeFileSync(file, script);
    const ran = spawnSync(process.execPath, [...flags, file], { encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: folder } });
    const out = `${ran.stdout}${ran.stderr}`;

    rmSync(folder, { recursive: true, force: true });
    assert.equal(ran.status, 0, out);

    return out;
}

/**
 * A runnable thread's stall, as `stallCause` tells it from the main thread's CPU time over the window: synchronous work
 * with at least half of it, else runnable but no CPU. The line's figures are rounded to 0.1 s: near half, either.
 */
function assertVerdict(cause: string | undefined, cpu: number, of: number, line: string): void {
    assert.ok(cause === "synchronous work" || cause === "runnable but no CPU", line);

    if (Math.abs(cpu * 2 - of) > 0.15) {
        assert.equal(cause, cpu * 2 >= of ? "synchronous work" : "runnable but no CPU", line);
    }
}

/** The last line of the stall labelled `label`, and its main thread's CPU time and the time it was measured over. */
function stallEnd(out: string, label: string): { line: string; cpu: number; of: number } {
    const line = out.split("\n").find((each) => each.includes(" runs again after about ") && each.includes(`last started: ${label} (`));

    assert.ok(line !== undefined, out);
    const [, cpu, of] = /; while still: cpu ([\d.]+) s of ([\d.]+) s /.exec(line) ?? [];

    assert.ok(cpu !== undefined && of !== undefined, line);

    return { line, cpu: Number(cpu), of: Number(of) };
}

test("a server whose loop stands still 3.5 s busy logs it from the worker, with what it last started, and that it worked", () => {
    // The main thread busy-waits, as a synchronous SQLite read would hold it.
    const out = serve(`await idle(1500);
loopLabel("GET /s/42");
const until = Date.now() + 3500;
while (Date.now() < until) {}`);

    // A busy thread is runnable (R): with at least half of a core it is synchronous work, with less (a CI runner that gives
    // the test half a core, build #621: "cpu 1.0 s of 2.0 s") runnable but no CPU. Both are the app's right verdict.
    const busy = /^pi-phone loop: \d{4}-\d\d-\d\dT[\d:.]+Z the server's event loop has stood still for [23]\.\d s \(since [^)]+\); last started: GET \/s\/42 \(0\.\d s before it stood still\); rss \d+ MB, swap \d+ MB; while still: cpu ([\d.]+) s of ([\d.]+) s \(sys [\d.]+ s; process [\d.]+ s\), majflt \d+ \(main \d+\), state R \d+.*, GC not known yet, slept 0\.0 s, watch late [\d.]+ s; likely (synchronous work|runnable but no CPU)$/m;

    assert.match(out, busy);
    const [, stillCpu, stillOf, stillCause] = busy.exec(out) ?? [];

    assertVerdict(stillCause, Number(stillCpu), Number(stillOf), out);
    // From the last beat before to the first after: up to a beat (0.5 s) and a timer's slack more than it stood still.
    assert.match(out, /^pi-phone loop: .* runs again after about (3\.[5-9]|4\.\d) s still .*last started: GET \/s\/42 \(0\.\d s before it stood still\)/m);
    const { line, cpu, of } = stallEnd(out, "GET /s/42");

    // Measured from the worker's last probe before the stall (up to a second of idling) to its first after. A shared CI
    // runner gives a 3.5 s busy wait less than all of a core (build #573: 2.8 s of 4.0; build #620: 2.5 s of 4.0; a busy
    // neighbour on the same core of a loaded devbox: 0.8 s of 3.6). A sleeping thread has next to none (the test below:
    // at most 0.3 s), and is asleep (S), not runnable (R).
    assert.ok(cpu >= 0.5, line);
    // No call was timed in it (PP-612): a busy loop is not blamed on one. Runnable all along, whatever CPU it got.
    const [, cause] = /, state R \d+(?:, |\s).*; likely (synchronous work|runnable but no CPU); sync calls in it: none; no call over 200 ms$/.exec(line) ?? [];

    assertVerdict(cause, cpu, of, line);
});

test("a main thread asleep in a synchronous wait: no CPU time, state S", () => {
    // Atomics.wait sleeps in the kernel, as a synchronous child process or lock would.
    const out = serve(`await idle(1500);
loopLabel("waiting");
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3500);`);
    const { line, cpu, of } = stallEnd(out, "waiting");

    assert.ok(of >= 3 && cpu <= 0.3, line);
    assert.match(line, /, state S \d+, GC [\d.]+ s in \d+.*; likely a synchronous wait \(asleep\); sync calls in it: none; no call over 200 ms$/, line);
});

test("a main thread that collects garbage: the collector's time, reported once the loop runs again", () => {
    // A heap of some 100 MB, collected in full again and again for 3 s.
    const out = serve(
        `const heap = Array.from({ length: 1_000_000 }, (_, i) => ({ i, text: "x" + i }));
await idle(2000);
loopLabel("collecting");
const until = Date.now() + 3000;
while (Date.now() < until) globalThis.gc();
heap.length = 0;`,
        ["--expose-gc"],
    );
    const { line, of } = stallEnd(out, "collecting");
    const [, gc] = /, GC ([\d.]+) s in \d+ \(longest [\d.]+ s, major\), /.exec(line) ?? [];

    assert.ok(gc !== undefined && Number(gc) >= of / 2, line);
    assert.match(line, /; likely garbage collection; sync calls in it: none; no call over 200 ms$/, line);
});

test("the server starts the watch", () => {
    assert.match(readFileSync(join(import.meta.dirname, "../src/server/main.ts"), "utf8"), /^startLoopWatch\(\);$/m);
});

let app: App;
let server: Server;
let base: string;

before(async () => {
    const model = scriptedModel((context) =>
        (context as { messages: { role: string }[] }).messages.at(-1)?.role === "toolResult"
            ? fauxAssistantMessage([fauxText("done")])
            : fauxAssistantMessage([fauxToolCall("bash", { command: "echo hi" })], { stopReason: "toolUse" }),
    );

    app = await openApp(model);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() => cleanUpAll(() => server.closeAllConnections(), () => server.close(), () => app.close()));

test("each request is labelled with its method and path, never its query; a long part of the path is left out", async () => {
    await fetch(`${base}/s/7?token=hidden`);
    assert.equal(loopLabelNow()?.label, "GET /s/7");
    await fetch(`${base}/join/${"k".repeat(40)}`);
    assert.equal(loopLabelNow()?.label, "GET /join/…");
});

test("a session's event stream is labelled as its first view is built", async () => {
    const id = await newSession(app);
    const stream = await fetch(`${base}/api/events?tab=t1&p=3&c=${id}`, { headers: { authorization: `Bearer ${app.config.ownerToken}` } });
    const reader = stream.body!.getReader();
    let text = "";

    while (!text.includes("event: view\n")) {
        text += new TextDecoder().decode((await reader.read()).value);
    }

    await reader.cancel();
    assert.equal(loopLabelNow()?.label, `the first view of session ${id} (event stream)`);
});

test("a tool is labelled with its name and session as it starts", async () => {
    const id = await newSession(app);

    await say(app, id, "run it");
    assert.equal(loopLabelNow()?.label, `tool bash in session ${id}`);
});
