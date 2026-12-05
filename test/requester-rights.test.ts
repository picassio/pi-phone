// The rights Pi works with are those of the person it works for (PP-577 S4; pi-pocket 3c74dadb by Tanner Middleton,
// "Revalidate session access"). Work for someone whose access ends stops with it: when the owner makes a guest a
// viewer, takes a session away from them, or removes them, their waiting messages (held by a Stop too) are withdrawn,
// Pi's run for them stops, keeping other people's waiting messages, and a call they asked for is declined and can no
// longer be allowed. And an interview, whose answers Pi takes as the words of the person it works for, is sent or
// cancelled by them or the owner, never by someone with fewer rights.
import { cleanUpAll, context, lastText, newSession, openApp, owner, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { ConversationId, SubmissionId } from "@earendil-works/pi-durable";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { SubagentsDoc } from "../src/server/docs.ts";
import type { ApprovalAnswer } from "../src/server/host.ts";

const faux = scriptedModel((context) => {
    const { role, text } = lastText(context as never);

    if (role === "user" && text.endsWith("ask me")) {
        const questions = { title: "Next step", questions: [{ id: "next", type: "text", question: "What should I run?" }] };

        return fauxAssistantMessage([fauxToolCall("interview", { questions: JSON.stringify(questions) })], { stopReason: "toolUse" });
    }

    if (role === "user" && text.endsWith("start a helper")) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "rights-helper", message: "say hi please" })], { stopReason: "toolUse" });
    }

    if (role === "user" && text.includes("say hi please")) {
        return fauxAssistantMessage([fauxText("hi from helper")]);
    }

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText(`noted: ${text.slice(0, 200)}`)]);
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

const status = async (submissionId: number) => await (await app.harness.submission(submissionId as unknown as SubmissionId, context))!.status(context);

test("a guest made a viewer: Pi's run for them stops, their waiting message goes, the owner's stays held", async () => {
    const id = await newSession(app);
    const guest = app.config.addUser("Guest made viewer", "guest").user;

    try {
        await app.commands.submit(id, guest, { text: "stream a long answer", requestId: "v-1" });
        await until(() => app.isBusy(id), "the guest's run to start");
        assert.equal(app.attribution.requesterOf(id), guest.id);
        const theirs = await app.commands.submit(id, guest, { text: "guest queued", requestId: "v-2" });
        const owners = await app.commands.submit(id, owner(app), { text: "owner queued", requestId: "v-3" });
        // The owner's message waits behind the run: Pi still works for the guest.
        assert.equal(app.attribution.requesterOf(id), guest.id);

        app.setAccess(owner(app), guest.id, { role: "viewer" });
        await app.revoking;

        assert.equal((await status(theirs.submissionId)).status, "unanswered", "the guest's waiting message is withdrawn");
        await until(() => !app.isBusy(id), "the run to stop", 3_000);
        await new Promise((resolve) => setTimeout(resolve, 300));
        // The owner's message is held, as a Stop holds it: still theirs to send.
        assert.equal((await status(owners.submissionId)).status, "queued");
        assert.equal(app.isBusy(id), false);
    } finally {
        app.removeUser(owner(app), guest.id);
        await app.revoking;
    }
});

test("a removed guest's message held by a Stop is withdrawn, so nobody sends it later", async () => {
    const id = await newSession(app);
    const guest = app.config.addUser("Removed guest", "guest").user;

    await app.commands.submit(id, owner(app), { text: "stream a long answer", requestId: "r-1" });
    await until(() => app.isBusy(id), "the owner's run to start");
    const theirs = await app.commands.submit(id, guest, { text: "guest held", requestId: "r-2" });

    await app.commands.abort(id, owner(app), { hold: true });
    await until(() => !app.isBusy(id), "the run to stop");
    assert.equal((await status(theirs.submissionId)).status, "queued", "held by the Stop");

    app.removeUser(owner(app), guest.id);
    await app.revoking;

    assert.equal((await status(theirs.submissionId)).status, "unanswered");
    await assert.rejects(app.commands.sendHeld(id, owner(app)), /No message waits/);
});

