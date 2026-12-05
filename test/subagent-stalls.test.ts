// The stall watch of subagents (PP-570, from pi-pocket #329): a subagent at work with no progress past the soft limit
// costs its parent one message, with what it waits on; past the hard limit its stuck call is stopped and it goes on;
// a wait for a person's approval is no stall. status says what a subagent at work does and since when (#320).
import { cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, LiveDoc } from "@earendil-works/pi-durable";
import { SubagentsDoc } from "../src/server/docs.ts";
import { STALL } from "../src/server/stall-facts.ts";

/** A command that prints nothing and never ends by itself. */
const HANG = "exec tail -f /dev/null";
/** How far the app's clock is ahead of the real one. */
let offset = 0;

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify(request);
    const { role, text: said } = lastText(request as never);
    const text = said.replace(/^\[from: [^\]]+\] /, "");
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    if (subagent !== undefined) {
        return role === "user" && text.startsWith("Check ")
            ? fauxAssistantMessage([fauxToolCall("bash", { command: HANG })], { stopReason: "toolUse" })
            : fauxAssistantMessage([fauxText(`result of ${subagent}`)]);
    }

    const spawn = /^spawn (\S+)$/.exec(text);

    if (spawn !== null) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: spawn[1]!, message: `Check ${spawn[1]!}.` })], { stopReason: "toolUse" });
    }

    const status = /^status (\S+)$/.exec(text);

    if (status !== null) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "status", name: status[1]! })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : "noted")]);
};

let app: App;

before(async () => {
    STALL.lookMs = 100;
    app = await openApp(scriptedModel(route), join(root, "subagent-stalls"), () => Date.now() + offset);
    // Only the stall watch stops calls here, not the quiet limit of commands (PP-569).
    app.config.commandQuietMinutes = 0;
});

after(() => cleanUpAll(() => app?.close()));

async function say(id: ConversationId, text: string): Promise<void> {
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
}

/** What the parent's context holds: its user messages and tool results, each as text. */
async function heard(id: ConversationId): Promise<string[]> {
    return (await (await app.harness.conversation(id, context))!.context(context)).messages
        .filter((message) => message.role === "user" || message.role === "toolResult")
        .map((message) => (typeof message.content === "string" ? message.content : (message.content as { text?: string }[]).map((part) => part.text ?? "").join("")));
}

const agent = async (id: ConversationId, name: string) => (await app.harness.snapshot(SubagentsDoc, id, context))!.agents[name]!;

/** The call a subagent waits on now, once it has one. */
async function call(id: ConversationId, name: string): Promise<string | undefined> {
    const live = await app.harness.snapshot(LiveDoc, (await agent(id, name)).conversationId, context);

    return live?.tools?.find((tool) => tool.status === "running")?.callId;
}

test("status says what a subagent at work runs, and how long since anything new", async () => {
    const id = await newSession(app);

    await say(id, "spawn busy-a");
    await until(async () => (await call(id, "busy-a")) !== undefined, "its stuck call");
    await say(id, "status busy-a");

    const line = (await heard(id)).findLast((each) => each.includes("busy-a: working"));

    assert.match(line ?? "", /busy-a: working · .* · running bash · last activity \d+ s ago/);
    await app.commands.abort((await agent(id, "busy-a")).conversationId, owner(app));
});

test("past the soft limit the parent hears once what the subagent waits on; past the hard limit the call stops and it goes on", async () => {
    const id = await newSession(app);

    await say(id, "spawn stuck-a");
    await until(async () => (await call(id, "stuck-a")) !== undefined, "its stuck call");
    const stalled = async () => (await heard(id)).filter((each) => each.includes("[subagent stuck-a stalled: no progress for")).length;

    // The watch has seen it in its call (a look each 100 ms), before the clock moves.
    await new Promise((resolve) => setTimeout(resolve, 500));
    // 31 minutes later by the app's clock: one message, with what it waits on.
    offset += 31 * 60_000;
    await until(async () => (await stalled()) === 1, "the parent to hear of the stall", 15_000);
    const told = (await heard(id)).find((each) => each.includes("stuck-a stalled"))!;

    assert.match(told, /waiting on its bash call since \d\d:\d\d UTC\. pi-phone stops that call at 1 h with no progress\./);

    // More looks in the same quiet spell: no second message.
    offset += 5 * 60_000;
    await new Promise((resolve) => setTimeout(resolve, 600));
    assert.equal(await stalled(), 1);

    // Past an hour: the stuck call alone is stopped, the parent is told, and the subagent goes on to its answer.
    offset += 30 * 60_000;
    await until(async () => (await heard(id)).some((each) => each.includes("stuck-a: pi-phone stopped its bash call, which made no progress")), "the stop to be told", 15_000);
    await until(async () => (await heard(id)).some((each) => each.includes("result of stuck-a")), "the subagent's report after the stop", 15_000);
    assert.deepEqual((await agent(id, "stuck-a")).stops?.count, 1);
});

