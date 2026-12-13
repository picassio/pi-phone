// A refusal by Claude's safety filter (PP-658): `stop_reason: "refusal"` with its `stop_details`, through pi-ai's own
// Anthropic transport and every wrapper the app puts around `streamSimple`, from a fake Anthropic API over real HTTP.
// The refused turn (a person's message, or the tool results since the last good answer) must not go to the model again:
// not in the next request, not in the cache keeper's warm, not in a compaction's summary. Anthropic's guidance: "Reset
// context after refusal".
import { type App, cleanUp, context, home, owner, root, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Api, AssistantMessage, Model, Provider } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import type { ConversationId } from "@earendil-works/pi-durable";
import { installClaudeCodeBilling } from "../src/server/claude-billing.ts";
import { PhoneSettingsFile } from "../src/server/phone-settings.ts";
import { isRefusalReason, LEFT_OUT_MESSAGE, LEFT_OUT_RESULT, REFUSAL_DIAGNOSTIC, refusalOf } from "../src/server/refusals.ts";
import { localAnthropic, signIns } from "./support/fake-anthropic.ts";

const { PocketApp } = await import("../src/server/app.ts");

const MODEL = "claude-opus-5-5";
const agentDir = join(root, "agent");
const USAGE = { input_tokens: 2_000, cache_read_input_tokens: 300_000, cache_creation_input_tokens: 1_000, output_tokens: 1 };
const EXPLANATION = "Cyber safeguards flagged this message. If this is legitimate security work, you can apply for the Cyber Verification Program.";

type Reply = { text: string } | { tool: string; input: Record<string, unknown> } | { refusal: string };
type Call = { body: Record<string, unknown>; raw: string };

const calls: Call[] = [];
/** What the fake provider answers to request number `call`. */
let answer: (call: number, raw: string) => Reply = () => ({ text: "done" });
let url = "";
let close = () => {};
let shortCache: number | undefined;
const apps: App[] = [];

function sse(response: ServerResponse, reply: Reply): void {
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
        send("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "text" in reply ? reply.text : "I won't" } });
    }

    send("content_block_stop", { type: "content_block_stop", index: 0 });

    const delta =
        "refusal" in reply
            ? { stop_reason: "refusal", stop_sequence: null, stop_details: { type: "refusal", category: reply.refusal, explanation: EXPLANATION } }
            : { stop_reason: "tool" in reply ? "tool_use" : "end_turn", stop_sequence: null };

    send("message_delta", { type: "message_delta", delta, usage: { output_tokens: 3 } });
    send("message_stop", { type: "message_stop" });
    response.end();
}

function opus(): Provider {
    const base = localAnthropic(url);
    const real = (anthropicProvider() as unknown as Provider).getModels().find((model) => model.id === MODEL) as Model<Api>;

    assert.ok(real, `pi-ai's catalog has ${MODEL}`);

    const model = { ...real, baseUrl: url, ...(shortCache === undefined ? {} : { promptCache: { ...real.promptCache, short: shortCache } }) } as Model<Api>;

    return { ...base, getModels: () => [model], getAllModels: () => [model] } as unknown as Provider;
}

