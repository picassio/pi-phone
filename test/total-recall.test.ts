// Total Recall (PP-651, from pi-pocket 0.34.0's #547, #550, #551, #570, #573 by Tanner Middleton): after a compaction,
// Pi searches and reads the session's own history (src/server/total-recall.ts), its summary cites its sources as e#id
// (src/server/compaction-citations.ts, src/server/compaction-tail.ts), and the tools and their section come with the
// first compaction. The upstream cases ported here: citations checked and cut, with citations off none kept, newest
// first with lossless paging, a hit far into its entry says where to read, a small read keeps its footer, a scan that
// stops early says what it did not search (with the exact next call), the per-run limits, resets and forks, and
// withholding another provider's entries when cross-provider recall is off.
import { type App, cleanUpAll, context, lastText, newSession, openApp, owner, recordCost, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep, Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { AgentDoc, AssistantEntry, type ConversationId, ToolResultEntry, UserEntry } from "@earendil-works/pi-durable";
import { indexPace } from "../src/server/session-index.ts";

indexPace.startMs = 0;
indexPace.idleGapMs = 5;
indexPace.busyGapMs = 5;

const PORT_MESSAGE = "Set up staging. The staging port is 48213 and the database is called heron_prod; keep both exactly.";

type Seen = { tools: string[]; sections: string[]; last: { role: string; text: string } };

/** What each of Pi's requests offered and said, and the summarizer's requests. */
const requests: Seen[] = [];
const summaries: string[] = [];

type System = { role: string; sections?: Record<string, string | null>; toolsAdded?: { name: string }[]; toolsRemoved?: { name: string }[] };

/** The tools and sections a request declares, its system messages replayed in order (as test/deferred-tools.test.ts). */
function declared(messages: readonly System[]): { tools: string[]; sections: string[] } {
    const tools = new Set<string>();
    const sections = new Set<string>();

    for (const message of messages.filter((each) => each.role === "system")) {
        for (const tool of message.toolsRemoved ?? []) {
            tools.delete(tool.name);
        }

        for (const tool of message.toolsAdded ?? []) {
            tools.add(tool.name);
        }

        for (const [name, text] of Object.entries(message.sections ?? {})) {
            if (text === null) {
                sections.delete(name);
            } else {
                sections.add(name);
            }
        }
    }

    return { tools: [...tools], sections: [...sections] };
}

const route: FauxResponseStep = (request) => {
    const all = request.messages as unknown as System[];

    if (JSON.stringify(all.filter((each) => each.role === "system")).includes("context summarization assistant")) {
        const text = lastText(request as never).text;
        const port = /\[User e#(\d+)\]: Set up staging/.exec(text)?.[1];

        summaries.push(text);

        // The value is left out; a real source is cited, and an id it was never shown, and one in a code span.
        return fauxAssistantMessage([
            fauxText(`## Goal\n- Set up staging${port === undefined ? "" : ` [src: e#${port}, e#999999]`}\n- Keep the names [src: e#888888]\n\n## Critical Context\n- \`[src: e#777777]\` stays as code`),
        ]);
    }

    const seen: Seen = { ...declared(all), last: lastText(request as never) };

    // A session's requests, not the app's own without tools (a session's title).
    if (seen.tools.length > 0) {
        requests.push(seen);
    }

    const { role, text } = seen.last;

    if (role === "user" && text.includes("Which port")) {
        return fauxAssistantMessage([fauxToolCall("transcript_search", { query: "staging port" })], { stopReason: "toolUse" });
    }

    if (role === "toolResult" && text.includes("found in this session's history")) {
        const id = /e#(\d+) · [^\n]*Set up staging/.exec(text)?.[1];

        return fauxAssistantMessage([fauxToolCall("transcript_read", { entryId: Number(id) })], { stopReason: "toolUse" });
    }

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText(`read: ${text.slice(0, 600)}`)]);
    }

    return fauxAssistantMessage([fauxText(`noted ${"and more words ".repeat(40)}`)]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route, { contextWindow: 1_000_000 }), join(root, "total-recall"), undefined, {}, { tools: "load" });
});

