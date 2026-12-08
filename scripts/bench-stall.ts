/**
 * Whether opening a long session holds the server's event loop (PP-606): on 2026-12-07 a session of the owner's would
 * not open, and the reopened app showed "Starting…" over a server that ran, as `GET /` did not answer within 2 s.
 *
 * Builds a data folder once (written straight into Pi Durable, no model: many small sessions, and one long one with
 * Pi's calls, their results, pictures in some, and compactions, as a session of months is), then runs the real server
 * (`src/server/main.ts`, with its loop watch) on it and, while a probe asks `GET /` every 50 ms from this process,
 * opens the long session as the app does: `/s/<id>`, then its event stream (`/api/events?c=<id>`) until its first view
 * has come, and with it the rest of its transcript, in parts (PP-607: a tab of protocol 4 takes its view in parts);
 * then the session list's, and its Changes (`/api/c/<id>/changes`, PP-608: the first look since the server started
 * reads the whole history, not only the active part). Prints each step's time, the probe's slowest answers, and the loop
 * watch's lines.
 *
 *   node scripts/bench-stall.ts --dir /scratch/stall              build (first run) and measure
 *   node scripts/bench-stall.ts --dir /scratch/stall --entries 60000 --tool-kb 12 --runs 5
 *   node scripts/bench-stall.ts --dir /scratch/stall --protocol 3     as a tab of older code asks: one first view
 *
 * For a machine (the devbox), not the phone: building takes minutes and gigabytes.
 */
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { Message } from "@earendil-works/pi-ai";

const { values } = parseArgs({
    options: {
        dir: { type: "string" },
        // The long session's entries: a message, Pi's call, its result, Pi's answer, over and over.
        entries: { type: "string", default: "40000" },
        // Other sessions in the list, each with a few entries.
        others: { type: "string", default: "300" },
        "tool-kb": { type: "string", default: "8" },
        // Pi's answer after each call.
        "answer-kb": { type: "string", default: "1.5" },
        // Every so many calls, its result carries a picture of this size.
        "image-every": { type: "string", default: "40" },
        "image-kb": { type: "string", default: "300" },
        "compact-every": { type: "string", default: "4000" },
        // Every so many calls is a `write` of a whole file (`tool-kb` long), and the next an `edit`, as Changes reads.
        "edit-every": { type: "string", default: "4" },
        runs: { type: "string", default: "3" },
        // What the tab's code understands (`PROTOCOL` in `web/store.js`): 4 takes its first view in parts.
        protocol: { type: "string", default: "4" },
        // How often the probe asks `GET /`.
        "probe-ms": { type: "string", default: "50" },
        // A CPU profile of the server (`--cpu-prof`) into this folder.
        prof: { type: "string" },
    },
});

if (values.dir === undefined) {
    throw new Error("--dir: the folder to build the data in (and keep it for the next run)");
}

const dir = values.dir;
const data = join(dir, "data");
const home = join(dir, "home");
const work = join(dir, "work");
const made = join(dir, "bench.json");

mkdirSync(home, { recursive: true });
mkdirSync(work, { recursive: true });

/** Text a call prints: lines of a build log, about `bytes` long. */
const output = (n: number, bytes: number) => {
    const lines: string[] = [];
    let size = 0;

    for (let line = 0; size < bytes; line++) {
        const text = `[${n}:${line}] src/server/module-${line % 97}.ts(${line}): checked ${(n * 7919 + line * 104729) % 1000003} symbols in ${line % 13} ms`;

        lines.push(text);
        size += text.length + 1;
    }

    return lines.join("\n");
};

