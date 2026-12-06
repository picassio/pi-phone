// The cache keeper (PP-209, from pi-pocket 0.26.0's #180) with fake streams and a fake clock: it warms a 5-minute cache
// just before it expires while a tool runs, and never for the 1-hour cache, an idle session, a tool that ends quickly,
// a held session, or past its caps.
import assert from "node:assert/strict";
import { test } from "node:test";
import { type Api, createAssistantMessageEventStream, type Model, type SimpleStreamOptions } from "@earendil-works/pi-ai";
import { CacheKeeper, decide, MAX_AGE_MS, MAX_WARMS, type WarmSettlement } from "../src/server/cache-keeper.ts";

// Claude Sonnet prices per million tokens, with Anthropic's 5-minute and 1-hour caches.
const COST = { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 };
const model = { id: "m", provider: "anthropic", api: "anthropic-messages", cost: COST, promptCache: { short: 300, long: 3600 } } as unknown as Model<Api>;
const usage = {
    input: 10,
    output: 5,
    cacheRead: 50_000,
    cacheWrite: 0,
    totalTokens: 50_015,
    cost: { input: 0, output: 0, cacheRead: 0.015, cacheWrite: 0, total: 0.015 },
};

/** A model runtime plus a clock. `timers` are the keeper's pending timers; `advance` fires the next one. */
function rig({
    enabled = true,
    held,
    accountRefused,
}: { enabled?: boolean; held?: () => string | undefined; accountRefused?: (provider: string) => string | undefined } = {}) {
    let now = 1_000_000;
    let on = enabled;
    const timers: { at: number; fn: () => void }[] = [];
    let failNext = false;
    let shape: ((payload: Record<string, unknown>) => Record<string, unknown>) | undefined;
    const ended = new Set<number>();
    const calls: { at: number; maxTokens?: number; maxRetries?: number; disableContinuation?: boolean }[] = [];
    const settled: { id: number; settlement: WarmSettlement }[] = [];
    const lines: string[] = [];
    let stopReason = "stop";
    const models = {
        streamSimple(m: Model<Api>, _c: unknown, options?: SimpleStreamOptions) {
            const stream = createAssistantMessageEventStream();

            calls.push({
                at: now,
                ...(options?.maxTokens === undefined ? {} : { maxTokens: options.maxTokens }),
                ...(options?.maxRetries === undefined ? {} : { maxRetries: options.maxRetries }),
                ...(options?.disableContinuation === undefined ? {} : { disableContinuation: options.disableContinuation }),
            });
            const message = {
                role: "assistant",
                content: [],
                api: m.api,
                provider: m.provider,
                model: m.id,
                usage,
                stopReason: failNext && options?.maxTokens === 1 ? "error" : stopReason,
                timestamp: now,
            };

            queueMicrotask(async () => {
                try {
                    const payload = { model: m.id, max_tokens: options?.maxTokens, messages: ["the prompt"] };

                    await options?.onPayload?.(shape === undefined ? payload : shape(payload), m);
                    stream.push({ type: "done", reason: "stop", message } as never);
                } catch (error) {
                    stream.push({ type: "error", reason: "error", error: { ...message, stopReason: "error", errorMessage: String(error) } } as never);
                }
            });

            return stream;
        },
    };
    const keeper = new CacheKeeper({
        enabled: () => on,
        now: () => now,
        log: (line) => lines.push(line),
        conversationOf: async (sessionId) => ({ a: 1, b: 2, s: 3 })[sessionId],
        isRunning: (id) => !ended.has(id),
        ...(held === undefined ? {} : { held: async () => held() }),
        ...(accountRefused === undefined ? {} : { accountRefused: async (provider: string) => accountRefused(provider) }),
        settled: (id, settlement) => settled.push({ id, settlement }),
        setTimer: ((fn: () => void, ms: number) => {
            const timer = { at: now + ms, fn };

            timers.push(timer);

            return timer as never;
        }) as never,
        clearTimer: ((timer: { fn: () => void }) => {
            const i = timers.indexOf(timer as never);

            if (i >= 0) {
                timers.splice(i, 1);
            }
        }) as never,
    });

    keeper.installPayloadObserver(models);
    keeper.install(models);

    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));
    const send = async (
        sessionId: string | undefined,
        stop: string,
        cacheRetention: "short" | "long" | "none" = "short",
        signal?: AbortSignal,
        onPayload?: SimpleStreamOptions["onPayload"],
    ) => {
        stopReason = stop;
        await models
            .streamSimple(model, { messages: [] } as never, {
                ...(sessionId === undefined ? {} : { sessionId }),
                cacheRetention,
                ...(signal === undefined ? {} : { signal }),
                ...(onPayload === undefined ? {} : { onPayload }),
            })
            .result();
        await settle();
    };
    const advance = async () => {
        const next = timers.sort((a, b) => a.at - b.at)[0];

        assert.ok(next, "a timer is pending");
        timers.splice(timers.indexOf(next), 1);
        now = next.at;
        next.fn();
        await settle();
    };

    return {
        keeper,
        send,
        advance,
        calls,
        timers,
        settled,
        lines,
        warms: () => calls.filter((call) => call.maxTokens === 1),
        setNow: (at: number) => {
            now = at;
        },
        later: (ms: number) => {
            now += ms;
        },
        now: () => now,
        setOn: (value: boolean) => {
            on = value;
        },
        failWarm: () => {
            failNext = true;
        },
        shapeWith: (fn: (payload: Record<string, unknown>) => Record<string, unknown>) => {
            shape = fn;
        },
        endRun: (id: number) => {
            ended.add(id);
        },
    };
}

