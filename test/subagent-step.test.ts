// A subagent's step (PP-600, after pi-pocket 0.33's `team step`): only a subagent is offered subagent_step; the line and
// the minutes left it gives go to its record, the subagents bar's and the board's view, and status; new work clears
// it; and the stall watch counts a fresh step as progress.
import { cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, LiveDoc } from "@earendil-works/pi-durable";
import { SubagentsDoc } from "../src/server/docs.ts";
import { subagentView } from "../src/server/room.ts";
import { STALL } from "../src/server/stall-facts.ts";

/** A command that prints nothing and never ends by itself. */
const HANG = "exec tail -f /dev/null";
/** How far the app's clock is ahead of the real one. */
let offset = 0;
/** The newest request a subagent sent, and the newest its session sent. */
const requests: { subagent?: string; session?: string } = {};
/** The subagent's instructions say when to call subagent_step (PP-601: in eval-601 no subagent called it before its tests). */
const STEP_SENTENCE = "Before each long phase (a test suite, a build, a job left running in the background), call subagent_step first with the minutes left (eta).";

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify(request);
    const { role, text: said } = lastText(request as never);
    const text = said.replace(/^\[from: [^\]]+\] /, "");
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    requests[subagent === undefined ? "session" : "subagent"] = all;

    if (subagent !== undefined) {
        if (role === "user" && text.startsWith("Check ")) {
            return fauxAssistantMessage([fauxToolCall("subagent_step", { message: "running   the tests\n", eta: 10 })], { stopReason: "toolUse" });
        }

        if (role === "toolResult" && text.startsWith("Step noted")) {
            return fauxAssistantMessage([fauxToolCall("bash", { command: HANG })], { stopReason: "toolUse" });
        }

        return fauxAssistantMessage([fauxText(`result of ${subagent}`)]);
    }

    const spawn = /^spawn (\S+)$/.exec(text);

    if (spawn !== null) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: spawn[1]!, message: `Check ${spawn[1]!}.` })], { stopReason: "toolUse" });
    }

    const send = /^send (\S+)$/.exec(text);

    if (send !== null) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "send", name: send[1]!, message: "One more thing." })], { stopReason: "toolUse" });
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
    app = await openApp(scriptedModel(route), join(root, "subagent-step"), () => Date.now() + offset);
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

/** Whether a subagent runs its never-ending call now. */
async function hanging(id: ConversationId, name: string): Promise<boolean> {
    const live = await app.harness.snapshot(LiveDoc, (await agent(id, name)).conversationId, context);

    return live?.tools?.some((tool) => tool.status === "running" && tool.name === "bash") === true;
}

test("only a subagent is offered subagent_step; its step goes to its record, the bar's view and status, and new work clears it", async () => {
    const id = await newSession(app);

    await say(id, "spawn stepper");
    await until(async () => (await agent(id, "stepper")).step !== undefined && (await hanging(id, "stepper")), "its step, then its call");
    const record = await agent(id, "stepper");

    // One line, its spaces as one; the minutes left as the time it expects to be done.
    assert.equal(record.step!.text, "running the tests");
    assert.equal(record.step!.eta! - record.step!.at, 10 * 60_000);

    const offered = async (conversation: ConversationId) => (await (await app.conversation(conversation)).agent(context)).tools.map((tool) => tool.name);

    assert.ok((await offered(record.conversationId)).includes("subagent_step"), "the subagent has it");
    assert.ok(!(await offered(id)).includes("subagent_step"), "its session is not offered it");
    // Its instructions say when to call it; a session's prompt has no such line.
    assert.ok(requests.subagent?.includes(`your final answer is what gets reported back. ${STEP_SENTENCE}`), "the subagent's instructions");
    assert.ok(requests.session !== undefined && !requests.session.includes(STEP_SENTENCE), "not in its session's prompt");

    // The bar and the board show it while it works.
    assert.deepEqual(subagentView("stepper", record, true, false).step, record.step);
    assert.equal(subagentView("stepper", record, false, false).step, undefined);

    await say(id, "status stepper");
    assert.match((await heard(id)).findLast((each) => each.includes("stepper: working")) ?? "", /stepper: working · step "running the tests" \d+ s ago, about (9|10) min left · /);

    // New work: the step of the work before is gone.
    await app.commands.abort(record.conversationId, owner(app));
    await until(async () => !app.isBusy(record.conversationId), "the subagent to stop");
    await say(id, "send stepper");
    assert.equal((await agent(id, "stepper")).step, undefined);
});

test("a session's own call of subagent_step is refused", async () => {
    const id = await newSession(app);
    const tool = (await (await app.conversation(id)).agent(context)).callable.find((each) => each.name === "subagent_step");

    assert.ok(tool !== undefined, "the tool is there, waiting");
    await assert.rejects(
        tool.execute({ message: "working" } as never, { conversationId: id, now: () => Date.now() } as never, context),
        /subagent_step is for subagents, and this session is not one/,
    );
});

test("the stall watch counts a fresh step as progress", async () => {
    const id = await newSession(app);

    await say(id, "spawn stepped");
    await until(async () => await hanging(id, "stepped"), "its call");
    const stalled = async () => (await heard(id)).filter((each) => each.includes("[subagent stepped stalled")).length;

    // The watch has seen it in its call before the clock moves.
    await new Promise((resolve) => setTimeout(resolve, 500));
    // A step a minute before the clock moves 31 minutes on, as one said then: no stall.
    await app.harness.commit(async (tx) => {
        (await tx.doc(SubagentsDoc, id)).agents.stepped!.step = { text: "still testing", at: Date.now() + offset + 30 * 60_000 };
    }, context);
    offset += 31 * 60_000;
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await stalled(), 0, "a step a minute ago is progress");

    // Past the notice time after that step: the parent hears of it.
    offset += 31 * 60_000;
    await until(async () => (await stalled()) === 1, "the parent to hear of the stall", 15_000);
    await app.commands.abort((await agent(id, "stepped")).conversationId, owner(app));
});