async function build(): Promise<{ big: number; others: number }> {
    // The tests' isolated Pi install and scripted model; the data folder is ours.
    process.env.TMPDIR = join(dir, "tmp");
    mkdirSync(process.env.TMPDIR, { recursive: true });
    const { context, newSession, openApp, scriptedModel } = await import("../test/helpers.ts");
    const { AssistantEntry, CompactionEntry, ToolResultEntry, UserEntry } = await import("@earendil-works/pi-durable");
    const { fauxAssistantMessage, fauxText, fauxToolCall } = await import("@earendil-works/pi-ai/providers/faux");
    const app = await openApp(scriptedModel(), data);
    const entries = Number(values.entries);
    const toolBytes = Number(values["tool-kb"]) * 1024;
    const imageEvery = Number(values["image-every"]);
    const image = Buffer.alloc(Number(values["image-kb"]) * 1024, 7).toString("base64");
    const compactEvery = Number(values["compact-every"]);
    const started = Date.now();
    const user = (text: string, at: number): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: at });

    for (let n = 0; n < Number(values.others); n++) {
        const id = await newSession(app);

        await app.harness.commit(async (tx) => {
            for (let turn = 0; turn < 5; turn++) {
                await tx.appendEntry(UserEntry, id, { model: [user(`Session ${n}, question ${turn}`, started)] });
                await tx.appendEntry(AssistantEntry, id, { model: [fauxAssistantMessage([fauxText(`Answer ${turn}: ${output(turn, 600)}`)])] });
            }
        }, context);
    }

    // The long session works in a repository, as the owner's do: Changes runs git there too. Its files are a source
    // tree of a few thousand files, some of them changed.
    for (let n = 0; n < 3000; n++) {
        mkdirSync(join(work, "src", `dir-${n % 30}`), { recursive: true });
        writeFileSync(join(work, "src", `dir-${n % 30}`, `file-${n}.ts`), output(n, 2000));
    }

    const git = (...args: string[]) => execFileSync("git", ["-c", "user.email=b@example.com", "-c", "user.name=B", ...args], { cwd: work });

    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "init");

    for (let n = 0; n < 3000; n += 100) {
        writeFileSync(join(work, "src", `dir-${n % 30}`, `file-${n}.ts`), output(n + 1, 2000));
    }

    const big = await newSession(app, work);
    let written = 0;
    let turn = 0;

    while (written < entries) {
        await app.harness.commit(async (tx) => {
            for (let batch = 0; batch < 100 && written < entries; batch++, turn++) {
                const at = started - (entries - written) * 30_000;
                const editEvery = Number(values["edit-every"]);
                const path = `src/module-${turn % 500}.ts`;
                const call =
                    turn % editEvery === 0
                        ? fauxToolCall("write", { path, content: output(turn, toolBytes) }, { id: `call-${turn}` })
                        : turn % editEvery === 1
                          ? fauxToolCall("edit", { path, edits: [{ oldText: `step ${turn - 1}`, newText: `step ${turn}` }] }, { id: `call-${turn}` })
                          : fauxToolCall("bash", { command: `npm run check -- --step ${turn}` }, { id: `call-${turn}` });
                const name = call.name;

                await tx.appendEntry(UserEntry, big, { model: [user(`Question ${turn}: what does step ${turn} change?`, at)] });
                await tx.appendEntry(AssistantEntry, big, { model: [{ ...fauxAssistantMessage([call], { stopReason: "toolUse" }), timestamp: at + 1000 }] });
                await tx.appendEntry(ToolResultEntry, big, {
                    model: [
                        {
                            role: "toolResult",
                            toolCallId: call.id,
                            toolName: name,
                            content: [
                                { type: "text", text: name === "bash" ? output(turn, toolBytes) : `Successfully wrote ${path}` },
                                ...(turn % imageEvery === imageEvery - 1 ? [{ type: "image" as const, data: image, mimeType: "image/png" }] : []),
                            ],
                            isError: false,
                            timestamp: at + 2000,
                        },
                    ],
                    data: { diagnostics: [] },
                });
                await tx.appendEntry(AssistantEntry, big, { model: [{ ...fauxAssistantMessage([fauxText(`Step ${turn}: ${output(turn, Number(values["answer-kb"]) * 1000)}`)]), timestamp: at + 3000 }] });
                written += 4;

                if (written % compactEvery < 4) {
                    await tx.appendEntry(CompactionEntry, big, {
                        model: [user(`Summary of the session up to step ${turn}: ${output(turn, 6000)}`, at + 4000)],
                        head: "self",
                        data: { reason: "threshold" },
                    });
                    written++;
                }
            }
        }, context);

        if (turn % 2000 === 0) {
            console.error(`built ${written} of ${entries} entries (${Math.round((Date.now() - started) / 1000)} s)`);
        }
    }

    await app.close();
    console.error(`built in ${Math.round((Date.now() - started) / 1000)} s`);

    return { big: Number(big), others: Number(values.others) };
}