test("a warm pays when it saves more than it costs, by at least $0.05: a 50k prompt does, a 10k one does not", () => {
    const big = decide(model, 50_000);

    assert.equal(big.action, "warm");
    // A cache read of 50k tokens and one output token, against a write instead of a read.
    assert.ok(Math.abs(big.warmCost - (50_000 * 0.3 + 15) / 1e6) < 1e-9);
    assert.ok(Math.abs(big.missCost - (50_000 * (3.75 - 0.3)) / 1e6) < 1e-9);
    assert.equal(decide(model, 10_000).action, "stop");
    assert.equal(decide(model, 1).action, "stop");
});

test("a long tool call: the keeper warms just before the 5-minute cache expires, with a one-token cap and no retries", async () => {
    const r = rig();

    await r.send("s", "toolUse");
    assert.equal(r.timers.length, 1);
    assert.equal(r.timers[0]!.at - r.now(), 270_000, "at 90% of 5 minutes");
    await r.advance();
    assert.equal(r.calls.length, 2);
    assert.equal(r.calls[1]?.maxTokens, 1);
    assert.equal(r.calls[1]?.maxRetries, 0);
    assert.equal(r.calls[0]?.disableContinuation, undefined);
    assert.equal(r.calls[1]?.disableContinuation, true, "a warm does not replace the conversation's thread");
    assert.equal(r.keeper.status().warms, 1);
    assert.equal(r.timers.length, 1, "the next refresh is scheduled");
});

test("the tool ends: the run's next request replaces the warm, and its saving is the miss avoided less the warm", async () => {
    const r = rig();

    await r.send("s", "toolUse");
    await r.advance();
    await r.send("s", "stop");
    assert.equal(r.timers.length, 0);
    assert.equal(r.settled.length, 1);

    const { id, settlement } = r.settled[0]!;

    assert.equal(id, 3);
    assert.equal(settlement.kept, true);
    assert.equal(settlement.warms, 1);
    // The prompt: its input, cache reads and writes, 50 010 tokens.
    assert.ok(Math.abs(settlement.saved - ((50_010 * (3.75 - 0.3)) / 1e6 - 0.015)) < 1e-9);
});

test("a tool that ends quickly sends no warm: the next request comes before the refresh", async () => {
    const r = rig();

    await r.send("s", "toolUse");
    r.later(20_000);
    await r.send("s", "toolUse");
    r.later(20_000);
    await r.send("s", "stop");
    assert.equal(r.warms().length, 0);
    assert.equal(r.timers.length, 0);
    assert.equal(r.settled.length, 0, "nothing to settle without a warm");
});

test("an idle session is never warmed: a finished answer starts nothing", async () => {
    const r = rig();

    await r.send("s", "stop");
    assert.equal(r.timers.length, 0);
});

test("the 1-hour cache is never warmed: it outlives the keeper's cap", async () => {
    const r = rig();

    await r.send("s", "toolUse", "long");
    assert.equal(r.timers.length, 0);
    assert.equal(r.keeper.status().warming, 0);
});

test("one tool call gets at most MAX_WARMS warms, within 30 minutes", async () => {
    const r = rig();

    await r.send("s", "toolUse");
    const start = r.now();

    for (let i = 0; i < 40 && r.timers.length > 0; i++) {
        await r.advance();
    }

    assert.equal(r.warms().length, MAX_WARMS);
    assert.ok(r.now() - start <= MAX_AGE_MS);
    assert.equal(r.timers.length, 0);
    assert.equal(r.settled[0]?.settlement.kept, false, "the run went no further: only the cost counts");
    assert.ok(Math.abs(r.settled[0]!.settlement.saved + MAX_WARMS * 0.015) < 1e-9);
});

test("a held session (compacting, a call waiting for approval) is not warmed, and its entry ends", async () => {
    let reason: string | undefined = "it compacts";
    const r = rig({ held: () => reason });

    await r.send("s", "toolUse");
    await r.advance();
    assert.equal(r.warms().length, 0);
    assert.equal(r.timers.length, 0);

    reason = undefined;
    await r.send("s", "toolUse");
    await r.advance();
    assert.equal(r.warms().length, 1, "warms again once nothing holds it");
});

