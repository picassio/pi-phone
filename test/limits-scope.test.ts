// Whose a failure is (PP-568, from pi-pocket #347, #370 and #405): a 5xx that says this conversation could not go on
// waits in its own request only, and no other session of the model waits with it; a Claude Fable limit is Fable's,
// not the whole Claude sign-in's; a usage limit through a gateway (OpenRouter) or a `vendor/model` route is the
// model's. A gate an older pi-phone kept for the whole account in such a case is dropped once on update.
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { type Api, createAssistantMessageEventStream, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { LimitGate, type LimitTuning } from "../src/server/limit-gate.ts";
import { classify } from "../src/server/limits.ts";

const now = Date.parse("2026-12-05T12:00:00Z");
const TUNING: Partial<LimitTuning> = { minWaitMs: 5, resetJitterMs: [0, 0], backoffMs: [40], spacingMs: [5, 5], maxBackoffMs: 3_600_000, refuseMs: 300, maxTries: 3 };
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const model = (id: string, provider: string) => ({ id, provider, api: "anthropic-messages" }) as unknown as Model<Api>;

/** Model streams that fail with `fail(model, session)` (a text) or answer when it gives undefined. */
function fake(fail: (id: string, session: string | undefined) => string | undefined) {
    const calls: string[] = [];
    const models = {
        streamSimple(m: Model<Api>, _context: unknown, options?: SimpleStreamOptions) {
            const stream = createAssistantMessageEventStream();
            const error = fail(m.id, options?.sessionId);
            const message = {
                ...{ role: "assistant", api: "anthropic-messages", provider: m.provider, model: m.id },
                ...{ usage: { input: 0, output: 0, cacheRead: 0 }, timestamp: Date.now() },
                ...(error === undefined ? { content: [{ type: "text", text: "ok" }], stopReason: "stop" } : { content: [], stopReason: "error", errorMessage: error }),
            } as never;

            calls.push(m.id);
            queueMicrotask(() => {
                stream.push(error === undefined ? { type: "done", reason: "stop", message } : { type: "error", reason: "error", error: message });
                stream.end(message);
            });

            return stream;
        },
    };

    return { calls, models };
}

const gate = (file?: string) => new LimitGate({ hours: () => 6, epoch: () => 0, conversationOf: () => undefined, changed: () => {}, log: () => {}, tuning: TUNING, ...(file === undefined ? {} : { file }) });

const GONE = '502 {"error":{"type":"invalid_request_error","code":"previous_response_not_found","param":"previous_response_id","message":"Previous response with id resp_1 not found."}}';

test("a 5xx that says this conversation could not go on is the request's own, not the model's", () => {
    assert.deepEqual(classify({ provider: "openai-codex", modelId: "gpt-5", message: GONE, now }), { type: "request" });
    assert.deepEqual(classify({ provider: "openai", modelId: "gpt-5", message: "500 Conversation not found", now, facts: { status: 500, headers: {} } }), { type: "request" });
    // An overload, a real 529, or a plain 502 is still everyone's.
    assert.equal(classify({ provider: "p", modelId: "m", message: '503 {"error":{"type":"overloaded_error","message":"conversation unavailable"}}', now }).type, "limit");
    assert.equal(classify({ provider: "p", modelId: "m", message: "529 conversation not found", now, facts: { status: 529, headers: {} } }).type, "limit");
    assert.equal(classify({ provider: "p", modelId: "m", message: "502 Bad Gateway", now, facts: { status: 502, headers: {} } }).type, "limit");
});

test("one session's conversation failure waits alone: another session on the same model goes at once", async () => {
    const g = gate();
    let broken = 2;
    const rt = fake((_id, session) => (session === "a" && broken-- > 0 ? GONE : undefined));

    g.install(rt.models);

    const failing = rt.models.streamSimple(model("gpt-5", "openai-codex"), {} as never, { sessionId: "a" }).result();

    await sleep(10);
    assert.deepEqual(g.gates(), [], "no shared gate closed");

    const started = Date.now();
    const other = await rt.models.streamSimple(model("gpt-5", "openai-codex"), {} as never, { sessionId: "b" }).result();

    assert.equal(other.stopReason, "stop");
    assert.ok(Date.now() - started < 30, "the other session did not wait");
    // The failing request tried again by itself, and got its answer.
    assert.equal((await failing).stopReason, "stop");
});

test("a conversation in its own retry says so, with when it tries again; Retry now sends it at once (PP-583)", async () => {
    let changes = 0;
    const g = new LimitGate({ hours: () => 6, epoch: () => 0, conversationOf: () => 7, changed: () => changes++, log: () => {}, tuning: { ...TUNING, backoffMs: [60_000] } });
    let broken = 1;
    const rt = fake(() => (broken-- > 0 ? GONE : undefined));

    g.install(rt.models);

    const started = Date.now();
    const result = rt.models.streamSimple(model("gpt-5", "openai-codex"), {} as never, { sessionId: "a" }).result();

    for (let i = 0; i < 100 && g.retrying(7) === undefined; i++) {
        await sleep(5);
    }

    const own = g.retrying(7);

    assert.ok(own !== undefined, "its own retry shows");
    assert.deepEqual({ provider: own.provider, modelId: own.modelId, tries: own.tries }, { provider: "openai-codex", modelId: "gpt-5", tries: 1 });
    assert.ok(own.until - Date.now() > 30_000, "it tries again in about a minute");
    assert.equal(g.waitFor(7), undefined, "no limit's wait");
    assert.ok(changes > 0, "its tabs were told");
    assert.equal(g.retryNow(7), true);
    assert.equal((await result).stopReason, "stop");
    assert.ok(Date.now() - started < 5_000, "it went at once");
    assert.equal(g.retrying(7), undefined);
    assert.deepEqual(g.retries(), []);
});

test("a conversation failure that does not clear gives up after its own tries, with fixed words", async () => {
    const g = gate();
    const rt = fake(() => GONE);

    g.install(rt.models);

    const result = await rt.models.streamSimple(model("gpt-5", "openai-codex"), {} as never, { sessionId: "a" }).result();

    assert.equal(result.stopReason, "error");
    assert.match(result.errorMessage ?? "", /ChatGPT could not continue this conversation\. Not waiting: it did not clear after 3 tries/);
    assert.equal(rt.calls.length, 4);
});

test("a Claude Fable limit is Fable's: its claim, or a subscription 429 from Fable that names no shared window", () => {
    const reset = String(now / 1000 + 3600);
    const claimed = classify({ provider: "anthropic", modelId: "claude-fable-5", message: "429", now, facts: { status: 429, headers: { "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": reset, "anthropic-ratelimit-unified-representative-claim": "seven_day_fable" } } });
    const bare = classify({ provider: "anthropic~work", modelId: "claude-fable-5", message: "429 usage limit", now, facts: { status: 429, headers: { "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": reset } } });
    const shared = classify({ provider: "anthropic", modelId: "claude-fable-5", message: "429", now, facts: { status: 429, headers: { "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": reset, "anthropic-ratelimit-unified-representative-claim": "five_hour" } } });
    const opus = classify({ provider: "anthropic", modelId: "claude-opus-5", message: "429 usage limit", now, facts: { status: 429, headers: { "anthropic-ratelimit-unified-status": "rejected", "anthropic-ratelimit-unified-reset": reset } } });

    assert.deepEqual([claimed, bare, shared, opus].map((each) => each.type === "limit" && each.scope), ["model", "model", "account", "account"]);
});

test("a usage limit through a gateway or a vendor/model route is the model's, not the account's", () => {
    const text = "429 usage limit reached, try again in 20 min";

    assert.deepEqual(
        [
            classify({ provider: "openrouter", modelId: "anthropic/claude-opus-5", message: text, now }),
            classify({ provider: "vercel-ai-gateway", modelId: "gpt-5", message: text, now }),
            classify({ provider: "my-proxy", modelId: "google/gemini-3-pro", message: text, now }),
            classify({ provider: "opencode-go", modelId: "kimi-k3", message: text, now }),
        ].map((each) => each.type === "limit" && each.scope),
        ["model", "model", "model", "account"],
    );
});

test("on update, a whole-account gate an older pi-phone kept for Claude or a gateway is dropped; others stay", () => {
    const file = join(mkdtempSync(join(tmpdir(), "limits-scope-")), "provider-limits.json");
    const kept = (key: string, provider: string) => ({ state: "waiting", key, scope: "account", provider, kind: "reset", since: Date.now(), until: Date.now() + 3_600_000, resetAt: Date.now() + 3_600_000, reason: "limit", tries: 1, told: [], declined: [], moved: {} });

    writeFileSync(file, JSON.stringify({ version: 1, gates: [kept("anthropic", "anthropic"), kept("openrouter", "openrouter"), kept("opencode-go", "opencode-go")] }));

    const g = gate(file);

    assert.deepEqual(g.gates().map((each) => each.key), ["opencode-go"]);
    g.close();
});