const sessions: { big: number; others: number } = existsSync(made) ? JSON.parse(readFileSync(made, "utf8")) : await build();

writeFileSync(made, JSON.stringify(sessions));
const database = statSync(join(data, "pocket.sqlite")).size;
const port = await new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
        const { port: free } = probe.address() as { port: number };

        probe.close(() => resolve(free));
    });
});
const base = `http://127.0.0.1:${port}`;
const log: string[] = [];
const spawnedAt = Date.now();
const profile = values.prof === undefined ? [] : ["--cpu-prof", "--cpu-prof-dir", values.prof];
/**
 * In the server, each time its loop stood still for over 20 ms: a timer every 10 ms that came late says so on stderr, with
 * the time it ran again (PP-607: the loop watch counts only seconds).
 */
const gapWatch = [
    "let last = performance.now();",
    "setInterval(() => {",
    "    const now = performance.now();",
    "    const gap = now - last - 10;",
    "    if (gap > 20) process.stderr.write(`bench gap: ${Date.now()} ${Math.round(gap)}\\n`);",
    "    last = now;",
    "}, 10).unref();",
].join("\n");
const server = spawn(process.execPath, [...profile, "--import", `data:text/javascript,${encodeURIComponent(gapWatch)}`, join(import.meta.dirname, "../src/server/main.ts"), "--port", String(port), "--data", data, "--cwd", work], {
    env: { ...process.env, HOME: home, PI_POCKET_SUPERVISED: "1", PI_CODING_AGENT_DIR: join(home, ".pi", "agent") },
    stdio: ["ignore", "pipe", "pipe"],
});

server.stdout.on("data", (chunk: Buffer) => log.push(chunk.toString()));
server.stderr.on("data", (chunk: Buffer) => log.push(chunk.toString()));
// What the server said, kept beside the data whatever happens.
process.on("exit", () => writeFileSync(join(dir, "server.log"), log.join("")));

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** `GET /`'s status and how long it took, as the app asks (`MainActivity.answers`), but waiting up to 60 s. */
async function ask(): Promise<{ status: number; ms: number }> {
    const started = performance.now();
    const response = await fetch(`${base}/`, { signal: AbortSignal.timeout(60_000), redirect: "manual" });

    await response.arrayBuffer();

    return { status: response.status, ms: performance.now() - started };
}

while ((await ask().catch(() => ({ status: 0, ms: 0 }))).status !== 200) {
    await pause(100);
}

const startMs = Date.now() - spawnedAt;
const token = (JSON.parse(readFileSync(join(data, "config.json"), "utf8")) as { ownerToken: string }).ownerToken;
const auth = { authorization: `Bearer ${token}` };
/** The probe's answers while a step runs: when each was asked (ms since the step began) and how long it took. */
let probes: { at: number; ms: number }[] = [];
let probing = true;
/** The probe's questions that failed, over all the steps. */
const failures: string[] = [];
let stepStart = performance.now();

void (async () => {
    while (probing) {
        const at = performance.now() - stepStart;
        // A question that failed (the connection reset) counts as one never answered, with its error.
        const { ms } = await ask().catch((error: Error) => {
            failures.push(`${Math.round(at)} ms: ${error.message} ${String((error.cause as Error | undefined)?.message ?? "")}`);

            return { ms: performance.now() - stepStart - at };
        });

        probes.push({ at, ms });
        await pause(Number(values["probe-ms"]));
    }
})();

