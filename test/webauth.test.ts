// Web account providers (PP-632): Gemini's answer read from a fixture as it streams (no network), its sign-in from fake
// cookies, the chat as one prompt with tool calls read back from text, the request run in a fake tab (a vm with a fake
// fetch) and aborted there, and the loopback server: its token, streaming in OpenAI's shape, its statuses, one request
// at a time, the rest after a 429 and the daily count.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import vm from "node:vm";
import { geminiAuth } from "../src/server/webauth/auth-check.ts";
import { SignInEngine } from "../src/server/webauth/login.ts";
import type { SiteTab } from "../src/server/webauth/profiles.ts";
import { promptOf, ToolCallReader } from "../src/server/webauth/prompt.ts";
import { GeminiSite, GeminiStream, requestBody, streamUrl, tokensOf } from "../src/server/webauth/providers/gemini.ts";
import { type Backend, LoopbackServer } from "../src/server/webauth/server.ts";
import { type ChatEvent, type ChatTool, WebAuthError } from "../src/server/webauth/types.ts";
import { BACKOFF_FIRST_MS, WebAuthUsage } from "../src/server/webauth/usage.ts";
import type { BrowserEngine } from "../src/server/browser/pi-browser.ts";

const FIXTURE = readFileSync(join(import.meta.dirname, "fixtures", "webauth", "gemini-stream.txt"), "utf8");
const LIMIT_FIXTURE = readFileSync(join(import.meta.dirname, "fixtures", "webauth", "gemini-limit.txt"), "utf8");
const ANSWER = 'Xin chào! Đây là câu trả lời từ Gemini.\n\nDòng hai có "ngoặc" và <thẻ>.';
const TOOLS: ChatTool[] = [{ type: "function", function: { name: "read", description: "Read a file. More words.", parameters: { type: "object", properties: { path: { type: "string" } } } } }];

/** A StreamGenerate frame with `text` as the candidate's whole text so far, as Gemini sends it (`rt=c`). */
function frame(text: string): string {
    const inner = [null, ["c_1", "r_1"], null, null, [["rc_1", [text]]]];
    const line = JSON.stringify([["wrb.fr", null, JSON.stringify(inner)]]);

    return `${line.length}\n${line}\n`;
}

test("Gemini's stream is read as it comes, cut anywhere: each frame's whole text, the last one wins", () => {
    for (const size of [1, 7, 64, 1000, FIXTURE.length]) {
        const stream = new GeminiStream();
        const seen: string[] = [];

        for (let at = 0; at < FIXTURE.length; at += size) {
            seen.push(stream.push(FIXTURE.slice(at, at + size)));
        }

        assert.equal(stream.end(), ANSWER, `chunks of ${size}`);
        // It grows as frames come: text before the end, and never shorter than before.
        assert.ok(size > 300 || seen.some((text) => text !== "" && text.length < ANSWER.length), `chunks of ${size}: text before the end`);
        assert.ok(seen.every((text, n) => n === 0 || text.length >= seen[n - 1]!.length));
        assert.equal(stream.error, undefined);
    }
});

test("Gemini's error frame gives its code (1037: its usage limit) and no text", () => {
    const stream = new GeminiStream();

    stream.push(LIMIT_FIXTURE);
    assert.equal(stream.end(), "");
    assert.equal(stream.error, 1037);
});