before(async () => {
    const server = createServer((request: IncomingMessage, response: ServerResponse) => {
        let body = "";

        request.on("data", (chunk: Buffer) => (body += chunk.toString()));
        request.on("end", () => {
            calls.push({ body: JSON.parse(body) as Record<string, unknown>, raw: body });
            sse(response, answer(calls.length - 1, body));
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
        log: () => {},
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

async function session(app: App): Promise<ConversationId> {
    app.config.lastModel ??= { provider: "anthropic", modelId: MODEL, thinkingLevel: "off" };
    const { id } = await app.commands.createSession(owner(app), { cwd: work });

    await app.commands.configure(id, owner(app), { model: { provider: "anthropic", modelId: MODEL }, thinkingLevel: "off" });

    return id;
}

/** Send `text` as the owner and wait until the run it starts is over. */
async function send(app: App, id: ConversationId, text: string): Promise<void> {
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await (await app.conversation(id)).waitForIdle(context);
}

/** The stored refusal: the newest assistant message of the conversation. */
async function storedRefusal(app: App, id: ConversationId): Promise<AssistantMessage> {
    const { entries } = await (await app.conversation(id)).context(context);
    const message = entries.flatMap((entry) => entry.model ?? []).findLast((each) => each.role === "assistant") as AssistantMessage | undefined;

    assert.equal(message?.stopReason, "error");

    return message!;
}

/** Every tool_use of the request has its tool_result in the message after it, and no result is without its call. */
function assertPaired(body: Record<string, unknown>): void {
    const messages = body.messages as { role: string; content: string | { type: string; id?: string; tool_use_id?: string }[] }[];

    messages.forEach((message, index) => {
        const parts = typeof message.content === "string" ? [] : message.content;
        const uses = parts.filter((part) => part.type === "tool_use").map((part) => part.id);
        const next = messages[index + 1];
        const results = next === undefined || typeof next.content === "string" ? [] : next.content.filter((part) => part.type === "tool_result").map((part) => part.tool_use_id);

        assert.deepEqual(results.slice(0, uses.length), uses, `each tool_use of message ${String(index)} has its tool_result next`);
    });

    const used = new Set(messages.flatMap((message) => (typeof message.content === "string" ? [] : message.content.filter((part) => part.type === "tool_use").map((part) => part.id))));

    for (const message of messages) {
        for (const part of typeof message.content === "string" ? [] : message.content) {
            if (part.type === "tool_result") {
                assert.ok(used.has(part.tool_use_id), `tool_result ${String(part.tool_use_id)} has its call`);
            }
        }
    }
}

test("a refused message is marked with Claude's stop_details, and the next request sends a short line in its place", async () => {
    const app = await open(join(root, "message"));
    const id = await session(app);
    const ASK = "REFUSED-ASK-7731";

    answer = (_call, raw) => (raw.includes(ASK) && !raw.includes("what next") ? { refusal: "cyber" } : { text: "ok" });
    await send(app, id, "hello there");
    await send(app, id, `Please do ${ASK}`);

    const refused = calls.at(-1)!;

    assert.ok(refused.raw.includes(ASK), "the refused request had the message");

    // The mark: Claude's own stop reason, type and category, kept on the stored message.
    const message = await storedRefusal(app, id);

    assert.equal(message.errorMessage, EXPLANATION);
    assert.deepEqual(
        { ...refusalOf(message) },
        { provider: "anthropic", api: "anthropic-messages", reason: "refusal", type: "refusal", category: "cyber", leftOut: 1 },
    );
    assert.equal(message.diagnostics?.filter((each) => each.type === REFUSAL_DIAGNOSTIC).length, 1);

    // The chat still shows the message, and the error card says it was left out.
    const shown = await app.transcripts.allEntries(id, true);

    assert.ok(shown.some((entry) => entry.kind === "user" && entry.text.includes(ASK)), "the chat shows the refused message");
    const card = shown.findLast((entry) => entry.kind === "assistant" && entry.stopReason === "error");

    assert.deepEqual(card?.kind === "assistant" ? card.refusal : undefined, { category: "cyber", leftOut: true });
    assert.ok(!shown.some((entry) => entry.kind === "other"), "the reset entry is not shown");

    const before = calls.length;

    await send(app, id, "what next");

    const next = calls[before]!;

    assert.equal(calls.length, before + 1);
    assert.ok(!next.raw.includes(ASK), "the next request does not send the refused message again");
    assert.ok(next.raw.includes(LEFT_OUT_MESSAGE), "a short line stands in its place");
    assert.ok(next.raw.includes("hello there"), "the turns before it stay");
    assert.ok(next.raw.includes("what next"), "the new message goes");
    assert.ok(!next.raw.includes(EXPLANATION), "nor does the refusal's text go");

    // A second message after it: still left out, with one line.
    await send(app, id, "and then");
    assert.ok(!calls.at(-1)!.raw.includes(ASK));
    assert.equal(calls.at(-1)!.raw.split(LEFT_OUT_MESSAGE).length - 1, 1);
});

test("a turn refused after a tool call leaves the tool's result out, and each call keeps its result", async () => {
    const app = await open(join(root, "tool"));
    const id = await session(app);
    // The command's words are not its output: only the output is the refused turn.
    const OUTPUT = "TOOLOUT-4242";
    let from = calls.length;

    answer = (call) => (call === from ? { tool: "bash", input: { command: "echo TOOLOUT-$((2121*2))" } } : call === from + 1 ? { refusal: "cyber" } : { text: "ok" });
    await send(app, id, "look at the build");
    assert.equal(calls.length, from + 2);
    assert.ok(calls[from + 1]!.raw.includes(OUTPUT), "the refused request had the tool's output");
    assert.equal(refusalOf(await storedRefusal(app, id))?.leftOut, 1);

    from = calls.length;
    await send(app, id, "go on");

    const next = calls[from]!;

    assert.ok(!next.raw.includes(OUTPUT), "the next request does not send the tool's output again");
    assert.ok(next.raw.includes(LEFT_OUT_RESULT), "the result has a short line instead");
    assert.ok(next.raw.includes("look at the build"), "the message before the tool call stays: its answer was good");
    assert.ok(next.raw.includes("TOOLOUT-$((2121*2))"), "and the call itself");
    assertPaired(next.body);
});

test("the cache keeper's warm after a refusal does not send the refused turn", async () => {
    // The cache's 5 minutes stand in as 15 seconds (the first warm at 5), as in cache-keeper-live.test.ts.
    shortCache = 15;

    const app = await open(join(root, "keeper"));
    const id = await session(app);
    const ASK = "REFUSED-WARM-5150";
    let from = calls.length;

    answer = () => ({ refusal: "cyber" });
    await send(app, id, `Please do ${ASK}`);
    assert.ok(calls.at(-1)!.raw.includes(ASK));

    from = calls.length;
    answer = (call) => (call === from ? { tool: "bash", input: { command: "sleep 8" } } : { text: "done" });
    await send(app, id, "sleep a while");
    shortCache = undefined;

    const warms = calls.slice(from).filter((call) => call.body.max_tokens === 1);

    assert.ok(warms.length >= 1, `a warm went out; max_tokens sent: ${JSON.stringify(calls.slice(from).map((call) => call.body.max_tokens))}`);

    for (const call of calls.slice(from)) {
        assert.ok(!call.raw.includes(ASK), `request (max_tokens ${String(call.body.max_tokens)}) does not send the refused message`);
        assert.ok(call.raw.includes(LEFT_OUT_MESSAGE));
    }
});

test("a compaction after a refusal does not give the refused turn to the summary", async () => {
    const app = await open(join(root, "compaction"));
    const id = await session(app);
    const ASK = "REFUSED-SUMMARY-6060";

    answer = (_call, raw) => (raw.includes(ASK) && !raw.includes("<conversation>") && !raw.includes("more please") ? { refusal: "bio" } : { text: "ok, noted" });
    // Long enough that the summary takes the turns up to the refused one, and keeps the last as it is.
    await send(app, id, `first things first ${"a ".repeat(300)}`);
    await send(app, id, `Please do ${ASK}`);
    await send(app, id, `more please ${"b ".repeat(300)}`);
    app.settings.applyOverrides({ compaction: { enabled: true, keepRecentTokens: 50 } });

    const from = calls.length;

    await app.commands.compact(id, owner(app), undefined);
    await until(() => calls.slice(from).some((call) => call.raw.includes("<conversation>")), "the summary request", 20_000);

    const summary = calls.slice(from).find((call) => call.raw.includes("<conversation>"))!;

    assert.ok(summary.raw.includes("first things first"), "the summary gets the conversation");
    assert.ok(!summary.raw.includes(ASK), "but not the refused message");
    assert.ok(summary.raw.includes(LEFT_OUT_MESSAGE), "the summary gets the short line in its place");
});

test("which providers' stop reasons are a filter's refusal: by the provider's code, as pi-ai keeps it", () => {
    assert.equal(isRefusalReason("anthropic-messages", "refusal"), true);
    assert.equal(isRefusalReason("anthropic-messages", "sensitive"), true);
    assert.equal(isRefusalReason("anthropic-messages", "max_tokens"), false);
    assert.equal(isRefusalReason("openai-completions", "content_filter"), true);
    assert.equal(isRefusalReason("openai-completions", "network_error"), false);
    assert.equal(isRefusalReason("openai-responses", "incomplete.content_filter"), true);
    assert.equal(isRefusalReason("openai-responses", "incomplete.max_output_tokens"), false);
    assert.equal(isRefusalReason("google-generative-ai", "SAFETY"), true);
    assert.equal(isRefusalReason("google-generative-ai", "MALFORMED_FUNCTION_CALL"), false);
    assert.equal(isRefusalReason("bedrock-converse-stream", "guardrail_intervened"), true);
    assert.equal(isRefusalReason("mistral-conversations", "error"), false);
    assert.equal(isRefusalReason("anthropic-messages", undefined), false);
});
