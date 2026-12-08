// The server answers others while it reads a long session's Changes (PP-608): on the owner's phone (build #569) the loop
// watch caught `GET /api/c/993/changes` holding the server's loop 7.5 s, as its first look after a start read the whole
// history in one block. Public routes only: this file runs against older code too.
import { type App, cleanUp, cleanUpAll, context, newSession, openApp, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { Worker } from "node:worker_threads";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AssistantEntry, type ConversationId, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";

let app: App;
let server: Server;
let base = "";
const repo = join(root, "long-repo");

before(async () => {
    mkdirSync(join(repo, "src"), { recursive: true });
    writeFileSync(join(repo, "README.md"), "a project\n");
    const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=T", ...args], { cwd: repo });

    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "init");
    app = await openApp(scriptedModel());
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(() =>
    cleanUpAll(
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });
const filler = (bytes: number, n: number) => `line ${n}: ${"const value = compute(input);\n".repeat(bytes / 30)}`;

/**
 * `turns` turns of a session that writes code: a question, Pi's call (a `write` of a whole file, an `edit`, a `bash` with a
 * long output, or a codemode script that writes), its result, and Pi's answer. Every 50th edit fails. What Changes must
 * list as Pi's: each file's path, with the newest reply that wrote it, in the order Pi first wrote them.
 */
async function addTurns(id: ConversationId, turns: number): Promise<Map<string, number>> {
    const edits = new Map<string, number>();

    for (let done = 0; done < turns; ) {
        await app.harness.commit(async (tx) => {
            for (let batch = 0; batch < 50 && done < turns; batch++, done++) {
                const kind = ["write", "edit", "bash", "codemode"][done % 4]!;
                const path = `src/mod-${done % 300}.ts`;
                const fails = kind === "edit" && done % 50 === 1;
                const args: Record<string, string | { oldText: string; newText: string }[]> =
                    kind === "write"
                        ? { path, content: filler(16_000, done) }
                        : kind === "edit"
                          ? { path: fails ? `src/failed-${done}.ts` : path, edits: [{ oldText: "a", newText: filler(2_000, done) }] }
                          : kind === "bash"
                            ? { command: `npm test -- ${done}` }
                            : { code: `await tools.write({ path: "gen/out-${done % 50}.txt", content: "x" });` };
                const call = fauxToolCall(kind, args, { id: `call-${done}` });

                await tx.appendEntry(UserEntry, id, { model: [user(`Question ${done}`)] });
                const reply = await tx.appendEntry(AssistantEntry, id, {
                    model: [fauxAssistantMessage([call], { stopReason: "toolUse" })],
                });
                const output = kind === "bash" ? filler(16_000, done) : fails ? "Could not find the text" : "done";
                const calls =
                    kind === "codemode"
                        ? [{ name: "write", status: "ok", args: JSON.stringify({ path: `gen/out-${done % 50}.txt`, content: "x" }) }]
                        : undefined;

                await tx.appendEntry(ToolResultEntry, id, {
                    model: [
                        {
                            role: "toolResult",
                            toolCallId: call.id,
                            toolName: kind,
                            content: [{ type: "text", text: output }],
                            isError: fails,
                            ...(calls === undefined ? {} : { details: { calls } }),
                            timestamp: Date.now(),
                        },
                    ],
                    data: { diagnostics: [] },
                });
                await tx.appendEntry(AssistantEntry, id, {
                    model: [fauxAssistantMessage([fauxText(`Answer ${done}: ${"words ".repeat(300)}`)])],
                });

                if (kind === "write" || (kind === "edit" && !fails)) {
                    edits.set(path, reply.id as unknown as number);
                } else if (kind === "codemode") {
                    edits.set(`gen/out-${done % 50}.txt`, reply.id as unknown as number);
                }
            }
        }, context);
    }

    return edits;
}

/**
 * Ask `GET /` every 50 ms from a thread of its own, whose loop the server's does not hold, until told to stop: how long
 * each answer took.
 */
function probe(url: string): { ready: Promise<unknown>; stop(): Promise<number[]> } {
    const worker = new Worker(
        `
        const { parentPort, workerData } = require("node:worker_threads");
        let on = true;
        const took = [];

        parentPort.on("message", () => (on = false));
        (async () => {
            // The first asks once, not measured: the thread's first fetch, and the server's first read of the web's
            // files, take about 100 ms on the devbox.
            await (await fetch(workerData.url, { redirect: "manual" })).arrayBuffer();
            parentPort.postMessage("ready");

            while (on) {
                const started = performance.now();

                try {
                    const response = await fetch(workerData.url, { redirect: "manual" });

                    await response.arrayBuffer();
                } catch {}

                took.push(performance.now() - started);
                await new Promise((resolve) => setTimeout(resolve, 50));
            }

            parentPort.postMessage(took);
        })();
        `,
        { eval: true, workerData: { url } },
    );

    const ready = new Promise((resolve) => worker.once("message", resolve));

    return {
        ready,
        stop: () =>
            new Promise((resolve) => {
                worker.once("message", (took: number[]) => {
                    void worker.terminate();
                    resolve(took);
                });
                worker.postMessage("stop");
            }),
    };
}

type Changes = {
    files: { path: string; kind: string; byPi: boolean }[];
    more: number;
    piOnly: { path: string; entryId: number }[];
};

async function changes(id: ConversationId): Promise<Changes> {
    const response = await fetch(`${base}/api/c/${id}/changes`, {
        headers: { authorization: `Bearer ${app.config.ownerToken}` },
    });

    assert.equal(response.status, 200);

    return (await response.json()) as Changes;
}

test("the server answers others within 150 ms while it reads a long session's Changes, and lists the same", async () => {
    const id = await newSession(app, repo);
    // About 30 MB of history (12,000 entries), as a session of months has, with 1,500 of Pi's writes and edits.
    const edits = await addTurns(id, 3000);
    // Some of the files Pi wrote are on disk, uncommitted: git lists those, the rest are Pi's only.
    const onDisk = new Set([...edits.keys()].filter((path) => path.startsWith("src/")).slice(0, 10));

    for (const path of onDisk) {
        writeFileSync(join(repo, path), "export {};\n");
    }

    const prober = probe(`${base}/`);

    await prober.ready;
    await new Promise((resolve) => setTimeout(resolve, 200));
    // The longest the server's loop stood still meanwhile: a timer every 10 ms that comes late.
    let longest = 0;
    let last = performance.now();
    const gaps = setInterval(() => {
        const now = performance.now();

        longest = Math.max(longest, now - last - 10);
        last = now;
    }, 10);
    const started = performance.now();
    // The first look since the server started: it reads the whole history.
    const first = await changes(id);
    const firstMs = performance.now() - started;

    await new Promise((resolve) => setTimeout(resolve, 200));
    clearInterval(gaps);
    const took = await prober.stop();
    const slowest = Math.max(...took);

    console.log(
        `Changes ${Math.round(firstMs)} ms; ${took.length} probes, slowest ${Math.round(slowest)} ms; the loop stood still ${Math.round(longest)} ms at most`,
    );

    // What it lists: the files on disk Pi wrote (untracked), and the rest as Pi's only, each at the newest reply that
    // wrote it, in the order Pi first wrote them. The failed edits are in neither.

    assert.deepEqual(
        first.files.map(({ path, kind, byPi }) => ({ path, kind, byPi })).sort((a, b) => a.path.localeCompare(b.path)),
        [...onDisk].sort().map((path) => ({ path, kind: "new", byPi: true })),
    );
    assert.equal(first.more, 0);
    assert.deepEqual(
        first.piOnly,
        [...edits]
            .filter(([path]) => !onDisk.has(path))
            .map(([path, entryId]) => ({ path, entryId })),
    );
    assert.equal(first.piOnly.filter((each) => each.path.includes("failed")).length, 0);
    // A second look reads only what was added since, and lists the same.
    assert.deepEqual(await changes(id), first);

    assert.ok(took.length > 5, "the probe asked while it read");
    assert.ok(slowest < 150, `every probe answered within 150 ms (slowest ${Math.round(slowest)} ms)`);
});
