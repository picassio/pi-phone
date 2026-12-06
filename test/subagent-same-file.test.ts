// Two subagents of one parent that change the same file (PP-600, after pi-pocket 0.33's same-file note): when the
// other is still at work, both records say so (the subagents bar shows it), the parent gets one short report, and the
// one that changed it second a note in its result. One that ended is done with the file: no warning.
import { cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, LiveDoc } from "@earendil-works/pi-durable";
import { SubagentsDoc } from "../src/server/docs.ts";
import { subagentView } from "../src/server/room.ts";

/** A command that prints nothing and never ends by itself. */
const HANG = "exec tail -f /dev/null";
/** Subagents that stay at work after their change. */
const stays = new Set<string>();

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify(request);
    const { role, text: said } = lastText(request as never);
    const text = said.replace(/^\[from: [^\]]+\] /, "");
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    if (subagent !== undefined) {
        const change = /^Change (\S+)\.$/.exec(text);

        if (role === "user" && change !== null) {
            return fauxAssistantMessage([fauxToolCall("write", { path: change[1]!, content: `${subagent} was here\n` })], { stopReason: "toolUse" });
        }

        if (role === "toolResult" && stays.has(subagent) && !all.includes(HANG)) {
            return fauxAssistantMessage([fauxToolCall("bash", { command: HANG })], { stopReason: "toolUse" });
        }

        return fauxAssistantMessage([fauxText(`result of ${subagent}`)]);
    }

    const spawn = /^spawn (\S+) (\S+)$/.exec(text);

    if (spawn !== null) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: spawn[1]!, message: `Change ${spawn[2]!}.` })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? "spawned" : "noted")]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route), join(root, "subagent-same-file"));
    app.config.commandQuietMinutes = 0;
});

after(() => cleanUpAll(() => app?.close()));

async function say(id: ConversationId, text: string): Promise<void> {
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
}

/** A conversation's user messages and tool results, each as text. */
async function heard(id: ConversationId): Promise<string[]> {
    return (await (await app.harness.conversation(id, context))!.context(context)).messages
        .filter((message) => message.role === "user" || message.role === "toolResult")
        .map((message) => (typeof message.content === "string" ? message.content : (message.content as { text?: string }[]).map((part) => part.text ?? "").join("")));
}

const agent = async (id: ConversationId, name: string) => (await app.harness.snapshot(SubagentsDoc, id, context))?.agents[name];

async function hanging(id: ConversationId, name: string): Promise<boolean> {
    const record = await agent(id, name);
    const live = record === undefined ? undefined : await app.harness.snapshot(LiveDoc, record.conversationId, context);

    return live?.tools?.some((tool) => tool.status === "running" && tool.name === "bash") === true;
}

/** A session in a folder of its own. */
async function session(name: string): Promise<ConversationId> {
    const folder = join(root, "same-file", name);

    mkdirSync(folder, { recursive: true });

    return newSession(app, folder);
}

test("a file another subagent at work changed too: both records, one report to the parent, a note to the second", async () => {
    const id = await session("both");

    // Both stay at work: the report alone wakes the parent.
    stays.add("first");
    stays.add("second");
    await say(id, "spawn first src/shared.txt");
    await until(() => hanging(id, "first"), "the first at work after its change");
    await say(id, "spawn second ./src/shared.txt");
    const report = async () => (await heard(id)).filter((each) => each.includes("[subagent second and first both changed src/shared.txt")).length;

    await until(async () => (await report()) === 1, "the parent's report");
    assert.match((await heard(id)).find((each) => each.includes("both changed"))!, /one may undo the other's work\. Tell one to wait, or give parallel edits worktree: true\]/);

    const first = (await agent(id, "first"))!;
    const second = (await agent(id, "second"))!;

    assert.deepEqual({ ...first.overlap, at: 0 }, { file: "src/shared.txt", with: "second", at: 0 });
    assert.deepEqual({ ...second.overlap, at: 0 }, { file: "src/shared.txt", with: "first", at: 0 });
    // The bar shows it.
    assert.deepEqual(subagentView("second", second, false, false).overlap, second.overlap);
    // The second heard of it in its write's result.
    assert.ok(
        (await heard(second.conversationId)).some((each) => /Note: the subagent first, at work beside you, changed this file 1 min ago; the agent you work for was told\./.test(each)),
        "the note in the second's result",
    );
    assert.ok(await hanging(id, "second"), "the second still at work");
    await app.commands.abort(first.conversationId, owner(app));
    await app.commands.abort(second.conversationId, owner(app));
    stays.clear();
});

test("one that ended is done with the file: no warning", async () => {
    const id = await session("ended");

    await say(id, "spawn early notes.txt");
    await until(async () => (await agent(id, "early"))?.answeredAt !== undefined, "the first to end");
    await say(id, "spawn later notes.txt");
    await until(async () => (await agent(id, "later"))?.answeredAt !== undefined, "the second to end");
    assert.equal((await agent(id, "early"))!.overlap, undefined);
    assert.equal((await agent(id, "later"))!.overlap, undefined);
    assert.ok(!(await heard(id)).some((each) => each.includes("both changed")));
});
