// What a parent keeps of its subagents, and the subagent tool across restarts and limits (PP-597, from pi-pocket #513
// by Tanner Middleton): the reported answers and the reporters are bounded, each call of a run keeps its own reporter.
// A stop stops what it aimed at, and the tool's calls cut off by a restart run again to their end, once. Past a spend
// limit no new work goes to a subagent.
import { cleanUpAll, context, lastText, newSession, openApp, owner, recordCost, root, say, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, LiveDoc } from "@earendil-works/pi-durable";
import { SubagentsDoc } from "../src/server/docs.ts";
import { stopHits, SUBAGENT_RECORDS } from "../src/server/extensions/subagents.ts";

/** A command that prints nothing and never ends by itself. */
const HANG = "exec tail -f /dev/null";

const route: FauxResponseStep = async (request) => {
    const all = JSON.stringify(request);
    const { role, text: said } = lastText(request as never);
    const text = said.replace(/^\[from: [^\]]+\] /, "");
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    if (subagent !== undefined) {
        // A busy one stays at work, a restart's cut-off call included.
        return subagent.startsWith("busy-")
            ? fauxAssistantMessage([fauxToolCall("bash", { command: HANG })], { stopReason: "toolUse" })
            : fauxAssistantMessage([fauxText(`result of ${subagent}`)]);
    }

    // The session goes past a spend limit while Pi decides, then Pi spawns or sends.
    const over = /^over (spawn|send) (\S+)$/.exec(text);

    if (over !== null && limited !== undefined) {
        const spent = app.spend.personSpent(owner(app).id);

        await recordCost(app, limited, 2);
        // Counted before the limit is set: a count past it stops the run at work (`Spend.#stopOverLimit`).
        await until(() => app.spend.personSpent(owner(app).id) >= spent + 2, "the spend counted");
        await app.spend.setSessionBudget(owner(app), limited, 1);
        await until(() => app.spend.heldBack(limited!) !== undefined, "the limit reached");

        return fauxAssistantMessage([fauxToolCall("subagent", { action: over[1]!, name: over[2]!, message: "Work past the limit." })], { stopReason: "toolUse" });
    }

    const stop = /^stop (\S+)$/.exec(text);

    if (stop !== null) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "stop", name: stop[1]! })], { stopReason: "toolUse" });
    }

    const spawn = /^spawn (.+)$/.exec(text);

    if (spawn !== null) {
        return fauxAssistantMessage(
            spawn[1]!.split(" ").map((name) => fauxToolCall("subagent", { action: "spawn", name, message: `Check ${name}.` })),
            { stopReason: "toolUse" },
        );
    }

    const send = /^send (\S+)$/.exec(text);

    if (send !== null) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "send", name: send[1]!, message: "One more thing." })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : "noted")]);
};

let app: App;
/** The session `over` puts past its spend limit. */
let limited: ConversationId | undefined;
const data = join(root, "subagent-records");
const open = () => openApp(scriptedModel(route, { contextWindow: 1_000_000 }), data);

before(async () => {
    app = await open();
});

after(() => cleanUpAll(() => app?.close()));

const doc = async (id: ConversationId) => (await app.harness.snapshot(SubagentsDoc, id, context))!;
const answered = async (id: ConversationId, name: string) => (await doc(id)).agents[name]?.answeredAt;
/** The parent's tool results, as text. */
const results = async (id: ConversationId) =>
    (await (await app.harness.conversation(id, context))!.context(context)).messages
        .filter((message) => message.role === "toolResult")
        .map((message) => (message.content as { text?: string }[]).map((part) => part.text ?? "").join(""));
const atWork = async (id: ConversationId, name: string) => {
    const child = (await doc(id)).agents[name]?.conversationId;

    return child !== undefined && (await app.harness.snapshot(LiveDoc, child, context))?.run !== undefined;
};

/**
 * Send `text` with the subagent tool held at its first step, then restart the app: the call is cut off, and comes back
 * with the app.
 */
async function cutOff(id: ConversationId, text: string): Promise<void> {
    let held = false;

    app.subagentRetire.auto = (_parent, at) =>
        new Promise((_resolve, reject) => {
            held = true;
            at?.abortSignal?.addEventListener("abort", () => reject(new Error("closed")));
        });
    await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });
    await until(() => held, "the subagent call held");
    await app.close();
    app = await open();
}

test("two spawns in one run each keep their own reporter", async () => {
    const id = await newSession(app);

    await say(app, id, "spawn pair-a pair-b");
    await until(async () => (await answered(id, "pair-a")) !== undefined && (await answered(id, "pair-b")) !== undefined, "both answers");
    const reporters = Object.values((await doc(id)).reporters);

    assert.equal(reporters.length, 2);
    assert.equal(new Set(reporters).size, 2);
});

test("a parent keeps only the newest reported answers and reporters", async () => {
    const id = await newSession(app);
    const was = { ...SUBAGENT_RECORDS };

    SUBAGENT_RECORDS.reported = 2;
    SUBAGENT_RECORDS.reporters = 3;

    try {
        await say(app, id, "spawn rec-a");
        await until(async () => (await answered(id, "rec-a")) !== undefined, "its first answer");
        const answers = [...(await doc(id)).agents["rec-a"]!.reported];
        const reporters = Object.values((await doc(id)).reporters);

        for (let round = 0; round < 4; round++) {
            const before = await answered(id, "rec-a");

            await say(app, id, "send rec-a");
            await until(async () => (await answered(id, "rec-a")) !== before, `answer ${round + 2}`);
            const state = await doc(id);

            answers.push(state.agents["rec-a"]!.reported.at(-1)!);
            reporters.push(...Object.values(state.reporters).filter((each) => !reporters.includes(each)));
        }

        const state = await doc(id);

        // Of five answers and five reporters: the newest two answers, and the newest three reporters.
        assert.equal(reporters.length, 5);
        assert.deepEqual(state.agents["rec-a"]!.reported, answers.slice(-2));
        assert.deepEqual(Object.values(state.reporters), reporters.slice(-3));
    } finally {
        Object.assign(SUBAGENT_RECORDS, was);
    }
});