/** Open the event stream as a tab does, until `until` came whole: how long the first byte and that event took, its size. */
async function stream(query: string, until: string): Promise<{ firstByteMs: number; eventMs: number; eventBytes: number }> {
    const started = performance.now();
    const response = await fetch(`${base}/api/events?${query}`, { headers: auth, signal: AbortSignal.timeout(600_000) });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let firstByteMs = -1;
    // Only the end of what came is kept (a mark may start in it): the event is counted, not held, so reading stays
    // linear (a string grown and searched whole each chunk took this bench a minute for 31 MB).
    let tail = "";
    let read = 0;
    let at = -1;

    while (true) {
        const { value, done } = await reader.read();

        if (done) {
            throw new Error(`the stream ended before ${until}`);
        }

        firstByteMs = firstByteMs < 0 ? performance.now() - started : firstByteMs;
        const piece = tail + decoder.decode(value, { stream: true });
        const offset = read - tail.length;
        const mark = at >= 0 ? -1 : piece.indexOf(`event: ${until}\n`);

        at = mark >= 0 ? offset + mark : at;
        const end = at < 0 ? -1 : piece.indexOf("\n\n", Math.max(0, at - offset));

        if (end >= 0) {
            await reader.cancel();

            return { firstByteMs, eventMs: performance.now() - started, eventBytes: offset + end - at };
        }

        read = offset + piece.length;
        tail = piece.slice(-(until.length + 16));
    }
}

/**
 * Open a session's event stream as a tab does, until its whole transcript came: its first view, and the parts after it
 * (each a `view` event that names `more` until the last). How long the first byte, the first view and the whole took,
 * and their sizes. Events are counted as they pass, not held.
 */
async function openView(query: string) {
    const started = performance.now();
    const response = await fetch(`${base}/api/events?${query}`, { headers: auth, signal: AbortSignal.timeout(600_000) });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let firstByteMs = -1;
    // The event coming in: its start (enough for its name and `more`, which the view names first), and its size.
    let head = "";
    let size = 0;
    // The last piece ended in a newline: one at the start of the next ends the event.
    let newline = false;
    let first: { ms: number; bytes: number } | undefined;
    let parts = 0;
    let bytes = 0;

    const take = (text: string) => {
        head += head.length < 400 ? text.slice(0, 400 - head.length) : "";
        size += text.length;
    };

    /** The event ended: true when it was the view's last part. */
    const finish = (): boolean => {
        const name = /^event: (\S+)$/m.exec(head)?.[1];
        const whole = name === "view" && !head.includes('"more":');

        if (name === "view") {
            parts++;
            bytes += size;
            first ??= { ms: performance.now() - started, bytes: size };
        }

        head = "";
        size = 0;

        return whole;
    };

    while (true) {
        const { value, done } = await reader.read();

        if (done) {
            throw new Error("the stream ended before the whole transcript came");
        }

        firstByteMs = firstByteMs < 0 ? performance.now() - started : firstByteMs;
        const text = decoder.decode(value, { stream: true });
        let index = 0;
        let whole = false;

        if (newline && text.startsWith("\n")) {
            whole = finish();
            index = 1;
        }

        while (!whole) {
            const end = text.indexOf("\n\n", index);

            if (end < 0) {
                take(text.slice(index));
                newline = index < text.length && text.endsWith("\n");
                break;
            }

            take(text.slice(index, end));
            whole = finish();
            index = end + 2;
        }

        if (whole) {
            await reader.cancel();

            return {
                firstByteMs,
                firstViewMs: first!.ms,
                firstViewBytes: first!.bytes,
                wholeMs: performance.now() - started,
                parts,
                viewBytes: bytes,
            };
        }
    }
}

