/**
 * Whether opening a long session holds the server's event loop (PP-606): on 2026-12-07 a session of the owner's would
 * not open, and the reopened app showed "Starting…" over a server that ran, as `GET /` did not answer within 2 s.
 *
 * Builds a data folder once (written straight into Pi Durable, no model: many small sessions, and one long one with
 * Pi's calls, their results, pictures in some, and compactions, as a session of months is), then runs the real server
 * (`src/server/main.ts`, with its loop watch) on it and, while a probe asks `GET /` every 100 ms from this process,
 * opens the long session as the app does: `/s/<id>`, then its event stream (`/api/events?c=<id>`) until its first view
 * has come; then the session list's. Prints each step's time, the probe's slowest answers, and the loop watch's lines.
 *
 *   node scripts/bench-stall.ts --dir /scratch/stall              build (first run) and measure
 *   node scripts/bench-stall.ts --dir /scratch/stall --entries 60000 --tool-kb 12 --runs 5
 *
 * For a machine (the devbox), not the phone: building takes minutes and gigabytes.
 */
import { spawn } from "node:child_process";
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
        // Every so many calls, its result carries a picture of this size.
        "image-every": { type: "string", default: "40" },
        "image-kb": { type: "string", default: "300" },
        "compact-every": { type: "string", default: "4000" },
        runs: { type: "string", default: "3" },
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

    const big = await newSession(app);
    let written = 0;
    let turn = 0;

    while (written < entries) {
        await app.harness.commit(async (tx) => {
            for (let batch = 0; batch < 100 && written < entries; batch++, turn++) {
                const at = started - (entries - written) * 30_000;
                const call = fauxToolCall("bash", { command: `npm run check -- --step ${turn}` }, { id: `call-${turn}` });

                await tx.appendEntry(UserEntry, big, { model: [user(`Question ${turn}: what does step ${turn} change?`, at)] });
                await tx.appendEntry(AssistantEntry, big, { model: [{ ...fauxAssistantMessage([call], { stopReason: "toolUse" }), timestamp: at + 1000 }] });
                await tx.appendEntry(ToolResultEntry, big, {
                    model: [
                        {
                            role: "toolResult",
                            toolCallId: call.id,
                            toolName: "bash",
                            content: [
                                { type: "text", text: output(turn, toolBytes) },
                                ...(turn % imageEvery === imageEvery - 1 ? [{ type: "image" as const, data: image, mimeType: "image/png" }] : []),
                            ],
                            isError: false,
                            timestamp: at + 2000,
                        },
                    ],
                    data: { diagnostics: [] },
                });
                await tx.appendEntry(AssistantEntry, big, { model: [{ ...fauxAssistantMessage([fauxText(`Step ${turn}: ${output(turn, 1500)}`)]), timestamp: at + 3000 }] });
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
const server = spawn(process.execPath, [...profile, join(import.meta.dirname, "../src/server/main.ts"), "--port", String(port), "--data", data, "--cwd", work], {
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
        await pause(100);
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

async function step<T>(name: string, run: () => Promise<T>) {
    await pause(1500);
    probes = [];
    stepStart = performance.now();
    const result = await run();
    const ms = performance.now() - stepStart;

    // The probe's answers asked while it ran, and the one it waited on as it ended.
    await pause(300);
    const slow = probes.map((each) => Math.round(each.ms)).sort((a, b) => b - a);

    return { step: name, ms: Math.round(ms), ...result, probeSlowestMs: slow.slice(0, 3), probesOver2s: slow.filter((each) => each > 2000).length };
}

const results = [];

for (let run = 0; run < Number(values.runs); run++) {
    results.push(
        await step("GET /s/<long>", async () => {
            const response = await fetch(`${base}/s/${sessions.big}`);

            return { status: response.status, bytes: (await response.arrayBuffer()).byteLength };
        }),
    );
    results.push(await step("first view of the long session", () => stream(`tab=bench-${run}&p=3&c=${sessions.big}`, "view")));
    results.push(await step("session list", () => stream(`tab=bench-list-${run}&p=3`, "sessions")));
}

probing = false;
server.kill("SIGTERM");
await new Promise((resolve) => server.once("exit", resolve));
const lines = log.join("").split("\n");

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