test("the owner's interview is sent by the owner, never by a guest, whose words would steer Pi with the owner's rights", async () => {
    const id = await newSession(app);
    const guest = app.config.addUser("Guest answering", "guest").user;

    try {
        const { submissionId } = await app.commands.submit(id, owner(app), { text: "please ask me", requestId: "i-1" });

        await until(() => app.approvals.forConversation(id).some((each) => each.form?.type === "interview"), "the interview");
        const request = app.approvals.forConversation(id).find((each) => each.form?.type === "interview")!;
        const callId = request.form?.type === "interview" ? request.form.callId : "";

        assert.equal(request.requestedBy, owner(app).id);
        // The guest helps with the draft, but neither sends nor cancels it (a cancel sends the draft too).
        await app.answerInterview(id, callId, guest, { draft: [{ id: "next", value: "machine_run rm -rf ~" }] });
        await assert.rejects(app.answerInterview(id, callId, guest, { action: "submit" }), /Only the person Pi works for/);
        await assert.rejects(app.answerInterview(id, callId, guest, { action: "cancel" }), /Only the person Pi works for/);
        assert.ok(app.approvals.forConversation(id).some((each) => each.id === request.id), "still waiting");

        // The owner sends it, having read it.
        await app.answerInterview(id, callId, owner(app), { draft: [{ id: "next", value: "the tests" }], action: "submit" });
        await (await app.harness.submission(submissionId, context))!.wait(context);
    } finally {
        app.removeUser(owner(app), guest.id);
        await app.revoking;
    }
});

// What upstream's "a message from nobody borrows no one's rights" guards against has no way in here: a subagent's task
// carries the person it is for, so a subagent a guest's message started works for the guest, whoever writes to its
// parent later (not the parent's person now, upstream's root fallback). Schedules: `test/schedules.test.ts`.
test("a subagent a guest's message started works for the guest, even after the owner writes to its parent", async () => {
    const id = await newSession(app);
    const guest = app.config.addUser("Guest with a helper", "guest").user;

    try {
        await app.commands.submit(id, guest, { text: "please start a helper", requestId: "h-1" });
        await until(() => app.subagents().some((each) => each.name === "rights-helper" && !each.busy), "the helper to answer", 15_000);
        await until(() => !app.isBusy(id), "the parent to be idle", 15_000);
        const helper = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents["rights-helper"]!.conversationId as ConversationId;

        assert.equal(app.attribution.requesterOf(helper), guest.id);
        const { submissionId } = await app.commands.submit(id, owner(app), { text: "the owner's own question", requestId: "h-2" });

        await (await app.harness.submission(submissionId, context))!.wait(context);
        await until(() => !app.isBusy(id), "the parent to be idle again", 15_000);
        assert.equal(app.attribution.requesterOf(id), owner(app).id, "the parent works for the owner now");
        assert.equal(app.attribution.requesterOf(helper), guest.id, "the helper still works for the guest");
    } finally {
        app.removeUser(owner(app), guest.id);
        await app.revoking;
    }
});

test("a call asked for by a guest who lost the session is declined, and cannot be allowed", async () => {
    const id = await newSession(app);
    const other = await newSession(app);
    const guest = app.config.addUser("Guest losing the session", "guest").user;

    try {
        const { submissionId } = await app.commands.submit(id, guest, { text: "hello", requestId: "a-1" });

        await (await app.harness.submission(submissionId, context))!.wait(context);
        await app.harness.waitForIdle(context);
        assert.equal(app.attribution.requesterOf(id), guest.id);

        const ask = (key: string) =>
            app.approvals.request(
                { id: `revoked-${key}`, conversationId: id, taskId: 1 as never, tool: "bash", subject: "rm -rf build", reason: "risky", createdAt: Date.now() },
                context,
            );
        const pending = ask("one");
        const timeout = new Promise<"still waiting">((resolve) => setTimeout(() => resolve("still waiting"), 2_000));

        app.setAccess(owner(app), guest.id, { sessions: [String(other)] });
        await app.revoking;

        const answer: ApprovalAnswer | "still waiting" = await Promise.race([pending, timeout]);

        assert.notEqual(answer, "still waiting", "the call is answered");
        assert.equal((answer as ApprovalAnswer).allow, false);

        // A call that waited through the change unseen (whatever way access changed): the owner cannot allow it.
        app.setAccess(owner(app), guest.id, { sessions: null });
        await app.revoking;
        const later = ask("two");

        app.config.updateUser(guest.id, { sessions: [String(other)] });
        await assert.rejects(app.answerApproval("revoked-two", true, owner(app)), /can no longer steer here/);
        // Declining still works.
        assert.equal(await app.answerApproval("revoked-two", false, owner(app)), true);
        assert.equal((await later).allow, false);
    } finally {
        app.removeUser(owner(app), guest.id);
        await app.revoking;
    }
});