test("the page's tokens come from its scripts' text; the request's address keeps the account; the body is a new chat", () => {
    const scripts = 'window.WIZ_global_data = {"cfb2h":"boq_assistant-bard-web-server_20261201.05_p0","SNlM0e":"AKlEn5ABC:1765300000000","qwAQke":"x"};';

    assert.deepEqual(tokensOf(scripts), { at: "AKlEn5ABC:1765300000000", bl: "boq_assistant-bard-web-server_20261201.05_p0" });
    assert.deepEqual(tokensOf("<html>signed out</html>"), { at: undefined, bl: undefined });
    assert.equal(
        streamUrl("https://gemini.google.com/u/1/app?hl=en", "boq_x", 12345),
        "https://gemini.google.com/u/1/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=boq_x&_hl=en&_reqid=12345&rt=c",
    );
    assert.match(streamUrl("https://gemini.google.com/app", "boq_x", 1), /^https:\/\/gemini\.google\.com\/_\/BardChatUi\//);

    const body = new URLSearchParams(requestBody("hello", "AT:1"));
    const outer = JSON.parse(body.get("f.req")!) as [null, string];

    assert.equal(body.get("at"), "AT:1");
    assert.deepEqual(JSON.parse(outer[1])[0], ["hello"]);
});

test("sign-in from the cookies and the page's token: signed in, never signed in, expired, page signed out", () => {
    const now = Date.parse("2026-12-10T00:00:00Z");
    const session = { name: "__Secure-1PSID", domain: ".google.com", expires: now / 1000 + 86_400 };

    assert.deepEqual(geminiAuth({ cookies: [session], at: "AT", now }), { signedIn: true });
    assert.deepEqual(geminiAuth({ cookies: [{ ...session, expires: -1 }], at: "AT", now }), { signedIn: true });

    const none = geminiAuth({ cookies: [{ name: "NID", domain: ".google.com", expires: -1 }], at: "AT", now });

    assert.equal(none.signedIn, false);
    assert.match(!none.signedIn ? none.why : "", /no __Secure-1PSID/);

    const old = geminiAuth({ cookies: [{ ...session, expires: now / 1000 - 1 }], at: "AT", now });

    assert.match(!old.signedIn ? old.why : "", /expired on 2026-12-09/);

    const page = geminiAuth({ cookies: [session], at: undefined, now });

    assert.match(!page.signedIn ? page.why : "", /SNlM0e/);
    // Another site's cookie of that name is not Google's session.
    assert.equal(geminiAuth({ cookies: [{ ...session, domain: "evil.example" }], at: "AT", now }).signedIn, false);
});

test("the chat is one prompt: system and tools first, turns, tool calls and results in order; one question goes as it is", () => {
    assert.equal(promptOf([{ role: "user", content: "hi" }], []), "hi");

    const prompt = promptOf(
        [
            { role: "system", content: "Be brief." },
            { role: "user", content: [{ type: "text", text: "Read a.txt" }] },
            { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"path":"a.txt"}' } }] },
            { role: "tool", tool_call_id: "c1", content: "file body" },
        ],
        TOOLS,
    );

    assert.match(prompt, /^<system>\nBe brief\.\n\n## Calling tools/);
    assert.match(prompt, /- read: Read a file\.\n {2}arguments \(JSON schema\): \{"type":"object"/);
    assert.ok(prompt.indexOf("<user>\nRead a.txt") < prompt.indexOf('<tool_call>{"name":"read","arguments":{"path":"a.txt"}}</tool_call>'));
    assert.match(prompt, /<tool_result id="c1">\nfile body\n<\/tool_result>$/);
    assert.throws(() => promptOf([{ role: "user", content: [{ type: "image_url", image_url: { url: "data:," } }] }], []), (error: unknown) => error instanceof WebAuthError && error.kind === "request");
});

test("tool calls are read from the text: what comes before streams, a call's start is held back, calls are read at the end", () => {
    const reader = new ToolCallReader(TOOLS);
    const whole = 'Let me look.\n```\n<tool_call>{"name": "read", "arguments": {"path": "a.txt"}}</tool_call>\n```';
    let sent = "";

    for (let at = 1; at <= whole.length; at++) {
        sent += reader.push(whole.slice(0, at));
        assert.ok(!sent.includes("<tool"), `nothing of the call goes out (at ${at}): ${JSON.stringify(sent)}`);
    }

    const end = reader.end();

    assert.equal(sent + end.text, "Let me look.");
    assert.deepEqual(end.calls, [{ name: "read", arguments: { path: "a.txt" } }]);

    // Text without a call goes out whole, the held end too.
    const plain = new ToolCallReader(TOOLS);

    assert.equal(plain.push("a < b <tool"), "a < b");
    assert.equal(plain.push("a < b <toolbox "), " <toolbox");
    assert.deepEqual(plain.end(), { text: " ", calls: [] });
});

test("a tool call that cannot be read is a clear format error, never text", () => {
    const cases: [string, RegExp][] = [
        ["<tool_call>{name: read}</tool_call>", /not JSON/],
        ['<tool_call>{"name": "read", "arguments": {"path": "a"}}', /without ending it/],
        ['<tool_call>{"name": "rm", "arguments": {}}</tool_call>', /does not offer: rm/],
        ['<tool_call>{"arguments": {}}</tool_call>', /without a name/],
        ['<tool_call>{"name": "read", "arguments": [1]}</tool_call>', /not a JSON object/],
    ];

    for (const [text, said] of cases) {
        const reader = new ToolCallReader(TOOLS);

        reader.push(text);
        assert.throws(
            () => reader.end(),
            (error: unknown) => error instanceof WebAuthError && error.kind === "format" && said.test(error.message),
            text,
        );
    }
});

const SCRIPTS = '{"cfb2h":"boq_assistant-bard-web-server_1","SNlM0e":"AT:1"}';
const SIGNED_IN = [{ name: "__Secure-1PSID", domain: ".google.com", expires: -1 }];

/**
 * A tab whose scripts run in a vm with a fake `fetch` (no network): it answers StreamGenerate with `answers` in turn,
 * each a status and the body's chunks (sent one at a time, `gapMs` apart), and notes the requests and their aborts.
 */
function fakeTab(answers: { status: number; chunks: string[]; gapMs?: number }[], { scripts = SCRIPTS, cookies = SIGNED_IN } = {}) {
    const seen = { requests: [] as { url: string; body: string }[], aborted: 0, loads: [] as string[] };
    let url = "about:blank";
    const fetch = async (address: string, init: { body: string; signal: AbortSignal }) => {
        seen.requests.push({ url: address, body: init.body });

        const answer = answers.shift() ?? { status: 500, chunks: ["none left"] };
        const body = new ReadableStream<Uint8Array>({
            async start(controller) {
                init.signal.addEventListener("abort", () => {
                    seen.aborted++;
                    controller.error(new DOMException("The operation was aborted.", "AbortError"));
                });

                for (const chunk of answer.chunks) {
                    if (init.signal.aborted) {
                        return;
                    }

                    controller.enqueue(new TextEncoder().encode(chunk));
                    await new Promise((resolve) => setTimeout(resolve, answer.gapMs ?? 5));
                }

                if (!init.signal.aborted) {
                    controller.close();
                }
            },
        });

        return new Response(body, { status: answer.status });
    };
    const context = vm.createContext({ fetch, AbortController, TextDecoder, document: { scripts: [{ textContent: scripts }] } });
    const tab: SiteTab = {
        url: async () => url,
        navigate: async (to) => {
            url = to;
            seen.loads.push(to);
        },
        evaluate: async <T>(expression: string) => {
            const value: unknown = await vm.runInContext(expression, context);

            return (value === undefined ? undefined : JSON.parse(JSON.stringify(value))) as T;
        },
        cookies: async () => cookies,
    };

    return { tab, seen };
}

async function collect(events: AsyncGenerator<ChatEvent>): Promise<ChatEvent[]> {
    const all: ChatEvent[] = [];

    for await (const event of events) {
        all.push(event);
    }

    return all;
}

test("Gemini's chat runs in the tab: the page's tokens, the request, the text as it streams", async () => {
    const chunks = FIXTURE.match(/[\s\S]{1,80}/g)!;
    const { tab, seen } = fakeTab([{ status: 200, chunks }]);
    const site = new GeminiSite(async () => tab);
    const events = await collect(site.chat([{ role: "user", content: "hi" }], { tools: [], signal: new AbortController().signal }));
    const text = events.map((event) => (event.type === "text" ? event.text : "")).join("");

    assert.equal(text, ANSWER);
    assert.ok(events.length > 2, `streamed in parts: ${events.length}`);
    assert.deepEqual(seen.loads, ["https://gemini.google.com/app?hl=en"]);
    assert.match(seen.requests[0]!.url, /StreamGenerate\?bl=boq_assistant-bard-web-server_1&_hl=en&_reqid=\d+&rt=c$/);
    assert.equal(new URLSearchParams(seen.requests[0]!.body).get("at"), "AT:1");
});

test("Gemini's tool calls come back as calls, after the text before them", async () => {
    const said = 'I will read it.\n<tool_call>{"name": "read", "arguments": {"path": "a.txt"}}</tool_call>';
    const { tab } = fakeTab([{ status: 200, chunks: [")]}'\n\n", frame("I will"), frame(said)] }]);
    const events = await collect(new GeminiSite(async () => tab).chat([{ role: "user", content: "read a.txt" }], { tools: TOOLS, signal: new AbortController().signal }));

    assert.equal(events.filter((event) => event.type === "text").map((event) => (event.type === "text" ? event.text : "")).join(""), "I will read it.");
    assert.deepEqual(events.at(-1), { type: "tools", calls: [{ name: "read", arguments: { path: "a.txt" } }] });
});

test("stopping midway aborts the request in the tab, not only the generator", async () => {
    const chunks = [")]}'\n\n", frame("one"), frame("one two"), ...Array.from({ length: 40 }, (_, n) => frame(`one two ${n}`))];
    const { tab, seen } = fakeTab([{ status: 200, chunks, gapMs: 50 }]);
    const stop = new AbortController();
    const chat = new GeminiSite(async () => tab).chat([{ role: "user", content: "long" }], { tools: [], signal: stop.signal });
    const first = await chat.next();

    assert.equal(first.done, false);
    stop.abort(new Error("stopped"));

    let failed: unknown;

    try {
        for (;;) {
            if ((await chat.next()).done) {
                break;
            }
        }
    } catch (error) {
        failed = error;
    }

    assert.match(failed instanceof Error ? failed.message : String(failed), /stopped/, "the chat ends with the abort, not as done");
    assert.equal(seen.aborted, 1, "the tab's fetch was aborted");
});

test("Gemini's answers: 400 loads the page again once; 401 is sign in again; 429 and code 1037 are limits; signed out never sends", async () => {
    const ok = { status: 200, chunks: [FIXTURE] };
    const stale = fakeTab([{ status: 400, chunks: ["bad at"] }, ok]);
    const text = (await collect(new GeminiSite(async () => stale.tab).chat([{ role: "user", content: "hi" }], { tools: [], signal: new AbortController().signal })))
        .map((event) => (event.type === "text" ? event.text : ""))
        .join("");

    assert.equal(text, ANSWER);
    assert.equal(stale.seen.requests.length, 2);
    assert.equal(stale.seen.loads.length, 2, "the page was loaded again before the second try");

    const kinds = async (answers: { status: number; chunks: string[] }[], options = {}) => {
        const { tab, seen } = fakeTab(answers, options);

        try {
            await collect(new GeminiSite(async () => tab).chat([{ role: "user", content: "hi" }], { tools: [], signal: new AbortController().signal }));
        } catch (error) {
            return { kind: error instanceof WebAuthError ? error.kind : String(error), message: (error as Error).message, sent: seen.requests.length };
        }

        return { kind: "none", message: "", sent: seen.requests.length };
    };

    assert.equal((await kinds([{ status: 401, chunks: [""] }])).kind, "signin");
    assert.equal((await kinds([{ status: 429, chunks: [""] }])).kind, "limit");
    assert.equal((await kinds([{ status: 500, chunks: ["oops"] }])).kind, "model");

    const limit = await kinds([{ status: 200, chunks: [LIMIT_FIXTURE] }]);

    assert.equal(limit.kind, "limit");
    assert.match(limit.message, /1037/);

    const expired = await kinds([ok], { cookies: [] });

    assert.equal(expired.kind, "signin");
    assert.equal(expired.sent, 0, "nothing is sent signed out");
    assert.equal((await kinds([ok], { scripts: "<html>Sign in</html>" })).kind, "signin");
});

/** A backend whose chat plays `script` (events, or an error to throw), and notes the signals it got. */
function fakeBackend(script: (signal: AbortSignal) => AsyncGenerator<ChatEvent>): Backend & { signals: AbortSignal[] } {
    const signals: AbortSignal[] = [];

    return {
        signals,
        models: () => [{ id: "gemini", owner: "webauth-gemini" }],
        chat: (_model, _messages, options) => {
            signals.push(options.signal);

            return script(options.signal);
        },
    };
}

function call(port: number, path: string, { token, body, host }: { token?: string; body?: unknown; host?: string } = {}): Promise<{ status: number; text: string; headers: http.IncomingHttpHeaders }> {
    return new Promise((resolve, reject) => {
        const request = http.request(
            {
                host: "127.0.0.1",
                port,
                path,
                method: body === undefined ? "GET" : "POST",
                headers: { host: host ?? `127.0.0.1:${port}`, ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), "content-type": "application/json" },
            },
            (response) => {
                let text = "";

                response.on("data", (chunk: Buffer) => (text += chunk.toString()));
                response.on("end", () => resolve({ status: response.statusCode ?? 0, text, headers: response.headers }));
            },
        );

        request.on("error", reject);
        request.end(body === undefined ? undefined : JSON.stringify(body));
    });
}

const chatBody = { model: "gemini", stream: true, messages: [{ role: "user", content: "hi" }] };

test("the loopback server: 127.0.0.1 only, its token of this start, its models", async () => {
    const one = new LoopbackServer(fakeBackend(async function* () {}));
    const two = new LoopbackServer(fakeBackend(async function* () {}));

    await one.start();
    await two.start();

    try {
        assert.notEqual(one.token, two.token, "a token per start");
        assert.ok(one.token.length >= 40);
        assert.match(one.baseUrl, /^http:\/\/127\.0\.0\.1:\d+\/v1$/);
        assert.equal((await call(one.port, "/v1/models")).status, 401);
        assert.equal((await call(one.port, "/v1/models", { token: two.token })).status, 401);
        assert.equal((await call(one.port, "/v1/models", { token: one.token, host: "evil.example" })).status, 403);

        const models = await call(one.port, "/v1/models", { token: one.token });

        assert.equal(models.status, 200);
        assert.deepEqual(
            (JSON.parse(models.text) as { data: { id: string; owned_by: string }[] }).data.map((model) => [model.id, model.owned_by]),
            [["gemini", "webauth-gemini"]],
        );
        assert.equal((await call(one.port, "/v1/chat/completions", { token: one.token, body: { ...chatBody, stream: false } })).status, 400);
    } finally {
        await one.stop();
        await two.stop();
    }
});

test("the loopback server streams OpenAI's chunks: role, text, tool calls, then [DONE]", async () => {
    const server = new LoopbackServer(
        fakeBackend(async function* () {
            yield { type: "text", text: "Hel" };
            yield { type: "text", text: "lo" };
            yield { type: "tools", calls: [{ name: "read", arguments: { path: "a.txt" } }] };
        }),
    );

    await server.start();

    try {
        const answer = await call(server.port, "/v1/chat/completions", { token: server.token, body: chatBody });

        assert.equal(answer.status, 200);
        assert.equal(answer.headers["content-type"], "text/event-stream");

        const events = answer.text.split("\n\n").filter((each) => each !== "");

        assert.equal(events.at(-1), "data: [DONE]");

        const chunks = events.slice(0, -1).map((each) => JSON.parse(each.slice("data: ".length)) as { object: string; choices: { delta: Record<string, unknown>; finish_reason: string | null }[] });

        assert.ok(chunks.every((chunk) => chunk.object === "chat.completion.chunk"));
        assert.equal(chunks[0]!.choices[0]!.delta.role, "assistant");
        assert.equal(chunks.map((chunk) => chunk.choices[0]!.delta.content ?? "").join(""), "Hello");

        const calls = chunks.find((chunk) => chunk.choices[0]!.delta.tool_calls !== undefined)!.choices[0]!.delta.tool_calls as { function: { name: string; arguments: string } }[];

        assert.deepEqual(calls.map((each) => [each.function.name, JSON.parse(each.function.arguments)]), [["read", { path: "a.txt" }]]);
        assert.equal(chunks.at(-1)!.choices[0]!.finish_reason, "tool_calls");
    } finally {
        await server.stop();
    }
});

test("the loopback server's errors: sign in again (401) differs from the model's (502); a limit says when; after the start, an error event", async () => {
    const thrower = (error: Error) =>
        new LoopbackServer(
            fakeBackend(async function* () {
                throw error;
            }),
        );
    const statuses: [Error, number, string][] = [
        [new WebAuthError("signin", "Sign in to Gemini again."), 401, "webauth_signin"],
        [new WebAuthError("model", "Gemini answered 500"), 502, "webauth_model"],
        [new WebAuthError("limit", "rests", 60), 429, "webauth_limit"],
        [new WebAuthError("format", "not JSON"), 502, "webauth_format"],
    ];

    for (const [error, status, type] of statuses) {
        const server = thrower(error);

        await server.start();

        try {
            const answer = await call(server.port, "/v1/chat/completions", { token: server.token, body: chatBody });

            assert.equal(answer.status, status, error.message);
            assert.equal((JSON.parse(answer.text) as { error: { type: string; message: string } }).error.type, type);
            assert.equal((JSON.parse(answer.text) as { error: { message: string } }).error.message, error.message);

            if (status === 429) {
                assert.equal(answer.headers["retry-after"], "60");
            }
        } finally {
            await server.stop();
        }
    }

    const late = new LoopbackServer(
        fakeBackend(async function* () {
            yield { type: "text", text: "partial" };
            throw new WebAuthError("format", "The model wrote a tool call that is not JSON: {x");
        }),
    );

    await late.start();

    try {
        const answer = await call(late.port, "/v1/chat/completions", { token: late.token, body: chatBody });

        assert.equal(answer.status, 200);
        assert.match(answer.text, /data: \{"error":\{"message":"The model wrote a tool call that is not JSON: \{x","type":"webauth_format"/);
        assert.doesNotMatch(answer.text, /\[DONE\]/);
    } finally {
        await late.stop();
    }
});

test("the loopback server aborts the backend's request when the client goes, and at its timeout", async () => {
    const backend = fakeBackend(async function* (signal) {
        yield { type: "text", text: "start" };
        await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
    });
    const server = new LoopbackServer(backend, { timeoutMs: 60_000 });

    await server.start();

    try {
        await new Promise<void>((resolve, reject) => {
            const request = http.request(
                { host: "127.0.0.1", port: server.port, path: "/v1/chat/completions", method: "POST", headers: { authorization: `Bearer ${server.token}`, "content-type": "application/json" } },
                (response) => {
                    response.once("data", () => {
                        request.destroy();
                        resolve();
                    });
                },
            );

            request.on("error", () => {});
            request.end(JSON.stringify(chatBody), () => {});
            setTimeout(() => reject(new Error("no answer")), 5000);
        });

        for (let n = 0; n < 50 && !backend.signals[0]!.aborted; n++) {
            await new Promise((resolve) => setTimeout(resolve, 20));
        }

        assert.equal(backend.signals[0]!.aborted, true, "the client went: aborted");
    } finally {
        await server.stop();
    }

    const slow = fakeBackend(async function* (signal) {
        await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    });
    const timed = new LoopbackServer(slow, { timeoutMs: 100 });

    await timed.start();

    try {
        const answer = await call(timed.port, "/v1/chat/completions", { token: timed.token, body: chatBody });

        assert.equal(answer.status, 504);
        assert.match(answer.text, /did not answer within 0 seconds|did not answer within/);
        assert.equal(slow.signals[0]!.aborted, true);
    } finally {
        await timed.stop();
    }
});

test("one request at a time per account; a 429 rests the account, doubling; the day's count is kept and limited", async () => {
    const dir = mkdtempSync(join(tmpdir(), "webauth-usage-"));
    let now = Date.parse("2026-12-10T10:00:00");
    let limit = 3;

    try {
        const usage = new WebAuthUsage({ file: join(dir, "usage.json"), now: () => now, limit: () => limit });
        const order: string[] = [];
        const run = async (name: string, ms: number) => {
            const release = await usage.acquire("gemini", new AbortController().signal);

            order.push(`${name} start`);
            await new Promise((resolve) => setTimeout(resolve, ms));
            order.push(`${name} end`);
            release();
        };

        await Promise.all([run("a", 40), run("b", 1)]);
        assert.deepEqual(order, ["a start", "a end", "b start", "b end"]);
        assert.equal(usage.today("gemini"), 2);

        // A request waiting in the queue leaves it when aborted.
        const held = await usage.acquire("gemini", new AbortController().signal);
        const stop = new AbortController();
        const waiting = usage.acquire("gemini", stop.signal);

        stop.abort(new Error("gone"));
        await assert.rejects(waiting, /gone/);
        held();
        assert.equal(usage.today("gemini"), 3, "the aborted one was not counted");

        // The daily limit, kept across a restart, reset the next day.
        const again = new WebAuthUsage({ file: join(dir, "usage.json"), now: () => now, limit: () => limit });

        assert.equal(again.today("gemini"), 3);
        await assert.rejects(again.acquire("gemini", new AbortController().signal), (error: unknown) => error instanceof WebAuthError && error.kind === "limit" && /daily limit \(3/.test(error.message));
        now += 24 * 3_600_000;
        assert.equal(again.today("gemini"), 0);
        limit = 100;

        // 429: a rest, twice as long the next time, ended by an answer that works.
        assert.equal(again.limited("gemini"), BACKOFF_FIRST_MS);
        await assert.rejects(again.acquire("gemini", new AbortController().signal), (error: unknown) => error instanceof WebAuthError && error.kind === "limit" && error.retryAfter === 60);
        now += BACKOFF_FIRST_MS;
        (await again.acquire("gemini", new AbortController().signal))();
        assert.equal(again.limited("gemini"), 2 * BACKOFF_FIRST_MS);
        again.worked("gemini");
        assert.equal(again.resting("gemini"), 0);
        assert.equal(again.limited("gemini"), BACKOFF_FIRST_MS);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test("a sign-in's view of the site's browser has only its own tabs: never the work tab", async () => {
    const tabs = ["work"];
    const marked: [string, boolean][] = [];
    const engine = {
        label: "Chrome",
        popups: true,
        asksWindows: false,
        local: true,
        actAsPhone: true,
        reopensToResize: false,
        watchWindows: () => () => {},
        tabs: async () => [...tabs],
        newTab: async () => {
            tabs.push("login");

            return "login";
        },
        closeTab: async (id: string) => {
            tabs.splice(tabs.indexOf(id), 1);
        },
        close: async () => {
            throw new Error("the engine itself is never closed by a sign-in");
        },
    } as unknown as BrowserEngine;
    const view = new SignInEngine(engine, (tab, using) => marked.push([tab, using]));

    assert.deepEqual(await view.tabs(), []);
    assert.equal(await view.newTab(), "login");
    assert.deepEqual(await view.tabs(), ["login"]);
    await view.close();
    assert.deepEqual(tabs, ["work"]);
    assert.deepEqual(marked, [
        ["login", true],
        ["login", false],
    ]);
});
