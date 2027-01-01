// Compaction keeps the end of long tool results (PP-650, from pi-pocket 0.33.1 #524): Pi Durable's summarizer read only
// the first 2,000 characters of each, so a long log's failure at its end never reached the summary
// (src/server/compaction-tail.ts).
import { cleanUpAll, lastText, newSession, openApp, owner, root, say, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import type { FauxResponseStep, Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxProvider, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";

type App = Awaited<ReturnType<typeof openApp>>;

let app: App | undefined;

after(() => cleanUpAll(() => app?.close()));

const LOG = `${"compiling module ...\n".repeat(400)}FAILED: tests/build.test.ts: ENOSPC no space left on device (the real cause)\n`;
const BASH_TAIL = "exit-tail: make: *** [all] Error 3";

// The module is imported in each unit test, so that on code without it the app's test still runs and fails on its own.
test("a long result keeps its start and its end, more of the end for an error", async () => {
    const { clipMiddle, keepTail } = await import("../src/server/compaction-tail.ts");
    const text = `${"a".repeat(5_000)}${"z".repeat(5_000)}`;
    const ok = keepTail(text, false);
    const error = keepTail(text, true);

    assert.ok(ok.startsWith("a".repeat(1_200)) && ok.endsWith("z".repeat(1_200)), ok.slice(0, 40));
    assert.match(ok, /\[\.\.\. 7600 characters omitted \.\.\.\]/);
    assert.ok(error.endsWith("z".repeat(2_010)) && error.startsWith("a".repeat(990)));
    // A short one stays whole.
    assert.equal(clipMiddle("short", 2_400, 0.5), "short");
});

test("only the long tool results change; a request that is not Pi Durable's fails with why", async () => {
    const { serializeConversation, withTails } = await import("../src/server/compaction-tail.ts");
    const messages = [
        { role: "user", content: "go", timestamp: 1 },
        { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.log" } }], timestamp: 2 },
        { role: "toolResult", toolCallId: "c1", toolName: "read", content: [{ type: "text", text: LOG }], isError: false, timestamp: 3 },
    ] as unknown as Message[];
    const pi = `<conversation>\n${serializeConversation(messages, (text) => (text.length <= 2_000 ? text : `${text.slice(0, 2_000)}\n\n[... ${text.length - 2_000} more characters truncated]`))}\n</conversation>\n\nSummarize.`;
    const ours = withTails(pi, messages);

    assert.ok(!pi.includes("ENOSPC"));
    assert.match(ours, /ENOSPC no space left on device/);
    assert.ok(ours.startsWith("<conversation>\n[User]: go\n\n[Assistant tool calls]: read(path=\"a.log\")\n\n[Tool result]: compiling module"));
    assert.ok(ours.endsWith("\n</conversation>\n\nSummarize."));
    assert.throws(() => withTails(pi.replace("[User]: go", "[User]: went"), messages), /differs from its messages/);
    assert.throws(() => withTails("Summarize this.", messages), /no <conversation> block/);
});

test("a compaction's summary reads the failure at the end of a long tool result, and of a failed command", async () => {
    const requests: string[] = [];
    const path = join(work, "build.log");

    writeFileSync(path, LOG);

    const faux = fauxProvider({ tokensPerSecond: 100_000, models: [{ id: "faux-1", contextWindow: 100_000, maxTokens: 16_384 }] });

    faux.setResponses(
        Array.from({ length: 40 }, (): FauxResponseStep => (context) => {
            const all = context.messages as Message[];

            if (JSON.stringify(all.filter((each) => each.role === "system")).includes("context summarization assistant")) {
                requests.push(lastText(context as never).text);

                return fauxAssistantMessage([fauxText("## Goal\nSummary.")]);
            }

            const { role, text } = lastText(context as never);

            if (role === "toolResult" || !text.includes("run the build")) {
                return fauxAssistantMessage([fauxText("done")]);
            }

            return fauxAssistantMessage(
                [
                    fauxToolCall("read", { path }),
                    fauxToolCall("bash", { command: `head -c 6000 /dev/zero | tr '\\0' x; echo; echo '${BASH_TAIL}'; exit 3` }),
                ],
                { stopReason: "toolUse" },
            );
        }),
    );

    app = await openApp(faux as never, join(root, "compaction-tail"));
    app.settings.applyOverrides({ compaction: { enabled: true, keepRecentTokens: 50 } });

    const id = await newSession(app);

    await say(app, id, "run the build");
    await say(app, id, "and now what");
    await app.commands.compact(id, owner(app), undefined);
    await until(async () => (await app!.transcripts.allEntries(id, true)).some((entry) => entry.kind === "compaction"), "a compaction", 20_000);
    // An earlier compaction may have summarized only "[User]: run the build" (Pi Durable compacts by itself with so few
    // tokens kept; build #604 read that one): the one to read is the summary of the tool results.
    // With Total Recall on (the default, PP-651), each result carries its entry's id: `[Tool result e#12]`.
    await until(() => requests.some((each) => /\[Tool result( e#\d+)?\]: /.test(each)), "a summary of the tool results", 20_000);

    const request = requests.find((each) => /\[Tool result( e#\d+)?\]: /.test(each)) ?? "";

    assert.match(request, /compiling module/);
    assert.match(request, /ENOSPC no space left on device \(the real cause\)/, request.slice(0, 600));
    assert.ok(request.includes(BASH_TAIL), "the failed command's last line");
    assert.match(request, /characters omitted/);
    assert.doesNotMatch(request, /more characters truncated/);
});
