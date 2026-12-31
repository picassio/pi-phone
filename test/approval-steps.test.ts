// Cards as flows with numbered steps (PP-729, Chord's §20 "Flows kept by their owner" and "Questions service"): each
// card waits at a step, every answer names it, and a late or second answer is refused with why: two tabs answering the
// same card, an answer after Stop, a tab that reconnects; and cards for several people (first, quorum, all).
import { type App, cleanUp, context, fakeTab, lastText, newSession, openApp, owner, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { type ApprovalAudience, type ApprovalRequest, Approvals } from "../src/server/host.ts";
import { HttpError } from "../src/server/errors.ts";
import { InterviewsDoc } from "../src/server/interviews.ts";

const QUESTIONS = { title: "Plan", questions: [{ id: "go", type: "single", question: "Go?", options: ["Yes", "No"] }] };

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("ask me")) {
        return fauxAssistantMessage([fauxToolCall("interview", { questions: JSON.stringify(QUESTIONS) })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("ok")]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
});

after(async () => {
    await app?.close();
    cleanUp();
});

let calls = 0;

/** A bash call's card, as the guard asks it; `id` the same again asks it again. */
function card(conversationId: ConversationId, extra: Partial<ApprovalRequest> = {}, id = `steps-${++calls}`) {
    const request: ApprovalRequest = {
        id,
        conversationId,
        taskId: calls as never,
        callId: `call-${calls}`,
        tool: "bash",
        subject: "rm -rf build",
        reason: "risky",
        createdAt: Date.now(),
        ...extra,
    };
    const answered = app.approvals.request(request, context);

    return { id, answered, step: () => app.approvals.waiting(id)?.step };
}

/** What a refusal says, with its status. */
const refused = (status: number, message: string | RegExp) => (error: unknown) =>
    error instanceof HttpError && error.status === status && (typeof message === "string" ? error.message === message : message.test(error.message));

test("each asking is a new step: an answer that names an old one is refused, and the asker's own answer ends whatever waits", async () => {
    const approvals = new Approvals(() => undefined);
    const ask = (id: string) =>
        approvals.request({ id, conversationId: 1 as ConversationId, taskId: 1 as never, tool: "bash", subject: "ls", reason: "", createdAt: 0 }, BACKGROUND_CONTEXT);
    const first = ask("a");
    const one = approvals.waiting("a")!.step!;
    const second = ask("a");
    const two = approvals.waiting("a")!.step!;

    assert.ok(two > one, "steps go up");
    assert.deepEqual(await first, { allow: false, by: "superseded" });
    assert.throws(() => approvals.settle("a", one, { allow: true, by: "Tuan" }), refused(409, "This card was asked again since you saw it: answer it as it shows now."));
    assert.equal(approvals.waiting("a", two)?.step, two);
    assert.equal(approvals.settle("a", two, { allow: true, by: "Tuan" }), true);
    assert.deepEqual(await second, { allow: true, by: "Tuan" });
    assert.throws(() => approvals.settle("a", two, { allow: false, by: "Bea" }), refused(409, "This card is no longer waiting: Tuan answered it already (yes)."));
    assert.equal(approvals.waiting("nope"), undefined, "a card nobody asked is not known");

    // Someone who may not see the card hears nothing of how it ended.
    assert.equal(approvals.waiting("a", two, () => false), undefined);

    // The asker's own answer (a timeout) needs no step; a late answer after it is told so.
    const third = ask("b");
    const three = approvals.waiting("b")!.step!;

    assert.equal(approvals.answer("b", { allow: false, by: "timeout" }), true);
    assert.equal((await third).allow, false);
    assert.throws(() => approvals.settle("b", three, { allow: true, by: "Tuan" }), refused(409, "This card is no longer waiting: it timed out before anyone answered."));
    assert.equal(approvals.answer("b", { allow: true, by: "Tuan" }), false);
});

test("two tabs answer the same card: one wins, the other is told who answered", async () => {
    const id = await newSession(app);
    const asked = card(id);
    const step = asked.step()!;
    const me = owner(app);
    const [a, b] = await Promise.allSettled([
        app.answerApproval(asked.id, true, me, false, undefined, { step }),
        app.answerApproval(asked.id, false, me, false, undefined, { step }),
    ]);

    assert.equal(a.status, "fulfilled");
    assert.equal(a.status === "fulfilled" && a.value, true);
    assert.equal(b.status, "rejected");
    assert.ok(refused(409, `This card is no longer waiting: ${me.name} answered it already (yes).`)(b.status === "rejected" && b.reason), String(b.status === "rejected" && b.reason));
    assert.deepEqual(await asked.answered, { allow: true, by: me.name });
});

