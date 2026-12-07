// The loop watch (PP-606, src/server/loop-watch.ts): a worker sees the server's event loop stand still past 2 s and
// writes it to server.log with the time, how long, and what the main thread last started (an HTTP route, a session's
// event stream, a tool); again when the loop runs, at most 20 stalls an hour.
import { cleanUpAll, newSession, openApp, say, scriptedModel, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { pathToFileURL } from "node:url";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { LoopClock, LOOP_WATCH, type LoopReading } from "../src/server/loop-watch-clock.ts";
import { loopLabel, loopLabelNow } from "../src/server/loop-watch.ts";
import { createHandler } from "../src/server/http.ts";

const T0 = Date.parse("2026-12-07T10:00:00.000Z");
const reading = (beat: number, label = "GET /s/993", labelAt = beat - 300): LoopReading => ({ beat, label, labelAt, rss: 812e6 });

test("a stall past 2 s is logged as it is seen, again at 10 s, and when the loop runs again", () => {
    const clock = new LoopClock();

    assert.deepEqual(clock.look(T0 + 1900, reading(T0)), [], "a beat 1.9 s old is no stall");
    assert.deepEqual(clock.look(T0 + 2600, reading(T0)), [
        "pi-phone loop: 2026-12-07T10:00:02.600Z the server's event loop has stood still for 2.6 s (since 2026-12-07T10:00:00.000Z); last started: GET /s/993 (0.3 s before it stood still); rss 812 MB\n",
    ]);
    assert.deepEqual(clock.look(T0 + 3600, reading(T0)), [], "once per stall, until a mark");
    assert.match(clock.look(T0 + 10_100, reading(T0)).join(""), /^pi-phone loop: 2026-12-07T10:00:10\.100Z the server's event loop still stands, 10\.1 s now/);
    assert.deepEqual(clock.look(T0 + 11_100, reading(T0)), []);
    assert.deepEqual(clock.look(T0 + 14_500, reading(T0 + 14_200)), [
        "pi-phone loop: 2026-12-07T10:00:14.500Z the server's event loop runs again after about 14.2 s still (since 2026-12-07T10:00:00.000Z); last started: GET /s/993 (0.3 s before it stood still); rss 812 MB\n",
    ]);
    assert.deepEqual(clock.look(T0 + 15_000, reading(T0 + 14_700)), [], "a running loop says nothing");
});

test("past 20 stalls an hour, the rest are counted, and the next line logged says how many", () => {
    const clock = new LoopClock();
    let now = T0;
    const stall = () => {
        const beat = now;
        const lines = [...clock.look(now + 3000, reading(beat)), ...clock.look(now + 4000, reading(now + 3900))];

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

test("a server whose loop stands still 3.5 s logs it from the worker, with what it last started", () => {
    // In a Node of its own: the main thread busy-waits, as a synchronous SQLite read would hold it.
    const script = `import { loopLabel, startLoopWatch } from ${JSON.stringify(watch)};
startLoopWatch();
await new Promise((resolve) => setTimeout(resolve, 600));
loopLabel("GET /s/42");
const until = Date.now() + 3500;
while (Date.now() < until) {}
await new Promise((resolve) => setTimeout(resolve, 1600));`;
    // A file, not `-e`: a worker takes its parent's flags, and `--input-type` is for `-e` alone.
    const folder = mkdtempSync(join(tmpdir(), "pi-phone-loop-"));
    const file = join(folder, "server.mjs");

    writeFileSync(file, script);
    // A HOME of its own, as every process a test starts (isolation.test.ts).
    const ran = spawnSync(process.execPath, [file], { encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: folder } });
    const out = `${ran.stdout}${ran.stderr}`;

    assert.equal(ran.status, 0, out);
    assert.match(out, /^pi-phone loop: \d{4}-\d\d-\d\dT[\d:.]+Z the server's event loop has stood still for [23]\.\d s \(since [^)]+\); last started: GET \/s\/42 \(0\.\d s before it stood still\); rss \d+ MB$/m);
    // From the last beat before to the first after: up to a beat (0.5 s) and a timer's slack more than it stood still.
    assert.match(out, /^pi-phone loop: .* runs again after about (3\.[5-9]|4\.\d) s still .*last started: GET \/s\/42 \(0\.\d s before it stood still\)/m);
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