after(() => cleanUpAll(() => app?.close()));

const recall = () => app.totalRecall;
let turns = 0;
/** A call of its own run: the per-run budget is not what a test checks, but where it says so. */
const call = () => ({ turn: `test-${turns++}` });

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });

/** Entries written as a session stores them: a person's message, Pi's answer (on `provider`), a tool's result. */
async function append(id: ConversationId, parts: ({ user: string } | { pi: string; provider?: string } | { tool: string; output: string })[]): Promise<number[]> {
    const ids: number[] = [];

    await app.harness.commit(async (tx) => {
        for (const part of parts) {
            if ("user" in part) {
                ids.push(Number((await tx.appendEntry(UserEntry, id, { model: [user(part.user)] })).id));
            } else if ("pi" in part) {
                const message = { ...fauxAssistantMessage([fauxText(part.pi)]), ...(part.provider === undefined ? {} : { provider: part.provider }) };

                ids.push(Number((await tx.appendEntry(AssistantEntry, id, { model: [message] })).id));
            } else {
                const call = fauxToolCall(part.tool, { command: "run" }, { id: `c-${ids.length}-${Date.now()}` });

                ids.push(Number((await tx.appendEntry(AssistantEntry, id, { model: [fauxAssistantMessage([call], { stopReason: "toolUse" })] })).id));
                ids.push(
                    Number(
                        (
                            await tx.appendEntry(ToolResultEntry, id, {
                                model: [{ role: "toolResult", toolCallId: call.id, toolName: part.tool, content: [{ type: "text", text: part.output }], isError: false, timestamp: Date.now() }],
                                data: { diagnostics: [] },
                            })
                        ).id,
                    ),
                );
            }
        }
    }, context);

    return ids;
}

