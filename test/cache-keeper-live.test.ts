// The cache keeper in the app as it runs on the phone (PP-209, live check of build #559): a real session on
// anthropic/claude-opus-5-5, with pi-ai's own Anthropic transport, signed in with a subscription (OAuth), through every
// wrapper the app puts around `streamSimple` (the Claude Code billing patch included), and a real bash tool call. The
// provider is a fake Anthropic API over real HTTP, whose answers report a large cached prompt, as a long session's do.
import { type App, cleanUp, home, owner, root, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Api, Model, Provider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { ConversationId } from "@earendil-works/pi-durable";
import { installClaudeCodeBilling } from "../src/server/claude-billing.ts";
import { PhoneSettingsFile } from "../src/server/phone-settings.ts";
import { localAnthropic, signIns } from "./support/fake-anthropic.ts";

const { PocketApp } = await import("../src/server/app.ts");

const MODEL = "claude-opus-5-5";
const agentDir = join(root, "agent");
/** What a long session's request reports: most of a 300k-token prompt read from the cache. */
const USAGE = { input_tokens: 2_000, cache_read_input_tokens: 300_000, cache_creation_input_tokens: 1_000, output_tokens: 1 };

type Call = { body: Record<string, unknown> };
const calls: Call[] = [];
/** What the fake provider answers to request number `call`. */
let answer: (call: number) => { tool: string; input: Record<string, unknown> } | { text: string } = () => ({ text: "done" });
let url = "";
let close = () => {};
const apps: App[] = [];
const lines: string[] = [];

function sse(response: ServerResponse, reply: { tool: string; input: Record<string, unknown> } | { text: string }): void {
    const send = (event: string, data: unknown) => response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    send("message_start", {
        type: "message_start",
        message: { id: `msg_${calls.length}`, type: "message", role: "assistant", model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: USAGE },
    });

    if ("tool" in reply) {
        send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "tool_use", id: `toolu_${calls.length}`, name: reply.tool, input: {} } });
        send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "input_json_delta", partial_json: JSON.stringify(reply.input) } });
    } else {
        send("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
        send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: reply.text } });
    }

    send("content_block_stop", { type: "content_block_stop", index: 0 });
    send("message_delta", { type: "message_delta", delta: { stop_reason: "tool" in reply ? "tool_use" : "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } });
    send("message_stop", { type: "message_stop" });
    response.end();
}

/** The 5-minute cache's lifetime the model says, in seconds: shorter in a test that cannot wait 5 minutes. */
let shortCache: number | undefined;

/** pi-ai's Anthropic provider with its real claude-opus-5-5 (prices, cache lifetimes, adaptive thinking) at the fake. */
function opus(): Provider {
    const base = localAnthropic(url);
    const real = (anthropicProvider() as unknown as Provider).getModels().find((model) => model.id === MODEL) as Model<Api>;

    assert.ok(real, `pi-ai's catalog has ${MODEL}`);
    assert.deepEqual(real.promptCache, { short: 300, long: 3600 });
    assert.equal((real.compat as { forceAdaptiveThinking?: boolean } | undefined)?.forceAdaptiveThinking, true);

    const model = { ...real, baseUrl: url, ...(shortCache === undefined ? {} : { promptCache: { ...real.promptCache, short: shortCache } }) } as Model<Api>;

    return { ...base, getModels: () => [model], getAllModels: () => [model] } as unknown as Provider;
}

before(async () => {
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
        let body = "";

        request.on("data", (chunk: Buffer) => (body += chunk.toString()));
        request.on("end", () => {
            calls.push({ body: JSON.parse(body) as Record<string, unknown> });
            sse(response, answer(calls.length - 1));
        });
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    close = () => {
        server.closeAllConnections();
        server.close();
    };
    mkdirSync(agentDir, { recursive: true });
    writeFileSync(join(agentDir, "auth.json"), signIns({ anthropic: "tok-subscription" }));
});

after(async () => {
    for (const app of apps) {
        await app.close();
    }

    close();
    cleanUp();
});

async function open(dir: string): Promise<App> {
    const phone = new PhoneSettingsFile(dir);
    const app = await PocketApp.open({
        dataDir: dir,
        defaultCwd: work,
        supervised: false,
        log: (line) => lines.push(line),
        home,
        // As main.ts: the Claude Code billing patch on every request, then the provider.
        configureModels: (models) => {
            installClaudeCodeBilling(models, phone);
            models.registerNativeProvider(opus());
        },
        accountProviders: { anthropic: () => opus() },
        usageFetch: (async () => new Response("{}", { status: 404 })) as typeof fetch,
        officecli: { runs: false },
    });

    apps.push(app);

    return app;
}

async function session(app: App, thinkingLevel: "off" | "high"): Promise<ConversationId> {
    app.config.lastModel ??= { provider: "anthropic", modelId: MODEL, thinkingLevel };
    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    await app.commands.configure(id, owner(app), { model: { provider: "anthropic", modelId: MODEL }, thinkingLevel });

    return id;
}

for (const thinkingLevel of ["high", "off"] as const) {
    test(`a session on ${MODEL} (subscription, thinking ${thinkingLevel}) has its cache kept warm while its bash call runs`, async () => {
        const app = await open(join(root, `live-${thinkingLevel}`));
        const id = await session(app, thinkingLevel);
        const from = calls.length;

        assert.equal(app.config.cacheKeeper, true);
        assert.equal(app.config.cacheKeeperSubscriptions, true);
        answer = (call) => (call === from ? { tool: "bash", input: { command: "sleep 4" } } : { text: "done" });
        lines.length = 0;
        await app.commands.submit(id, owner(app), { text: "sleep a while", requestId: crypto.randomUUID() });
        await until(() => calls.length > from, "the first request");

        // While the bash call runs: one warm waits for its time (270 s on the 5-minute cache).
        let warming = 0;

        await until(
            () => {
                warming = Math.max(warming, app.cacheKeeper.status().warming);

                return calls.length > from + 1;
            },
            "the request after the tool call",
            20_000,
        );
        assert.equal(warming, 1, `a warm was scheduled while the tool ran; the app's log:\n${lines.filter((line) => /cache keeper/i.test(line)).join("\n")}`);
    });
}

/**
 * A bash call that outlasts the cache: its warm goes out, from the real request's task long ended, and Spend counts it.
 * `cacheSeconds` the model's 5-minute cache stands in for, `sleep` the command's seconds.
 */
async function outlasts(dir: string, cacheSeconds: number | undefined, sleep: number, timeoutMs: number): Promise<void> {
    shortCache = cacheSeconds;

    const app = await open(join(root, dir));
    const id = await session(app, "high");
    const from = calls.length;

    answer = (call) => (call === from ? { tool: "bash", input: { command: `sleep ${String(sleep)}` } } : { text: "done" });
    lines.length = 0;
    await app.commands.submit(id, owner(app), { text: "sleep a while", requestId: crypto.randomUUID() });
    await until(() => calls.length > from + 2 || (calls.length > from + 1 && calls.at(-1)!.body.max_tokens !== 1), "the request after the tool call", timeoutMs);
    shortCache = undefined;

    const sent = calls.slice(from).map((call) => call.body.max_tokens);
    const warms = (app.spend.summary(owner(app)) as { cacheWarms?: { count: number } }).cacheWarms;

    assert.deepEqual(sent.slice(0, 2).map((cap) => cap === 1), [false, true], `a warm (max_tokens 1) went out; max_tokens sent: ${JSON.stringify(sent)}; log:\n${lines.join("\n")}`);
    assert.ok((warms?.count ?? 0) >= 1, `Spend counts it: ${JSON.stringify(warms)}`);
    await until(() => ((app.spend.summary(owner(app)) as { cacheWarms?: { calls: number } }).cacheWarms?.calls ?? 0) >= 1, "the tool call's warms settled");
}

// The cache's 5 minutes stand in as 15 seconds (the first warm at 5): the same app, Pi Durable and transport.
test("a bash call longer than the cache gets its warm, sent after the request's task ended, and Spend shows it", async () => {
    await outlasts("live-short-cache", 15, 8, 30_000);
});

// The whole wait, as the live check had it: 5 minutes and more. Only with KEEPER_LIVE_LONG=1.
test("a bash call longer than the cache's real 5 minutes gets its warm, in Spend", { skip: process.env.KEEPER_LIVE_LONG !== "1" }, async () => {
    await outlasts("live-long", undefined, 290, 330_000);
});
