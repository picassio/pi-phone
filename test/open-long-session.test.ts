// The server answers others while a long session opens (PP-607): on 2026-12-07 the owner's app took a server that did not
// answer `GET /` within 2 s for one that was starting, and a session's screen kept loading. Built and sent at once, a
// long session's first view held the server's loop for 0.3 to 0.7 s on the devbox (12,000 entries, 31 MB), and longer on
// a phone. A tab of protocol 4 now takes it in parts. Public routes only: this file runs against older code too.
import { type App, cleanUp, cleanUpAll, context, newSession, openApp, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { Worker } from "node:worker_threads";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AssistantEntry, type ConversationId, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";

let app: App;
let server: Server;
let base = "";

before(async () => {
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

/** `turns` turns in a session: a question, Pi's call, its result, and Pi's answer of about `bytes`. */
async function addTurns(id: ConversationId, turns: number, bytes: number): Promise<void> {
    for (let done = 0; done < turns; ) {
        await app.harness.commit(async (tx) => {
            for (let batch = 0; batch < 50 && done < turns; batch++, done++) {
                const call = fauxToolCall("bash", { command: `echo ${done}` }, { id: `call-${done}` });

                await tx.appendEntry(UserEntry, id, { model: [user(`Question ${done}`)] });
                await tx.appendEntry(AssistantEntry, id, { model: [fauxAssistantMessage([call], { stopReason: "toolUse" })] });
                await tx.appendEntry(ToolResultEntry, id, {
                    model: [{ role: "toolResult", toolCallId: call.id, toolName: "bash", content: [{ type: "text", text: `${done}` }], isError: false, timestamp: Date.now() }],
                    data: { diagnostics: [] },
                });
                await tx.appendEntry(AssistantEntry, id, { model: [fauxAssistantMessage([fauxText(`Answer ${done}: ${"words ".repeat(bytes / 6)}`)])] });
            }
        }, context);
    }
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

test("the server answers others within 150 ms while a long session opens", async () => {
    const id = await newSession(app);

    // About 30 MB of transcript, as a session of months has.
    await addTurns(id, 1800, 16_000);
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
    // As the app's tab opens it: its code takes protocol 4.
    const response = await fetch(`${base}/api/events?tab=long&p=4&c=${id}`, {
        headers: { authorization: `Bearer ${app.config.ownerToken}` },
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    // Only the end of what came is kept: enough to see the view's last part, the first that names no `more`.
    let tail = "";
    let bytes = 0;
    let firstView = -1;

    for (;;) {
        const { value, done } = await reader.read();

        assert.equal(done, false, "the stream ended before the whole view");
        const text = tail + decoder.decode(value, { stream: true });

        bytes += value!.length;
        firstView = firstView < 0 && text.includes("event: view\n") ? performance.now() - started : firstView;

        if (/event: view\ndata: \{"full":(true|false),"conversation"/.test(text)) {
            break;
        }

        tail = text.slice(-200);
    }

    const wholeMs = performance.now() - started;

    await reader.cancel();
    await new Promise((resolve) => setTimeout(resolve, 200));
    clearInterval(gaps);
    const took = await prober.stop();
    const slowest = Math.max(...took);

    console.log(
        `first view ${Math.round(firstView)} ms, whole ${Math.round(wholeMs)} ms, ${bytes} bytes; ${took.length} probes, slowest ${Math.round(slowest)} ms; the loop stood still ${Math.round(longest)} ms at most`,
    );
    assert.ok(took.length > 5, "the probe asked while it opened");
    assert.ok(slowest < 150, `every probe answered within 150 ms (slowest ${Math.round(slowest)} ms)`);
});