test("the summary's citations: only sources it was shown or carried, at most 5 a line; code and links stay", async () => {
    const { citedIds, keepCitations, withoutCitations } = await import("../src/server/compaction-citations.ts");
    const text = [
        "## Goal",
        "- Ship it [src: e#1, e#2, e#404]",
        "- Many [src: e#1, e#2, e#3, e#4, e#5, e#6]",
        "- Bare [e#3] and [ref: e#2]",
        "- Nothing known [src: e#405] here.",
        "- A [link](https://example.org) and `[src: e#404]`",
        "```",
        "[src: e#404]",
        "```",
    ].join("\n");
    const kept = keepCitations(text, new Set([1, 2, 3, 4, 5, 6]));

    assert.deepEqual(citedIds(text), [1, 2, 404, 3, 4, 5, 6, 405]);
    assert.match(kept.summary, /- Ship it \[src: e#1, e#2\]\n/);
    assert.match(kept.summary, /- Many \[src: e#1, e#2, e#3, e#4, e#5\]\n/);
    assert.match(kept.summary, /- Bare \[src: e#3\] and \[src: e#2\]\n/);
    assert.match(kept.summary, /- Nothing known here\.\n/);
    assert.match(kept.summary, /`\[src: e#404\]`/);
    assert.match(kept.summary, /```\n\[src: e#404\]\n```/);
    assert.match(kept.summary, /\[link\]\(https:\/\/example\.org\)/);
    // Off: none left outside code.
    assert.equal(withoutCitations(text), text.replace(/ \[src: e#1, e#2, e#404\]| \[src: e#1, e#2, e#3, e#4, e#5, e#6\]| \[e#3\]| \[ref: e#2\]| \[src: e#405\]/g, ""));
});

test("the summarizer's request labels each source with its entry id and asks to cite; off, the earlier summary cites nothing", async () => {
    const { CITATION_RULES, serializeConversation, withTails } = await import("../src/server/compaction-tail.ts");
    const earlier: Message = user("The conversation history before this point was compacted into the following summary:\n\n<summary>\n- Old point [src: e#3]\n</summary>");
    const asked = user("go");
    const messages = [earlier, asked];
    const pi = `<conversation>\n${serializeConversation(messages, (text) => text)}\n</conversation>\n\nSummarize.`;
    const labeled = withTails(pi, messages, { labels: new Map([[asked, 42]]) });

    assert.match(labeled, /\[User\]: The conversation history before this point[^]*Old point \[src: e#3\]/);
    assert.match(labeled, /\[User e#42\]: go/);
    assert.ok(labeled.endsWith(`Summarize.\n\n${CITATION_RULES}`));

    const stripped = withTails(pi, messages, { strip: true });

    assert.match(stripped, /- Old point\n/);
    assert.doesNotMatch(stripped, /e#|Source citations/);
});

test("before a compaction the tools wait for tool_search; after it, Pi finds the value the summary left out and reads the original", async () => {
    app.settings.applyOverrides({ compaction: { enabled: true, keepRecentTokens: 50 } });

    const id = await newSession(app);

    await say(app, id, PORT_MESSAGE);
    await say(app, id, "Now write the deploy script.");
    assert.ok(!requests.at(-1)!.tools.includes("transcript_search"), "not offered before a compaction");
    assert.ok(!requests.at(-1)!.sections.includes("total_recall"), "no section before a compaction");

    await app.commands.compact(id, owner(app), undefined);
    await until(async () => (await app.transcripts.allEntries(id, true)).some((entry) => entry.kind === "compaction"), "a compaction", 20_000);

    const stored = (await app.transcripts.allEntries(id, true)).findLast((entry) => entry.kind === "compaction") as { summary: string };
    const portId = Number(/\[User e#(\d+)\]: Set up staging/.exec(summaries.at(-1) ?? "")?.[1]);

    assert.ok(portId > 0, "the summarizer saw the message with its id");
    assert.match(summaries.at(-1)!, /Source citations:/);
    // The summary cites the real source, not the ids it was never shown; code stays as it was.
    assert.match(stored.summary, new RegExp(`Set up staging \\[src: e#${portId}\\]\\n`));
    assert.match(stored.summary, /- Keep the names\n/);
    assert.match(stored.summary, /`\[src: e#777777\]`/);
    assert.doesNotMatch(stored.summary, /48213/);

    await until(async () => {
        const state = await app.harness.snapshot(AgentDoc, id, context);
        const add = Array.isArray(state?.modelTools) ? state.modelTools : (state?.modelTools?.add ?? []);

        return add.includes("transcript_search") && add.includes("transcript_read");
    }, "the tools offered");

    const from = requests.length;

    await say(app, id, "Which port did we agree on for staging?");

    const after = requests.slice(from);

    assert.ok(after[0]!.tools.includes("transcript_search") && after[0]!.tools.includes("transcript_read"), "offered after the compaction");
    assert.ok(after.some((each) => each.sections.includes("total_recall")), "the section says when to use them");

    const found = after.find((each) => each.last.role === "toolResult" && each.last.text.includes("found in this session's history"))?.last.text ?? "";

    assert.match(found, new RegExp(`e#${portId} · [^\\n]*Set up staging\\. The staging port is 48213`), found);
    assert.match(found, /<session-transcript>/);

    const read = after.at(-1)!.last.text;

    assert.match(read, new RegExp(`\\[e#${portId} · [^\\]]+\\]\\n${PORT_MESSAGE.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), read);
});

test("search: newest first, pages that lose nothing, roles, and no sign of absence from a scan cut short", async () => {
    const id = await newSession(app);

    await say(app, id, "hello");

    const ids = await append(id, [
        { user: "alpha decision one" },
        { pi: "alpha answer" },
        { tool: "bash", output: "alpha output line" },
        { user: "alpha decision two" },
        { user: "alpha decision three" },
    ]);
    const first = await recall().search(id, { query: "alpha", limit: 2 }, call());
    const lines = (text: string) => [...text.matchAll(/^e#(\d+) · /gm)].map((match) => Number(match[1]));

    assert.deepEqual(lines(first), [ids[5]!, ids[4]!], first);

    const next = JSON.parse(/Older matches: transcript_search (.+)$/m.exec(first)![1]!) as { beforeEntryId: number };
    const second = await recall().search(id, { query: "alpha", limit: 2, beforeEntryId: next.beforeEntryId }, call());

    assert.deepEqual(lines(second), [ids[3]!, ids[1]!]);
    assert.deepEqual(lines(await recall().search(id, { query: "alpha", role: "user" }, call())), [ids[5]!, ids[4]!, ids[0]!]);
    assert.deepEqual(lines(await recall().search(id, { query: "alpha output", role: "toolResult" }, call())), [ids[3]!]);
    assert.match(await recall().search(id, { query: "zebrafish" }, call()), /^Nothing found in this session's history/);

    // A scan that reaches its bound: what it did not search, and the exact next call (`</` and all).
    const { RECALL } = await import("../src/server/total-recall.ts");
    const bound = RECALL.scanEntries;

    RECALL.scanEntries = 2;

    try {
        const query = "</relay-message> decision one";
        const cut = await recall().search(id, { query, mode: "substring" }, call());

        assert.match(cut, /Entries before e#\d+ were not searched yet, so this is no sign they do not match/, cut);

        const again = JSON.parse(/go on with transcript_search (.+)\.$/m.exec(cut)![1]!) as { query: string; beforeEntryId: number };

        assert.equal(again.query, query);
        assert.equal(again.beforeEntryId, ids[4]);
    } finally {
        RECALL.scanEntries = bound;
    }

    assert.match(await recall().search(id, { query: "decision one", mode: "substring" }, call()), new RegExp(`^e#${ids[0]} · `, "m"));
});

test("read: a match far into its entry says where to start; a small page keeps its footer and skips nothing", async () => {
    const id = await newSession(app);

    await say(app, id, "hello");

    const long = `${"İ".repeat(1_000)} NEEDLE_AFTER_DOTTED ${"tail words ".repeat(600)}END_OF_IT`;
    const [entry] = await append(id, [{ user: long }]);
    const hit = await recall().search(id, { query: "needle_after_dotted" }, call());
    const offset = Number(/read offset=(\d+)/.exec(hit)?.[1]);

    assert.match(hit, /NEEDLE_AFTER_DOTTED/);
    assert.equal(offset, long.indexOf("NEEDLE") - 200);
    assert.match(await recall().read(id, { entryId: entry!, offset, maxChars: 400 }, call()), /NEEDLE_AFTER_DOTTED/);

    // Page after page at a small maxChars: each ends with its footer, and the pages join into the whole text.
    let at = 0;
    let joined = "";

    for (let page = 0; page < 40 && at < long.length; page++) {
        const text = await recall().read(id, { entryId: entry!, offset: at, maxChars: 800, before: 0, after: 0 }, { turn: `page-${page}` });
        const body = /<session-transcript>\n\[e#\d+ · [^\]]+\]\n([^]*)\n<\/session-transcript>/.exec(text)![1]!;
        const more = /More of e#\d+ \(\d+ characters\): transcript_read (.+)$/m.exec(text);

        joined += body;
        at = more === null ? long.length : (JSON.parse(more[1]!) as { offset: number }).offset;
    }

    assert.equal(joined, long);

    // Too small for its header, some text and the footer: it says what fits, and moves nothing on.
    await assert.rejects(recall().read(id, { entryId: entry!, maxChars: 200, before: 0, after: 0 }, call()), /call again with maxChars \d+ or more/);
});

test("the neighbors give way when the entry then fits whole", async () => {
    const id = await newSession(app);

    await say(app, id, "hello");

    const preamble = `${"fixed instructions ".repeat(180)}THE_MESSAGE_ITSELF`;
    const [, target] = await append(id, [{ user: `before ${"x".repeat(3_000)}` }, { user: preamble }, { user: `after ${"y".repeat(3_000)}` }]);
    const text = await recall().read(id, { entryId: target! }, call());

    assert.match(text, /THE_MESSAGE_ITSELF/);
    assert.doesNotMatch(text, /More of e#/);
});

test("the per-run limits: six calls, then it says to go on without", async () => {
    const id = await newSession(app);

    await say(app, id, "hello");

    for (let each = 0; each < 6; each++) {
        await recall().search(id, { query: "hello" }, { turn: "one-run" });
    }

    await assert.rejects(recall().search(id, { query: "hello" }, { turn: "one-run" }), /had its 6 Total Recall calls/);
});

test("after a New context, what came before stays out; a fork sees its parent's history up to the fork point", async () => {
    const id = await newSession(app);

    await say(app, id, "The old codename is KESTREL.");
    await app.commands.reset(id, owner(app), "fresh start");
    await say(app, id, "The new codename is OSPREY.");
    assert.match(await recall().search(id, { query: "kestrel" }, call()), /^Nothing found/);
    assert.match(await recall().search(id, { query: "osprey" }, call()), /OSPREY/);

    const parent = await newSession(app);

    await say(app, parent, "The parent's value is MAGPIE.");

    const answer = (await app.transcripts.allEntries(parent, true)).findLast((entry) => entry.kind === "assistant")!;
    const { id: fork } = await app.commands.fork(parent, owner(app), { entryId: answer.id });

    await say(app, parent, "Later in the parent: WREN.");
    await say(app, fork, "hello from the fork");
    assert.match(await recall().search(fork, { query: "magpie" }, call()), /MAGPIE/);
    assert.match(await recall().search(fork, { query: "wren" }, call()), /^Nothing found/);
});

test("with cross-provider recall off, entries recorded under another provider are withheld", async () => {
    const id = await newSession(app);

    await say(app, id, "hello");

    const [asked, answered] = await append(id, [{ user: "the other provider saw CORMORANT" }, { pi: "noted CORMORANT", provider: "other" }]);

    await recordCost(app, id, 0, "other/model-x");

    assert.match(await recall().read(id, { entryId: asked! }, call()), /CORMORANT/);
    app.config.crossProviderRecall = false;

    try {
        assert.match(await recall().read(id, { entryId: asked! }, call()), /withheld: recorded while this session ran on other/);
        assert.match(await recall().read(id, { entryId: answered! }, call()), /withheld/);
        assert.match(await recall().search(id, { query: "cormorant" }, call()), /2 withheld/);
        assert.doesNotMatch(await recall().search(id, { query: "cormorant" }, call()), /CORMORANT/);
    } finally {
        app.config.crossProviderRecall = true;
    }
});

test("off, the tools refuse and a compaction's summary cites nothing", async () => {
    await app.setExtensionEnabled(owner(app), "total-recall.ts", false);

    try {
        const id = await newSession(app);

        await say(app, id, PORT_MESSAGE);
        await say(app, id, "and then");
        await assert.rejects(recall().search(id, { query: "port" }, call()), /Total Recall is off/);

        const before = summaries.length;

        await app.commands.compact(id, owner(app), undefined);
        await until(() => summaries.length > before, "a summary request", 20_000);
        await until(async () => (await app.transcripts.allEntries(id, true)).some((entry) => entry.kind === "compaction"), "a compaction", 20_000);

        const stored = (await app.transcripts.allEntries(id, true)).findLast((entry) => entry.kind === "compaction") as { summary: string };

        assert.doesNotMatch(summaries.at(-1)!, /e#\d+\]:|Source citations/);
        assert.doesNotMatch(stored.summary.replace(/`[^`]*`/g, ""), /\[src: e#/);
    } finally {
        await app.setExtensionEnabled(owner(app), "total-recall.ts", true);
    }
});