test("an answer whose work takes a while holds its step: a second answer meanwhile is refused, and the work runs once", async () => {
    const id = await newSession(app);
    const asked = card(id);
    const step = asked.step()!;
    let runs = 0;
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => {
        finish = resolve;
    });
    // As a sign-in typed into a page does: held, the work, then the answer.
    const hold = app.approvals.hold(asked.id, step, "Tuan");
    const first = (async () => {
        runs++;
        await slow;

        return app.approvals.settle(asked.id, step, { allow: true, by: "Tuan" }, hold);
    })();

    assert.throws(() => app.approvals.hold(asked.id, step, "Tuan (other tab)"), refused(409, "Tuan is answering this card now."));
    assert.throws(() => app.approvals.settle(asked.id, step, { allow: false, by: "Bea" }), refused(409, "Tuan is answering this card now."));
    finish();
    assert.equal(await first, true);
    assert.equal(runs, 1);
    assert.equal((await asked.answered).allow, true);

    // A hold let go (the work failed) leaves the card to answer again.
    const again = card(id);
    const held = app.approvals.hold(again.id, again.step(), "Tuan");

    held.release();
    assert.equal(await app.answerApproval(again.id, false, owner(app), false, undefined, { step: again.step() }), true);
});

test("the answer route names the step: without one it says so, with a gone one it says why", async () => {
    const { createServer } = await import("node:http");
    const { createHandler } = await import("../src/server/http.ts");
    const server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    const id = await newSession(app);
    const asked = card(id);
    const step = asked.step()!;

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
        const post = (body: unknown) =>
            fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/approvals/${encodeURIComponent(asked.id)}`, {
                method: "POST",
                headers: { authorization: `Bearer ${app.config.ownerToken}`, "content-type": "application/json", "x-pocket": "1" },
                body: JSON.stringify(body),
            });
        const missing = await post({ allow: true });

        assert.equal(missing.status, 400);
        assert.match((await missing.json()).error, /names the card's step/);
        assert.equal((await post({ allow: true, step })).status, 200);

        const late = await post({ allow: false, step });

        assert.equal(late.status, 409);
        assert.equal((await late.json()).error, `This card is no longer waiting: ${owner(app).name} answered it already (yes).`);
    } finally {
        server.close();
    }
});

test("an answer after Stop is refused, saying who stopped it; a stopped interview is marked so and takes no answer", async () => {
    const id = await newSession(app);
    const me = owner(app);
    const { submissionId } = await app.commands.submit(id, me, { text: "ask me", requestId: crypto.randomUUID() });
    const interview = () => app.approvals.forConversation(id).find((each) => each.form?.type === "interview");

    await until(() => interview() !== undefined, "the interview");
    const asked = interview()!;
    const callId = asked.form?.type === "interview" ? asked.form.callId : "";

    await app.commands.abort(id, me, { hold: true });
    await (await app.harness.submission(submissionId, context))!.wait(context).catch(() => undefined);
    await until(() => interview() === undefined, "the card gone");

    const stopped = `This card is no longer waiting: ${me.name} stopped the session before anyone answered.`;

    await assert.rejects(app.answerApproval(asked.id, false, me, false, undefined, { step: asked.step }), refused(409, stopped));
    // Before the interview is marked, and after: no answer goes in, as it would reach nobody.
    await assert.rejects(app.answerInterview(id, callId, me, { action: "submit" }), refused(409, new RegExp(`no longer waiting: ${me.name} stopped the session before`)));
    await app.endingInterview;

    const item = (await app.harness.snapshot(InterviewsDoc, id, context))!.items[callId]!;

    assert.equal(item.status, "cancelled");
    assert.equal(item.by, me.name);
    assert.equal(item.reason, `${me.name} stopped the session before it was answered.`);
    await assert.rejects(
        app.answerInterview(id, callId, me, { action: "submit" }),
        refused(409, `This interview is no longer waiting: ${me.name} stopped the session before it was answered.`),
    );
});

test("a tab that reconnects is sent the card at its step now; an answer from before is refused", async () => {
    const id = await newSession(app);
    const me = owner(app);
    const tab = fakeTab(id, me);
    const asked = card(id, {}, `steps-reconnect-${++calls}`);

    await app.attach(tab.client);

    const shown = () => (tab.field("approvals") as ApprovalRequest[] | undefined)?.find((each) => each.id === asked.id)?.step;

    await until(() => shown() === asked.step(), "the card in the tab's view");
    const before = shown()!;

    // The link drops; meanwhile the card is asked again (a restart, a retry).
    app.detach(tab.client);
    const again = card(id, {}, asked.id);
    const now = again.step()!;

    assert.notEqual(now, before);

    const back = fakeTab(id, me);

    await app.attach(back.client);
    const view = back.events.find((each) => each.event === "view")!.data;

    assert.equal(view.full, true, "a reconnect reads the whole view again");
    assert.deepEqual(
        (view.approvals as ApprovalRequest[]).filter((each) => each.id === asked.id).map((each) => each.step),
        [now],
        "only the step that waits now",
    );
    await assert.rejects(app.answerApproval(asked.id, true, me, false, undefined, { step: before }), refused(409, /asked again since you saw it/));
    assert.equal(await app.answerApproval(asked.id, true, me, false, undefined, { step: now }), true);
    assert.equal((await again.answered).allow, true);
    app.detach(back.client);
});

test("a card for two guests with the quorum policy: each answers once, both yes allow it, and nobody else answers", async () => {
    const id = await newSession(app);
    const alex = app.config.addUser("Alex Q", "guest").user;
    const bea = app.config.addUser("Bea Q", "guest").user;
    const audience: ApprovalAudience = { people: [alex.id, bea.id], policy: "quorum", quorum: 2 };
    const asked = card(id, { audience });
    const step = asked.step()!;

    assert.equal(await app.answerApproval(asked.id, true, alex, false, undefined, { step }), true);
    assert.deepEqual(
        app.approvals.waiting(asked.id)?.votes?.map(({ by, allow }) => ({ by, allow })),
        [{ by: "Alex Q", allow: true }],
        "counted, and it waits for the other",
    );
    assert.equal(app.approvals.waiting(asked.id)?.step, step, "the same step");
    await assert.rejects(app.answerApproval(asked.id, false, alex, false, undefined, { step }), refused(409, "You answered this card already (yes)."));
    await assert.rejects(app.answerApproval(asked.id, true, owner(app), false, undefined, { step }), refused(403, "This card asks Alex Q, Bea Q."));
    await assert.rejects(app.answerApproval(asked.id, false, owner(app), false, undefined, { step }), refused(403, "This card asks Alex Q, Bea Q."));
    assert.throws(() => app.approvals.settle(asked.id, step, { allow: false, by: "Tuan", userId: owner(app).id }), refused(403, "This card asks other people: you are not one of them."));
    assert.equal(await app.answerApproval(asked.id, true, bea, false, undefined, { step }), true);
    assert.deepEqual(await asked.answered, { allow: true, by: "Alex Q, Bea Q" });
    await assert.rejects(app.answerApproval(asked.id, true, bea, false, undefined, { step }), refused(409, "This card is no longer waiting: Alex Q, Bea Q answered it already (yes)."));

    // One no where two yes are needed of two: it can no longer be allowed, so it is denied at once.
    const denied = card(id, { audience });

    assert.equal(await app.answerApproval(denied.id, false, bea, false, undefined, { step: denied.step() }), true);
    assert.deepEqual(await denied.answered, { allow: false, by: "Bea Q" });
});

test("first and all policies decide as they say; an audience given wrong fails the request", async () => {
    const id = await newSession(app);
    const alex = app.config.addUser("Alex P", "guest").user;
    const bea = app.config.addUser("Bea P", "guest").user;
    const people = [alex.id, bea.id];
    const first = card(id, { audience: { people, policy: "first" } });

    assert.equal(await app.answerApproval(first.id, false, bea, false, undefined, { step: first.step() }), true);
    assert.deepEqual(await first.answered, { allow: false, by: "Bea P" });

    const all = card(id, { audience: { people, policy: "all" } });

    assert.equal(await app.answerApproval(all.id, true, alex, false, undefined, { step: all.step() }), true);
    assert.ok(app.approvals.waiting(all.id) !== undefined, "one yes of two waits");
    assert.equal(await app.answerApproval(all.id, true, bea, false, undefined, { step: all.step() }), true);
    assert.equal((await all.answered).allow, true);

    const one = card(id, { audience: { people, policy: "all" } });

    assert.equal(await app.answerApproval(one.id, false, alex, false, undefined, { step: one.step() }), true);
    assert.equal((await one.answered).allow, false, "one no denies it");

    // More than half without a quorum: of three, two.
    const cara = app.config.addUser("Cara P", "guest").user;
    const majority = card(id, { audience: { people: [...people, cara.id], policy: "quorum" } });

    assert.equal(await app.answerApproval(majority.id, true, alex, false, undefined, { step: majority.step() }), true);
    assert.equal(await app.answerApproval(majority.id, false, bea, false, undefined, { step: majority.step() }), true);
    assert.ok(app.approvals.waiting(majority.id) !== undefined, "one yes, one no of three waits");
    assert.equal(await app.answerApproval(majority.id, true, cara, false, undefined, { step: majority.step() }), true);
    assert.deepEqual(await majority.answered, { allow: true, by: "Alex P, Cara P" });

    await assert.rejects(card(id, { audience: { people: [], policy: "first" } }).answered, /names one or more people/);
    await assert.rejects(card(id, { audience: { people: [alex.id, alex.id], policy: "first" } }).answered, /each once/);
    await assert.rejects(card(id, { audience: { people, policy: "most" as never } }).answered, /first, quorum or all/);
    await assert.rejects(card(id, { audience: { people, policy: "quorum", quorum: 3 } }).answered, /from 1 to 2/);
    await assert.rejects(card(id, { audience: { people, policy: "all" }, form: { type: "secret", name: "X", description: "" } }).answered, /yes or no alone/);
});