test("an account the app refuses (a subscription, with sessions.cacheKeeperSubscriptions off) is not warmed; asked at each warm", async () => {
    let refuse = true;
    const asked: string[] = [];
    const r = rig({
        accountRefused: (provider) => {
            asked.push(provider);

            return refuse ? "a subscription account" : undefined;
        },
    });

    await r.send("s", "toolUse");
    await r.advance();
    assert.equal(r.warms().length, 0);
    assert.equal(r.timers.length, 0, "its entry ends");
    assert.deepEqual(asked, ["anthropic"], "asked with the model's provider (the account)");

    refuse = false;
    await r.send("s", "toolUse");
    await r.advance();
    assert.equal(r.warms().length, 1, "warms once the account is allowed");
});

test("a warm does not call the real request's own onPayload: Pi Durable's runs in the request's task, ended by then", async () => {
    const r = rig();
    let ended = false;
    let called = 0;

    // Pi Durable's `onPayload` runs the conversation's beforeProviderRequest hooks in the request task's invocation.
    await r.send("s", "toolUse", "short", undefined, (payload) => {
        called++;

        if (ended) {
            throw new Error("Task 15 invocation has ended");
        }

        return payload;
    });
    ended = true;
    await r.advance();
    assert.equal(called, 1, "only the real request called it");
    assert.equal(r.warms().length, 1);
    assert.equal(r.keeper.status().warms, 1, "the warm went out");
    assert.deepEqual(r.lines, []);
});

test("each decision not to warm is one line in the log, with why; a tool that ends first says nothing", async () => {
    let refuse: string | undefined = "a subscription account";
    const r = rig({ accountRefused: () => refuse });

    await r.send("s", "toolUse");
    await r.advance();
    assert.deepEqual(r.lines, ["Cache keeper: no warm for session 3 on anthropic/m: a subscription account."]);

    refuse = undefined;
    r.lines.length = 0;
    await r.send("s", "toolUse", "long");
    assert.deepEqual(r.lines, ["Cache keeper: no warm for session 3 on anthropic/m: its cache lasts 60 minutes, longer than the keeper's 30."]);

    r.lines.length = 0;
    await r.send("s", "toolUse");
    r.shapeWith((payload) => ({ ...payload, system: "changed" }));
    await r.advance();
    assert.deepEqual(r.lines, ["Cache keeper: no warm for session 3 on anthropic/m: its payload differs from the cached request's."]);

    // A tool that ends before the refresh, and an answer that ends the run: no decision, no line.
    const quiet = rig();

    await quiet.send("s", "toolUse");
    await quiet.send("s", "stop");
    assert.deepEqual(quiet.lines, []);
});

test("a run that ends stops the warm of its last tool call", async () => {
    const r = rig();

    await r.send("a", "toolUse");
    await r.send("b", "toolUse");
    r.keeper.runEnded(1);
    assert.equal(r.timers.length, 1);
    r.keeper.runEnded(2);
    assert.equal(r.timers.length, 0);
});

test("a run that ended before the conversation lookup came back stops the warm", async () => {
    const r = rig();

    r.endRun(3);
    await r.send("s", "toolUse");
    assert.equal(r.timers.length, 0);
});

test("turned off: no warm starts, and a pending one is dropped when it fires", async () => {
    const off = rig({ enabled: false });

    await off.send("s", "toolUse");
    assert.equal(off.timers.length, 0);

    const r = rig();

    await r.send("s", "toolUse");
    r.setOn(false);
    await r.advance();
    assert.equal(r.calls.length, 1, "only the real request");
    assert.equal(r.timers.length, 0);
});

test("a request that does not use the cache, or has no session id, is never warmed and leaves a pending warm alone", async () => {
    const r = rig();

    await r.send(undefined, "toolUse");
    assert.equal(r.timers.length, 0);
    await r.send("s", "toolUse");
    await r.send("s", "stop", "none");
    assert.equal(r.timers.length, 1);
});

test("a timer that fires long after its due time sends nothing", async () => {
    const r = rig();

    await r.send("s", "toolUse");
    const timer = r.timers[0]!;

    r.setNow(timer.at + 120_000);
    r.timers.splice(0, 1);
    timer.fn();
    await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal(r.calls.length, 1, "only the real request");
});

test("a warm whose payload differs from the cached request is not sent, and warming stops", async () => {
    const r = rig();

    await r.send("s", "toolUse");
    r.shapeWith((payload) => ({ ...payload, system: "changed" }));
    await r.advance();
    assert.equal(r.keeper.status().warms, 0);
    assert.equal(r.timers.length, 0);
});

test("a warm that ends in an error stops warming, its usage still counted", async () => {
    const r = rig();

    await r.send("s", "toolUse");
    r.failWarm();
    await r.advance();
    assert.equal(r.timers.length, 0);
    assert.equal(r.keeper.status().warms, 1);
});

test("close cancels every pending warm, and a request after it starts none", async () => {
    const r = rig();

    await r.send("a", "toolUse");
    await r.send("b", "toolUse");
    assert.equal(r.timers.length, 2);
    await r.keeper.close();
    assert.equal(r.timers.length, 0);
    await r.send("s", "toolUse");
    assert.equal(r.timers.length, 0);
});
