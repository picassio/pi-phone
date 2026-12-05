// What waits in the queue stays (PP-567, from pi-pocket #299 and 53f1a942): an Interrupt stops the run and keeps
// everyone's waiting messages and subagents' reports, which the next run places with it; a person's Stop holds the
// waiting messages until someone sends them (Send now), edits or withdraws them. `session_stop` still withdraws them,
// as its words say. pi-phone keeps them in place with Pi Durable's `onAbort: "keep"`.
import { cleanUpAll, context, lastText, modelTexts, newSession, openApp, owner, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ConversationId, SubmissionId } from "@earendil-works/pi-durable";
import { InboxDoc } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";

const faux = scriptedModel((context) => {
    const { role, text } = lastText(context as never);

    if (role === "toolResult") {
        // The parent goes on working a while after it starts its helper: the report queues behind that run.
        return fauxAssistantMessage([fauxText("word ".repeat(8000))]);
    }

    if (text.includes("start a helper")) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "helper", message: "say hi please" })], { stopReason: "toolUse" });
    }

    if (text.includes("say hi please")) {
        return fauxAssistantMessage([fauxText("hi from helper")]);
    }

    // About 5 s of streaming at the scripted model's 2000 tokens a second.
    if (text.includes("stream a long answer")) {
        return fauxAssistantMessage([fauxText("word ".repeat(8000))]);
    }

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
});

let app: App;

before(async () => {
    app = await openApp(faux);
});

after(() => cleanUpAll(() => app?.close()));

const queue = async (id: ConversationId) => (await app.harness.snapshot(InboxDoc, id, context))?.items ?? [];
const status = async (submissionId: number) => (await (await app.harness.submission(submissionId as unknown as SubmissionId, context))!.status(context));
const answered = async (id: ConversationId, text: string) => (await modelTexts(app, id)).some((each) => each.includes(text));

test("an Interrupt keeps a queued message: Pi answers the Interrupt first, then it, still its sender's", async () => {
    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "stream a long answer", requestId: "k-1" });
    await until(() => app.isBusy(id), "the run to start");
    const queued = await app.commands.submit(id, owner(app), { text: "queued one", requestId: "k-2" });
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "never mind", mode: "interrupt", requestId: "k-3" });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await until(async () => (await answered(id, "echo: queued one")) || (await status(queued.submissionId))?.status === "unanswered", "the queued message to be answered or withdrawn", 15_000);
    assert.notEqual((await status(queued.submissionId))?.status, "unanswered", "the queued message was withdrawn");
    const texts = await modelTexts(app, id);
    const at = (text: string) => texts.findIndex((each) => each.includes(text));

    assert.ok(at("echo: never mind") >= 0 && at("echo: never mind") < at("queued one"), texts.map((each) => each.slice(0, 40)).join(" | "));
    // Still its own submission, the owner's: Pi answered it, not a copy.
    await until(async () => (await status(queued.submissionId))?.status === "done", "the queued message's own submission to be answered");
    assert.equal((await status(queued.submissionId))?.requestId, `u:${owner(app).id}:k-2`);
});

test("an Interrupt keeps a subagent's report that waits in the queue", async () => {
    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "start a helper", requestId: "r-1" });
    await until(async () => (await queue(id)).some((item) => "content" in item && JSON.stringify(item.content).includes("[subagent helper")), "the report to queue behind the run", 15_000);
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "never mind", mode: "interrupt", requestId: "r-2" });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await until(() => !app.isBusy(id), "the session to be idle", 15_000);
    assert.ok(await answered(id, "[subagent helper"), "Pi got the report");
});

test("a person's Stop holds the queue until Send now; session_stop withdraws it", async () => {
    const id = await newSession(app);

    await app.commands.submit(id, owner(app), { text: "stream a long answer", requestId: "s-1" });
    await until(() => app.isBusy(id), "the run to start");
    const queued = await app.commands.submit(id, owner(app), { text: "held one", requestId: "s-2" });

    await app.commands.abort(id, owner(app), { hold: true });
    await until(() => !app.isBusy(id), "the run to stop");
    await new Promise((resolve) => setTimeout(resolve, 500));
    // Held: still in the queue, not settled, and no run takes it by itself.
    assert.deepEqual((await queue(id)).map((item) => Number(item.id)), [Number(queued.submissionId)]);
    assert.equal((await status(queued.submissionId))?.status, "queued");
    assert.equal(app.isBusy(id), false);

    await app.commands.sendHeld(id, owner(app));
    await until(async () => await answered(id, "echo: held one"), "the held message to be answered");
    assert.deepEqual(await queue(id), []);
    await assert.rejects(app.commands.sendHeld(id, owner(app)), /No message waits/);

    // session_stop (no hold): what waits goes, as its words say.
    await app.commands.submit(id, owner(app), { text: "stream a long answer", requestId: "s-3" });
    await until(() => app.isBusy(id), "the second run");
    const gone = await app.commands.submit(id, owner(app), { text: "withdrawn one", requestId: "s-4" });

    await app.commands.abort(id, owner(app));
    await until(async () => (await status(gone.submissionId))?.status === "unanswered", "the queued message to be withdrawn");
});