test("the owner sets the times (PP-583): the watch follows them, and off stops nothing", async () => {
    const { appSettings } = await import("../src/server/settings-registry.ts");
    const setting = (id: string) => appSettings(app).settings.find((each) => each.id === id)!;

    assert.equal(await setting("subagents.stallNotice").read(undefined), "30 minutes");
    assert.equal(await setting("subagents.stallStop").read(undefined), "60 minutes");
    assert.deepEqual(setting("subagents.stallStop").choices?.(), ["off", "30", "60", "120", "240"]);
    await assert.rejects(Promise.resolve(setting("subagents.stallNotice").apply(owner(app), "7", undefined)), /must be one of 0, 10, 15, 30, 60, 120/);
    await setting("subagents.stallNotice").apply(owner(app), "10", undefined);
    await setting("subagents.stallStop").apply(owner(app), "off", undefined);
    assert.deepEqual(app.config.subagentStall, { notice: 10, stop: 0 });

    try {
        const id = await newSession(app);

        await say(id, "spawn stuck-b");
        await until(async () => (await call(id, "stuck-b")) !== undefined, "its stuck call");
        await new Promise((resolve) => setTimeout(resolve, 500));
        // 11 minutes: past the owner's 10, short of the old 30. The message names no stop, as stop is off.
        offset += 11 * 60_000;
        await until(async () => (await heard(id)).some((each) => each.includes("[subagent stuck-b stalled: no progress for")), "the parent to hear at 10 minutes", 15_000);
        const told = (await heard(id)).find((each) => each.includes("stuck-b stalled"))!;

        assert.match(told, /waiting on its bash call since \d\d:\d\d UTC\. Its report still comes by itself\]/);
        // Two hours more: with stop off, its call goes on and nothing is stopped.
        offset += 120 * 60_000;
        await new Promise((resolve) => setTimeout(resolve, 800));
        assert.equal((await agent(id, "stuck-b")).stops, undefined);
        assert.ok((await call(id, "stuck-b")) !== undefined, "its call still runs");
        await app.commands.abort((await agent(id, "stuck-b")).conversationId, owner(app));
    } finally {
        await setting("subagents.stallNotice").apply(owner(app), "30", undefined);
        await setting("subagents.stallStop").apply(owner(app), "60", undefined);
    }

    assert.deepEqual(app.config.subagentStall, { notice: 30, stop: 60 });
});

test("a call that waits for a person to allow it is no stall", async () => {
    const id = await newSession(app);

    await say(id, "spawn asking-a");
    await until(async () => (await call(id, "asking-a")) !== undefined, "its call");
    const child = (await agent(id, "asking-a")).conversationId;

    await new Promise((resolve) => setTimeout(resolve, 500));
    // As a card that waits for a person: the watch sees the conversation waiting for an approval.
    const forConversation = app.approvals.forConversation.bind(app.approvals);

    app.approvals.forConversation = (conversationId) => (conversationId === child ? [{ tool: "bash" } as never] : forConversation(conversationId));

    try {
        offset += 90 * 60_000;
        await new Promise((resolve) => setTimeout(resolve, 800));
        assert.ok(!(await heard(id)).some((each) => each.includes("asking-a stalled")), "no stall while it waits for a person");
        assert.equal((await agent(id, "asking-a")).stops, undefined);
    } finally {
        app.approvals.forConversation = forConversation;
        await app.commands.abort(child, owner(app));
    }
});
