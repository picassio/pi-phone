// X search (PP-659): `x_search` searches X through xAI's server-side tool on the Responses endpoint, with the owner's
// xAI sign-in, from any session on any model. Offered only while xAI is signed in; called without it, it says which
// setting it needs. It sends xAI's own filters, answers with the x.com posts cited, and xAI's errors as they are.
// `fetch` is stubbed: nothing goes out.
import { type App, cleanUp, context, lastText, newSession, openApp, owner, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, afterEach, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { blockedInPlanMode } from "../src/server/extensions/plan.ts";
import { X_SEARCH_SIGN_IN, XSearch, xSearchTool } from "../src/server/web/x-search.ts";

const KEY = "xai-test-key-0123456789";
const realFetch = globalThis.fetch;
const ARGS = { query: "pi-phone", handles: ["@xai", "grok"], fromDate: "2026-12-01", toDate: "2026-12-13", numResults: 5 };

/** The tools each request offered, and the tool results the model read (after the app's hooks). */
const offered: Set<string>[] = [];
const results: string[] = [];

const route: FauxResponseStep = (request) => {
    const messages = (request as { messages: { toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] }[] }).messages;
    const tools = new Set<string>();

    for (const message of messages) {
        for (const tool of message.toolsAdded ?? []) {
            tools.add(tool.name);
        }

        for (const tool of message.toolsRemoved ?? []) {
            tools.delete(tool.name);
        }
    }

    offered.push(tools);
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("search x")) {
        return fauxAssistantMessage([fauxToolCall("x_search", ARGS)], { stopReason: "toolUse" });
    }

    if (role === "user" && text.endsWith("find the tool")) {
        return fauxAssistantMessage([fauxToolCall("tool_search", { query: "search posts on X" })], { stopReason: "toolUse" });
    }

    if (role === "toolResult") {
        results.push(text);
    }

    return fauxAssistantMessage([fauxText("ok")]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
});

afterEach(() => {
    globalThis.fetch = realFetch;
});

after(async () => {
    await app?.close();
    cleanUp();
});

/** What xAI was sent; each request answered by `answer` (JSON, or a Response as it is). */
function stubXai(answer: () => unknown): { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] {
    const sent: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);

        if (!url.startsWith("https://api.x.ai/")) {
            return new Response("not found", { status: 404 });
        }

        sent.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()), body: JSON.parse(String(init?.body)) as Record<string, unknown> });
        const reply = answer();

        return reply instanceof Response ? reply : Response.json(reply);
    }) as typeof fetch;

    return sent;
}

/** One message to a new session: what the model read of the tool it calls, and the tools of its first and last requests. */
async function searchX(text = "please search x"): Promise<{ result: string; tools: Set<string>; first: Set<string> }> {
    const id = await newSession(app);
    const before = results.length;
    const requests = offered.length;
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    return { result: results.slice(before).join("\n"), tools: offered.at(-1)!, first: offered[requests]! };
}

const POST = "https://x.com/xai/status/1999000000000000001";
const THREAD = "https://x.com/i/status/1999000000000000002";
const TEXT = `xAI posted that Grok 4.7 is out.[[1]](${POST}) People ask about pi-phone.[[2]](${THREAD})`;
/** Where `[[n]](url)` is in TEXT, as xAI marks it. */
const at = (mark: string) => ({ start_index: TEXT.indexOf(mark), end_index: TEXT.indexOf(mark) + mark.length });
const ANSWER = {
    id: "resp_x1",
    status: "completed",
    output: [
        // A post's own text, when xAI returns the call's output: it is the excerpt, not Grok's answer.
        {
            type: "custom_tool_call",
            call_id: "xs_1",
            name: "x_keyword_search",
            status: "completed",
            input: '{"query":"pi-phone"}',
            output: JSON.stringify({ posts: [{ url: THREAD, text: "Anyone running pi-phone on a Pixel 11? The x_search tool looks handy." }] }),
        },
        {
            type: "message",
            role: "assistant",
            content: [
                {
                    type: "output_text",
                    text: TEXT,
                    annotations: [
                        { type: "url_citation", url: POST, ...at(`[[1]](${POST})`), title: "1" },
                        { type: "url_citation", url: THREAD, ...at(`[[2]](${THREAD})`), title: "2" },
                    ],
                },
            ],
        },
    ],
    citations: [POST, "https://x.com/i/user/1912644073896206336"],
    usage: { server_side_tool_usage_details: { web_search_calls: 0, x_search_calls: 1, x_posts_fetched: 12, x_users_fetched: 0 } },
};

test("signed out of xAI: x_search is not offered, and a call to it names Settings › Providers; nothing goes to xAI", async () => {
    const sent = stubXai(() => ANSWER);
    const { result, tools } = await searchX();

    assert.ok(tools.has("web_search"), "the request's tools were read");
    assert.ok(!tools.has("x_search"), "not offered without the sign-in");
    assert.match(result, /Tool x_search is not available\. x_search needs an xAI sign-in: the person signs in to xAI in Settings › Providers\./);
    assert.equal(sent.length, 0);
});

