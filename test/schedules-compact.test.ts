// A repeat can compact the session before each sending (PP-574, from pi-pocket 0.30's #342 by zahradil, with Tanner
// Middleton's review fixes a0f2e896 and 65e1a5b6): its last run and what came since are kept, the rest is summarized,
// the session's own compaction settings come back, and a restart or a stop while it compacts sends once or not at all.
import { type App, cleanUpAll, context, lastText, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep, Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { AgentDoc, type ConversationId, LiveDoc } from "@earendil-works/pi-durable";
import { ScheduleDoc } from "../src/server/docs.ts";

const summaries: string[] = [];
const holding = { summaries: false, release: () => {}, gate: Promise.resolve() };

function hold(): void {
    holding.gate = new Promise((resolve) => {
        holding.release = resolve;
    });
}

async function held(signal: AbortSignal | undefined, answer: string) {
    const aborted = new Promise<"aborted">((resolve) => signal?.addEventListener("abort", () => resolve("aborted"), { once: true }));

    return (await Promise.race([holding.gate, aborted])) === "aborted"
        ? fauxAssistantMessage([], { stopReason: "aborted", errorMessage: "aborted" })
        : fauxAssistantMessage([fauxText(answer)]);
}

const route: FauxResponseStep = (request, options) => {
    const messages = (request as { messages: Message[] }).messages;
    const system = JSON.stringify(messages.filter((message) => message.role === "system"));
    const { text } = lastText(request as never);

    if (system.includes("context summarization assistant")) {
        summaries.push(text);

        return holding.summaries ? held(options?.signal, "SUMMARY of the old runs") : fauxAssistantMessage([fauxText("SUMMARY of the old runs")]);
    }

    if (text.includes("hold")) {
        return held(options?.signal, "held, then done");
    }

    return fauxAssistantMessage([fauxText(`echo: ${text.slice(0, 200)}`)]);
};

const model = scriptedModel(route);
const dataDir = join(root, "schedules-compact");
let app: App;
let ahead = 0;

before(async () => {
    app = await openApp(model, dataDir);
});

after(() => cleanUpAll(() => app?.close()));

async function restartLater(minutes: number): Promise<void> {
    await app.close();
    ahead += minutes * 60_000;
    const offset = ahead;

    app = await openApp(model, dataDir, () => Date.now() + offset);
}

const runs = async (id: ConversationId, scheduleId: string) => (await app.harness.snapshot(ScheduleDoc, id, context))?.items[scheduleId]?.runs ?? 0;

async function contextOf(id: ConversationId): Promise<{ kind: string; text: string }[]> {
    const view = await (await app.harness.conversation(id, context))!.context(context);

    return view.entries.map((entry) => ({ kind: entry.kind, text: JSON.stringify(entry.model ?? (entry.data as unknown) ?? "") }));
}

/** How many messages with `text` went out in all, also those a compaction summarized. */
async function sent(id: ConversationId, text = "[scheduled] briefing"): Promise<number> {
    const page = await (await app.harness.conversation(id, context))!.entries({}, 500, undefined, context);

    return page.items.filter((entry) => entry.kind === "pi.user" && JSON.stringify(entry.model).includes(text)).length;
}

const ownCompaction = async (id: ConversationId) => (await app.harness.snapshot(AgentDoc, id, context))?.compaction;

async function answered(id: ConversationId, count: number, text = "[scheduled] briefing"): Promise<void> {
    await until(async () => {
        const entries = await contextOf(id);
        const at = entries.findLastIndex((entry) => entry.kind === "pi.user" && entry.text.includes(text));

        return (await sent(id, text)) === count && at >= 0 && entries.slice(at + 1).some((entry) => entry.kind === "pi.assistant") && !app.isBusy(id);
    }, `the message number ${count} to be answered`);
}

async function afterFirstBriefing(): Promise<{ id: ConversationId; scheduleId: string }> {
    const id = await newSession(app);

    await say(app, id, `old work: ${"x".repeat(4000)}`);
    const schedule = await app.commands.schedule(id, owner(app), { when: "every 20m briefing", zone: "UTC", compactBefore: true });

    assert.equal(schedule.compactBefore, true, "set to compact first");
    await restartLater(21);
    await until(async () => (await runs(id, schedule.id)) === 1, "the first sending");
    await answered(id, 1);

    return { id, scheduleId: schedule.id };
}

test("a repeat set to compact first keeps its last run and what came since, and summarizes the rest", async () => {
    const id = await newSession(app);

    await say(app, id, `old work: ${"x".repeat(4000)}`);
    await say(app, id, "more old work");
    const schedule = await app.commands.schedule(id, owner(app), { when: "every 20m briefing", zone: "UTC", compactBefore: true });
    // The same session's repeat without the setting: it never compacts.
    const plain = await app.commands.schedule(id, owner(app), { when: "every 20m plain", zone: "UTC" });

    assert.equal(schedule.compactBefore, true);
    assert.equal(plain.compactBefore, undefined);

    await restartLater(21);
    await until(async () => (await runs(id, schedule.id)) === 1, "the first sending");
    await answered(id, 1);
    await answered(id, 1, "[scheduled] plain");
    assert.equal(summaries.length, 0, "the first sending compacts nothing");
    await app.commands.cancelSchedule(id, owner(app), plain.id);

    await say(app, id, "why did the briefing say that?");

    await restartLater(20);
    await until(async () => (await runs(id, schedule.id)) === 2, "the second sending");
    await answered(id, 2);
    assert.equal(summaries.length, 1, "one summary");
    assert.match(summaries[0]!, /old work/);
    assert.doesNotMatch(summaries[0]!, /\[scheduled\] briefing/, "the last run is not summarized");

    const entries = await contextOf(id);

    assert.equal(entries[0]?.kind, "pi.compaction");
    assert.match(entries[1]?.text ?? "", /\[scheduled\] briefing/, "kept from the last briefing on");
    assert.ok(entries.some((entry) => entry.text.includes("why did the briefing say that?")));
    assert.ok(!entries.some((entry) => entry.text.includes("more old work")));
    assert.equal(entries.filter((entry) => entry.kind === "pi.user" && entry.text.includes("[scheduled] briefing")).length, 2, "the last briefing and the new one");
    assert.equal(await ownCompaction(id), undefined, "the session's own settings are back");
    await app.commands.cancelSchedule(id, owner(app), schedule.id);
});

test("a session at work when the time comes gets its message without compacting first", async () => {
    const { id, scheduleId } = await afterFirstBriefing();
    const before = summaries.length;

    hold();
    void app.commands.submit(id, owner(app), { text: "hold this", requestId: crypto.randomUUID() });
    await until(() => app.isBusy(id), "the session to be at work");

    // After the restart its run goes on, held again: the schedule finds it in the live document.
    await restartLater(20);
    await until(async () => (await runs(id, scheduleId)) === 2, "the second sending");
    assert.equal(summaries.length, before, "no summary while the session works");
    assert.equal(await ownCompaction(id), undefined);
    holding.release();
    await answered(id, 2);
    assert.equal(summaries.length, before);
    await app.commands.cancelSchedule(id, owner(app), scheduleId);
});

test("a restart while it compacts sends once, after the summary; a stop while it compacts restores the settings", async () => {
    const { id, scheduleId } = await afterFirstBriefing();

    holding.summaries = true;
    hold();
    await restartLater(20);
    await until(async () => (await ownCompaction(id)) !== undefined, "the cut to be set");
    await until(async () => ((await app.harness.snapshot(LiveDoc, id, context))?.compactions?.length ?? 0) > 0, "the compaction to run");

    await restartLater(0);
    assert.equal(await runs(id, scheduleId), 1);
    assert.equal(await sent(id), 1);
    holding.summaries = false;
    holding.release();
    await until(async () => (await runs(id, scheduleId)) === 2, "the second sending");
    await answered(id, 2);
    assert.equal(await sent(id), 2, "never twice");
    assert.equal((await contextOf(id))[0]?.kind, "pi.compaction");
    assert.equal(await ownCompaction(id), undefined);

    holding.summaries = true;
    hold();
    await restartLater(20);
    await until(async () => (await ownCompaction(id)) !== undefined, "the cut to be set again");
    await app.commands.cancelSchedule(id, owner(app), scheduleId);
    await until(async () => (await ownCompaction(id)) === undefined, "the settings to be restored");
    holding.summaries = false;
    holding.release();
    await until(async () => ((await app.harness.snapshot(LiveDoc, id, context))?.compactions?.length ?? 0) === 0, "the compaction to end");
    assert.equal(await sent(id), 2, "a stopped schedule sends nothing");
});

test("repeats that compact first, due at the same time, leave the settings as they were", async () => {
    const id = await newSession(app);

    await say(app, id, `old work: ${"x".repeat(4000)}`);
    const made = await Promise.all(["A", "B", "C"].map((name) => app.commands.schedule(id, owner(app), { when: `every 20m briefing ${name}`, zone: "UTC", compactBefore: true })));
    assert.deepEqual(made.map((each) => each.compactBefore), [true, true, true], "each set to compact first");
    const all = async (count: number) => (await Promise.all(made.map((each) => runs(id, each.id)))).every((n) => n === count);

    await restartLater(21);
    await until(() => all(1), "the first sendings");
    await until(() => !app.isBusy(id), "idle");

    for (const count of [2, 3]) {
        await say(app, id, "more work in between");
        await restartLater(20);
        await until(() => all(count), "the next sendings");
        await until(() => !app.isBusy(id), "idle");
    }

    await until(async () => !app.isBusy(id) && ((await app.harness.snapshot(LiveDoc, id, context))?.compactions?.length ?? 0) === 0, "idle again");
    assert.equal(await ownCompaction(id), undefined);
});