test("a stop hits the run and the queued messages it saw, never newer work", () => {
    const idle = { run: null, inputs: [], queued: [] };

    assert.equal(stopHits({ run: 7, queued: [] }, { ...idle, run: 7, inputs: [3] }), true);
    // That run ended and the subagent took new work: it goes on.
    assert.equal(stopHits({ run: 7, queued: [] }, { ...idle, run: 9, inputs: [4] }), false);
    assert.equal(stopHits({ run: 7, queued: [] }, idle), false);
    // A message it saw queued has started since, or still waits while the subagent is idle.
    assert.equal(stopHits({ run: 7, queued: [5] }, { ...idle, run: 9, inputs: [5] }), true);
    assert.equal(stopHits({ run: null, queued: [5] }, { ...idle, queued: [5] }), true);
    // Nothing at work and nothing queued: nothing to stop.
    assert.equal(stopHits({ run: null, queued: [] }, idle), false);
});

test("a stop of an idle subagent says it had no work to stop", async () => {
    const id = await newSession(app);

    await say(app, id, "spawn idle-a");
    await until(async () => (await answered(id, "idle-a")) !== undefined, "its answer");
    await say(app, id, "stop idle-a");
    assert.equal((await results(id)).at(-1), "idle-a had no work to stop.");
});

test("a stop cut off by a restart runs again after it, and stops the subagent", async () => {
    const id = await newSession(app);

    await say(app, id, "spawn busy-a");
    await until(() => atWork(id, "busy-a"), "the subagent at work");
    await cutOff(id, "stop busy-a");
    await until(async () => (await results(id)).length === 2 && !app.isBusy(id), "the stop's result after the restart", 20_000);
    assert.equal((await results(id)).at(-1), "Stopped busy-a.");
    await until(async () => !(await atWork(id, "busy-a")), "the subagent stopped");
});

test("past a spend limit, spawn and send start no work, and say why", async () => {
    const id = await newSession(app);

    await say(app, id, "spawn paid-a");
    await until(async () => (await answered(id, "paid-a")) !== undefined && !app.isBusy(id), "its answer");
    limited = id;

    try {
        await say(app, id, "over spawn paid-b");
        assert.match((await results(id)).at(-1) ?? "", /No spawn now: this session reached its \$1\.00 spend limit\. Stop and tell the user/);
        assert.equal((await doc(id)).agents["paid-b"], undefined);
        await app.spend.setSessionBudget(owner(app), id, null);

        const reporters = Object.keys((await doc(id)).reporters).length;

        await say(app, id, "over send paid-a");
        assert.match((await results(id)).at(-1) ?? "", /No send now: this session reached its \$\d+\.00 spend limit/);
        assert.equal(Object.keys((await doc(id)).reporters).length, reporters);
    } finally {
        limited = undefined;
        await app.spend.setSessionBudget(owner(app), id, null);
    }
});

test("work that waited in its reporter is not sent past a spend limit: it fails, and its report says why", async () => {
    const id = await newSession(app);

    await say(app, id, "spawn wait-a");
    await until(async () => (await answered(id, "wait-a")) !== undefined && !app.isBusy(id), "its answer");
    const child = (await doc(id)).agents["wait-a"]!.conversationId;
    const asked = async () => JSON.stringify((await (await app.harness.conversation(child, context))!.context(context)).messages).includes("One more thing.");
    const finishing = (on: boolean) =>
        app.harness.commit(async (tx) => {
            const agent = (await tx.doc(SubagentsDoc, id)).agents["wait-a"]!;

            if (on) {
                agent.finishing = { reporter: 1_000_000_000, at: Date.now() };
            } else {
                delete agent.finishing;
            }
        }, context);

    try {
        // As though it compacted after its work: the message waits in its reporter (PP-513).
        await finishing(true);
        await say(app, id, "send wait-a");
        await until(() => !app.isBusy(id), "the parent idle");
        await recordCost(app, id, 2);
        await app.spend.setSessionBudget(owner(app), id, 1);
        await until(() => app.spend.heldBack(id) !== undefined, "the limit reached");
        await finishing(false);
        await until(async () => (await doc(id)).agents["wait-a"]!.failed === true || (await asked()), "the message to go or fail");
        assert.equal(await asked(), false);
        assert.equal((await doc(id)).agents["wait-a"]!.error, "the message was not sent: this session reached its $1.00 spend limit");

        // Raised: the report reaches Pi.
        await app.spend.setSessionBudget(owner(app), id, null);
        await until(async () => JSON.stringify(await (await app.harness.conversation(id, context))!.context(context)).includes("[subagent wait-a failed: the message was not sent: this session reached its $1.00 spend limit]"), "the report after the raise");
    } finally {
        await app.spend.setSessionBudget(owner(app), id, null);
    }
});

test("a spawn cut off by a restart runs again after it, once", async () => {
    const id = await newSession(app);

    await cutOff(id, "spawn again-a");
    await until(async () => (await answered(id, "again-a")) !== undefined && !app.isBusy(id), "its answer after the restart", 20_000);
    assert.match((await results(id)).at(-1) ?? "", /^Started again-a on faux\/faux-1/);
    assert.equal(Object.keys((await doc(id)).reporters).length, 1);
    assert.equal((await doc(id)).agents["again-a"]!.reported.length, 1);
});