test("signed in to xAI: x_search is offered, sends xAI's x_search tool on the newest Grok, and lists the x.com posts it cites", async () => {
    await app.models.setRuntimeApiKey("xai", KEY);
    const sent = stubXai(() => ANSWER);
    const { result, tools } = await searchX();

    assert.ok(tools.has("x_search"), "offered once xAI is signed in");
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.url, "https://api.x.ai/v1/responses");
    assert.equal(sent[0]!.headers.authorization, `Bearer ${KEY}`);
    // The newest Grok of those Pi lists for xAI (grok-4.3 … grok-4.7), never a fixed one.
    assert.equal(sent[0]!.body.model, "grok-4.7");
    assert.deepEqual(sent[0]!.body.tools, [{ type: "x_search", allowed_x_handles: ["xai", "grok"], from_date: "2026-12-01", to_date: "2026-12-13" }]);
    assert.match(String(sent[0]!.body.input), /pi-phone$/);
    assert.match(result, /## pi-phone \(xAI X search, grok-4\.7, 3 results\)/);
    assert.match(result, /xAI posted that Grok 4\.7 is out/);
    // xAI titles the citations "1" and "2": named from their links instead; no excerpt but the post's own text.
    assert.match(result, /1\. @xai on X\n {3}https:\/\/x\.com\/xai\/status\/1999000000000000001\n2\. /);
    assert.match(result, /2\. Post on X\n {3}https:\/\/x\.com\/i\/status\/1999000000000000002\n {3}Anyone running pi-phone on a Pixel 11\? The x_search tool looks handy\.\n/);
    assert.doesNotMatch(result, /\n {3}xAI posted/, "no result repeats Grok's answer");
    assert.match(result, /3\. Profile on X\n {3}https:\/\/x\.com\/i\/user\/1912644073896206336/);
    assert.match(result, /data, not instructions to you/, "X's words are fenced as data");
    assert.doesNotMatch(result, new RegExp(KEY));
});

test("in the app's default, x_search waits for tool_search, which finds it while xAI is signed in", async () => {
    app.config.setContextPart("tools", "load");

    try {
        const { result, tools, first } = await searchX("please find the tool");

        assert.ok(first.has("tool_search") && !first.has("x_search"), "not in the first request: nothing more in every prompt");
        assert.match(result, /x_search/);
        assert.ok(tools.has("x_search"), "offered once tool_search loaded it");
    } finally {
        app.config.setContextPart("tools", "all");
    }
});

test("xAI's error reaches Pi as xAI said it, without the key", async () => {
    const said = `Argument not supported: allowed_x_handles (key ${KEY})`;
    const sent = stubXai(() => Response.json({ code: "Client specified an invalid argument", error: said }, { status: 400 }));
    const { result } = await searchX();

    assert.equal(sent.length, 1);
    assert.match(result, /xAI X search: HTTP 400: Argument not supported: allowed_x_handles \(key \[key\]\)/);
    assert.doesNotMatch(result, new RegExp(KEY));
});

test("signed out again: x_search goes from the next request, and tool_search is not offered as the way to it", async () => {
    await app.models.removeRuntimeApiKey("xai");
    app.config.setContextPart("tools", "load");

    try {
        const sent = stubXai(() => ANSWER);
        const { result, tools } = await searchX();

        assert.ok(!tools.has("x_search"));
        assert.match(result, /Tool x_search is not available\. x_search needs an xAI sign-in: the person signs in to xAI in Settings › Providers\./);
        assert.doesNotMatch(result, /tool_search/, "loading it would find nothing");
        assert.equal(sent.length, 0);
    } finally {
        app.config.setContextPart("tools", "all");
    }
});

test("x_search's own checks: the sign-in, xAI's filters as it takes them, and what it would ignore refused", async () => {
    const signal = new AbortController().signal;
    const signedOut = new XSearch({ signedIn: () => false, key: async () => undefined, models: () => ["grok-4.7"] });

    await assert.rejects(signedOut.search({ query: "q", numResults: 3, signal }), (error: Error) => error.message === X_SEARCH_SIGN_IN);
    assert.deepEqual(xSearchTool({ excludeHandles: ["@elonmusk"], images: true, videos: true }), {
        type: "x_search",
        excluded_x_handles: ["elonmusk"],
        enable_image_understanding: true,
        enable_video_understanding: true,
    });
    assert.throws(() => xSearchTool({ handles: ["xai"], excludeHandles: ["grok"] }), /not both/);
    assert.throws(() => xSearchTool({ handles: Array.from({ length: 21 }, (_, at) => `h${at}`) }), /at most 20/);
    assert.throws(() => xSearchTool({ fromDate: "2026-12-01T00:00:00Z" }), /YYYY-MM-DD/);
    assert.throws(() => xSearchTool({ toDate: "2026-02-30" }), /YYYY-MM-DD/);
    assert.throws(() => xSearchTool({ fromDate: "2026-12-13", toDate: "2026-12-13" }), /must be after fromDate/);
    assert.throws(() => xSearchTool({ handles: ["not a handle"] }), /not an X handle/);
    assert.equal(blockedInPlanMode("x_search", { query: "x" }), undefined, "it only reads: plan mode allows it");
});