async function step<T>(name: string, run: () => Promise<T>) {
    await pause(1500);
    probes = [];
    stepStart = performance.now();
    const from = Date.now();
    const result = await run();
    const ms = performance.now() - stepStart;
    const to = Date.now();

    // The probe's answers asked while it ran, and the one it waited on as it ended.
    await pause(300);
    const slow = probes.map((each) => Math.round(each.ms)).sort((a, b) => b - a);

    return {
        step: name,
        // When it ran: the server's loop gaps in it are counted after (`gaps`).
        window: [from, to + 300] as [number, number],
        ms: Math.round(ms),
        ...result,
        probes: slow.length,
        probeSlowestMs: slow.slice(0, 3),
        probesOver100ms: slow.filter((each) => each > 100).length,
        probesOver150ms: slow.filter((each) => each > 150).length,
        probesOver2s: slow.filter((each) => each > 2000).length,
    };
}

const results = [];

for (let run = 0; run < Number(values.runs); run++) {
    // First, as a session's page asks for it when it opens: the first look since the server started reads it all.
    results.push(
        await step("the long session's Changes", async () => {
            const response = await fetch(`${base}/api/c/${sessions.big}/changes`, { headers: auth, signal: AbortSignal.timeout(600_000) });
            const body = (await response.json()) as { piOnly?: unknown[]; files?: unknown[] };

            return { status: response.status, piOnly: body.piOnly?.length, files: body.files?.length };
        }),
    );
    results.push(
        await step("GET /s/<long>", async () => {
            const response = await fetch(`${base}/s/${sessions.big}`);

            return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
        }),
    );
    results.push(await step("the long session's view", () => openView(`tab=bench-${run}&p=${values.protocol}&c=${sessions.big}`)));
    results.push(await step("session list", () => stream(`tab=bench-list-${run}&p=3`, "sessions")));
    // Other routes of a session that read its history (PP-608): earlier history a page at a time, as Find reads it
    // (`web/sheets/find.js`: 5 pages), the System prompt editor's sections, and the Markdown export.
    results.push(
        await step("history, 5 pages (Find)", async () => {
            let before = Number.MAX_SAFE_INTEGER;
            let entries = 0;

            for (let page = 0; page < 5; page++) {
                const response = await fetch(`${base}/api/c/${sessions.big}/history?before=${before}`, { headers: auth });
                const read = (await response.json()) as { id: number }[];

                entries += read.length;
                before = read[0]?.id ?? 0;
            }

            return { entries };
        }),
    );
    results.push(
        await step("system prompt", async () => {
            const response = await fetch(`${base}/api/c/${sessions.big}/system-prompt`, { headers: auth });

            return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
        }),
    );
    results.push(
        await step("export", async () => {
            const response = await fetch(`${base}/api/c/${sessions.big}/export`, { headers: auth, signal: AbortSignal.timeout(600_000) });

            return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
        }),
    );
}

probing = false;
server.kill("SIGTERM");
await new Promise((resolve) => server.once("exit", resolve));
const lines = log.join("").split("\n");
/** The server's loop gaps: when its loop ran again, and how long it had stood still. */
const gaps = lines.flatMap((line) => {
    const found = /^bench gap: (\d+) (\d+)$/.exec(line);

    return found === null ? [] : [{ at: Number(found[1]), ms: Number(found[2]) }];
});

for (const result of results) {
    const [from, to] = result.window;
    const mine = gaps.filter((gap) => gap.at >= from && gap.at <= to).map((gap) => gap.ms).sort((a, b) => b - a);

    Object.assign(result, { loopLongestMs: mine.slice(0, 5), loopGapsOver50ms: mine.filter((ms) => ms > 50).length, loopGapsOver100ms: mine.filter((ms) => ms > 100).length });
}

console.log(
    JSON.stringify(
        {
            database: `${(database / 1e9).toFixed(2)} GB`,
            sessions,
            startMs,
            results,
            probeFailures: failures.slice(0, 20),
            loopWatch: lines.filter((line) => line.startsWith("pi-phone loop:")),
            errors: lines.filter((line) => /error|Error/.test(line)).slice(0, 20),
        },
        null,
        2,
    ),
);
