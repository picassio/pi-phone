// Lines that carry messages between sessions, with the answer coming back along them (PP-702, `session-routes.ts`):
// one message out at a time to each session, each in a run of its own; its answer back once; stops and failures told;
// taken back; cut lines stay cut for Pi; and a storm of dozens of messages, each answered exactly once, to its sender,
// across a restart of the router.
import { type App, cleanUp, context, lastText, openApp, owner, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Projects } from "../src/server/projects.ts";
import { SessionRoutes } from "../src/server/session-routes.ts";

/** Runs that wait until the test lets them go: a message whose first line says "hold". */
let gate: { open: Promise<void>; release: () => void } | undefined;
const hold = () => {
    let release = () => {};
    const open = new Promise<void>((resolve) => {
        release = resolve;
    });

    gate = { open, release };

    return gate;
};

const route: FauxResponseStep = async (request) => {
    const last = lastText(request as never);
    const role = last.role;
    const text = last.text.replace(/^\[via [^\]]*\] /, "");

    if (role === "user" && text.includes("fail now")) {
        return fauxAssistantMessage([], { stopReason: "error", errorMessage: "Invalid request: the account's weekly limit is spent" });
    }

    if (role === "user" && text.includes("hold") && gate !== undefined) {
        await gate.open;
    }

    // A message along a line: the answer names it, so each can be traced back to its message.
    const along = /^(.*?)\n\n\(Message (\d+), along the grid's line from #(\d+)/s.exec(text);

    if (role === "user" && along !== null) {
        return fauxAssistantMessage([fauxText(`answered ${along[2]}: ${along[1]!.slice(0, 60)}`)]);
    }

    return fauxAssistantMessage([fauxText(`ok: ${text.slice(-30)}`)]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
    app.config.sessionSendLimit = null;
});

after(async () => {
    gate?.release();
    await app?.close();
    cleanUp();
});

async function session(text: string): Promise<ConversationId> {
    const { id } = await app.commands.createSession(owner(app), { cwd: work, title: text });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    return id;
}

/** The messages people (and sessions, `via`) sent a session, in order, as its transcript has them. */
const userTexts = async (id: ConversationId) => (await app.transcripts.allEntries(id, false)).flatMap((entry) => (entry.kind === "user" ? [entry.text] : []));
const me = () => ({ person: owner(app).id });
const count = (texts: string[], pattern: RegExp) => texts.filter((text) => pattern.test(text)).length;

test("a line whose answers come back: the message waits its turn, runs alone, and its answer comes back once", async () => {
    const a = await session("lead A");
    const b = await session("worker B");
    const control = app.sessionControl;

    await control.connect(me(), Number(a), Number(b), true);
    assert.deepEqual(control.lineTo(a, Number(b)), { replies: true });

    // Three at once: each goes in a run of its own, in order; each answer to its own message.
    const ids: number[] = [];

    for (const words of ["first job", "second job", "third job"]) {
        ids.push(await control.send(a, Number(b), words, false, crypto.randomUUID()));
    }

    await until(() => ids.every((id) => app.sessionRoutes.message(id)?.state === "answered"), "three answers", 30_000);
    await app.harness.waitForIdle(context);

    const atB = await userTexts(b);
    const atA = await userTexts(a);

    for (const [index, words] of ["first job", "second job", "third job"].entries()) {
        assert.equal(count(atB, new RegExp(`${words}[^]*Message ${ids[index]}, along the grid's line from #${String(a)}`)), 1, `B got ${words} once`);
        assert.equal(count(atA, new RegExp(`Answer from #${String(b)} to your message ${ids[index]} [^]*answered ${ids[index]}: ${words}`)), 1, `A got the answer to ${words} once`);
    }

    // Each in a run of its own: B's answers are one for each, never one for several.
    const answers = (await app.transcripts.allEntries(b, false)).flatMap((entry) => (entry.kind === "assistant" ? [JSON.stringify(entry)] : []));

    for (const id of ids) {
        assert.equal(answers.filter((text) => text.includes(`answered ${id}:`)).length, 1);
    }

    const view = control.routes(me());

    assert.equal(view.lines.length, 1);
    assert.ok(ids.every((id) => view.messages.some((message) => message.id === id && message.answer?.startsWith(`answered ${id}`))));
});

test("a line without answers notes the message, which goes as any does; the person's own message is theirs", async () => {
    const a = await session("notes A");
    const b = await session("notes B");
    const control = app.sessionControl;

    await control.connect(me(), Number(a), Number(b), false);
    const id = await control.send(a, Number(b), "just so you know", false, crypto.randomUUID());

    await until(async () => (await userTexts(b)).some((text) => text.includes("just so you know")), "the message");
    const noted = control.routes(me()).messages.find((message) => message.from === Number(a) && message.to === Number(b));

    assert.equal(noted?.state, "sent");
    assert.equal(noted?.submission, id);
    assert.equal(noted?.wants, false);

    await control.send(me(), Number(b), "from the person", false, crypto.randomUUID());
    await until(async () => (await userTexts(b)).some((text) => text === "from the person"), "the person's own words, with no via");
});

test("a stopped run tells the sender, holds the rest until the session runs again; a failed one says why", async () => {
    const a = await session("stop A");
    const b = await session("stop B");
    const control = app.sessionControl;

    await control.connect(me(), Number(a), Number(b), true);
    const held = hold();
    const first = await control.send(a, Number(b), "hold this one", false, crypto.randomUUID());
    const second = await control.send(a, Number(b), "after the stop", false, crypto.randomUUID());

    await until(() => app.sessionRoutes.message(first)?.state === "delivered" && app.isBusy(b), "the first delivered");
    assert.equal(app.sessionRoutes.message(second)?.state, "waiting", "the second waits on the line, not in B's queue");
    await app.commands.abort(b, owner(app));
    held.release();
    gate = undefined;
    await until(() => app.sessionRoutes.message(first)?.state === "stopped", "stopped");
    await until(async () => (await userTexts(a)).some((text) => text.includes(`was stopped before it answered your message ${first}`)), "A told");
    assert.ok(control.routes(me()).held.includes(Number(b)));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(app.sessionRoutes.message(second)?.state, "waiting", "held while B stands stopped");

    // The person lets them go.
    await control.release(me(), Number(b));
    await until(() => app.sessionRoutes.message(second)?.state === "answered", "the second answered", 30_000);

    const failing = await control.send(a, Number(b), "fail now", false, crypto.randomUUID());

    await until(() => app.sessionRoutes.message(failing)?.state === "failed", "failed", 30_000);
    await until(async () => (await userTexts(a)).some((text) => text.includes(`run failed before it answered your message ${failing}`)), "A told why");
});

test("a message is taken back: never seen when it waited; its session told when it had it", async () => {
    const a = await session("back A");
    const b = await session("back B");
    const control = app.sessionControl;

    await control.connect(me(), Number(a), Number(b), true);
    const held = hold();
    const first = await control.send(a, Number(b), "hold for a while", false, crypto.randomUUID());
    const second = await control.send(a, Number(b), "never seen", false, crypto.randomUUID());

    await until(() => app.sessionRoutes.message(first)?.state === "delivered", "the first delivered");

    const back = await control.unsend(a, Number(b), second);

    assert.equal(back.text, "never seen");
    assert.notEqual(back.read, true);
    assert.equal(app.sessionRoutes.message(second)?.state, "withdrawn");

    // The person takes the first back while B works on it: B is told, A hears it will not come.
    await control.withdraw(me(), first);
    held.release();
    gate = undefined;
    await until(async () => (await userTexts(b)).some((text) => text.includes(`Nobody waits for your answer to message ${first}`)), "B told");
    await until(async () => (await userTexts(a)).some((text) => text.includes(`Your message ${first} to #${String(b)}`) && text.includes("taken back")), "A told");
    await app.harness.waitForIdle(context);
    assert.ok(!(await userTexts(b)).some((text) => text.includes("never seen")));
    assert.ok(!(await userTexts(a)).some((text) => text.includes(`to your message ${first} `)), "no answer comes for a message taken back");
    await assert.rejects(control.unsend(a, Number(b), first), /withdrawn already: there is nothing to take back/);
});

test("a cut line stays cut for Pi; only a person draws it again", async () => {
    const a = await session("cut A");
    const b = await session("cut B");
    const control = app.sessionControl;
    const line = await control.connect(me(), Number(a), Number(b), true);

    await control.cut(me(), line.id);
    assert.equal(control.lineTo(a, Number(b)), undefined);
    await assert.rejects(control.connect(a, Number(a), Number(b), true), /cut the line/);
    await control.connect(me(), Number(a), Number(b), true);
    assert.deepEqual(control.lineTo(a, Number(b)), { replies: true });
    assert.equal(app.sessionRoutes.isCut(Number(a), Number(b)), false);
    await assert.rejects(control.connect(me(), Number(a), Number(a), true), /two sessions/);
});

/** A board's task run from `by` (task_run), its task session `task`: as `project-runs.ts` keeps it, the run's `reportTo`. */
function ranFrom(task: ConversationId, by: ConversationId, key: string): void {
    const boards = new Projects(app.dataDir, () => app.config.users.map((user) => ({ id: user.id, name: user.name, role: user.role })));
    const mine = owner(app);
    const actor = { kind: "person" as const, person: { id: mine.id, name: mine.name, role: mine.role } };

    try {
        boards.create(actor, { key, name: "Runs", folder: work });
        const run = boards.queueRun(actor, boards.createTask(actor, key, { title: "A task" }).ref, String(by));

        boards.setRun(run.id, { state: "done", conversationId: String(task), endedAt: Date.now() });
    } finally {
        boards.close();
    }
}

const replyTo = (b: ConversationId, id: number) => new RegExp(`\\[reply from #${String(b)} "[^"]*" to your message ${id} \\(`);
const settle = async () => {
    await app.harness.waitForIdle(context);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await app.harness.waitForIdle(context);
};

test("session_send to a task session the sender ran: its answer comes back once, and wakes the idle sender; a later run's does not (PP-722)", async () => {
    const a = await session("orchestrator A");
    const b = await session("task B");
    const control = app.sessionControl;

    ranFrom(b, a, "RA");
    assert.equal(control.repliesByDefault(a, Number(b)), true, "A ran B's task");
    assert.equal(control.repliesByDefault(b, Number(a)), false, "not the other way");

    const before = (await app.transcripts.allEntries(a, false)).filter((entry) => entry.kind === "assistant").length;
    const key = crypto.randomUUID();
    const id = await control.send(a, Number(b), "fix the build", false, key);

    await until(async () => (await userTexts(a)).some((text) => replyTo(b, id).test(text)), "the reply", 30_000);
    // A retried call finds the first: still one reply.
    assert.equal(await control.send(a, Number(b), "fix the build", false, key), id);
    await settle();

    const atA = await userTexts(a);
    const replies = atA.filter((text) => replyTo(b, id).test(text));

    assert.equal(replies.length, 1, "exactly one reply");
    assert.match(replies[0]!, /^\[via session #\d+ "task B"\] \[reply from #\d+ "task B" to your message \d+ \("fix the build"\)\]\n\nok: fix the build/);
    assert.equal(app.sessionRoutes.reply(id)?.state, "answered");
    assert.ok((await app.transcripts.allEntries(a, false)).filter((entry) => entry.kind === "assistant").length > before, "the idle sender woke and answered");

    // B's next run, from its person: nothing comes back.
    const { submissionId } = await app.commands.submit(b, owner(app), { text: "an unrelated job", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await settle();
    assert.equal(count(await userTexts(a), new RegExp(`\\[reply from #${String(b)} `)), 1, "no reply for a run it did not start");
});

test("replies: false brings nothing back; along a line with replies one answer comes, not two; along one without, one reply (PP-722)", async () => {
    const a = await session("lead R");
    const b = await session("task R");
    const control = app.sessionControl;

    ranFrom(b, a, "RB");
    const quiet = await control.send(a, Number(b), "no answer wanted", false, crypto.randomUUID(), false);

    await until(async () => (await userTexts(b)).some((text) => text.includes("no answer wanted")), "B got it");
    await settle();
    assert.equal(count(await userTexts(a), replyTo(b, quiet)), 0);
    assert.equal(app.sessionRoutes.reply(quiet), undefined);

    // A line whose answers come back: its answer, and no reply besides.
    const line = await control.connect(me(), Number(a), Number(b), true);
    const along = await control.send(a, Number(b), "along the line", false, crypto.randomUUID());

    await until(() => app.sessionRoutes.message(along)?.state === "answered", "answered along the line", 30_000);
    await settle();
    const atA = await userTexts(a);

    assert.equal(count(atA, new RegExp(`Answer from #${String(b)} to your message ${along} `)), 1);
    assert.equal(count(atA, new RegExp(`\\[reply from #${String(b)} `)), 0, "no reply besides the line's answer");

    // A line without answers: the message is noted there, and its reply comes once.
    await control.connect(me(), Number(a), Number(b), false);
    assert.equal(control.lineTo(a, Number(b))?.replies, false);
    const noted = await control.send(a, Number(b), "noted job", false, crypto.randomUUID());

    await until(async () => (await userTexts(a)).some((text) => replyTo(b, noted).test(text)), "the reply", 30_000);
    await settle();
    assert.equal(count(await userTexts(a), new RegExp(`\\[reply from #${String(b)} `)), 1);
    assert.equal(control.routes(me()).messages.find((message) => message.submission === noted)?.state, "sent");
    await control.cut(me(), line.id);
});

test("a message taken back with session_unsend gets no reply; the one before it does (PP-722)", async () => {
    const a = await session("lead U");
    const control = app.sessionControl;
    // Started by A (session_start): its answers come back by default too.
    const { id: started } = await control.startLinked(a, { cwd: work, message: "hello there", key: crypto.randomUUID(), title: "helper U" });
    const b = started as unknown as ConversationId;

    await app.commands.configure(b, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    await settle();
    assert.equal(control.repliesByDefault(a, started), true, "A started B");

    const held = hold();
    const first = await control.send(a, started, "hold the first", false, crypto.randomUUID());

    await until(() => app.isBusy(b), "B works on the first");
    const second = await control.send(a, started, "taken back", false, crypto.randomUUID());
    const back = await control.unsend(a, started, second);

    assert.equal(back.text, "taken back");
    assert.equal(app.sessionRoutes.reply(second)?.state, "withdrawn");
    held.release();
    gate = undefined;
    await until(async () => (await userTexts(a)).some((text) => replyTo(b, first).test(text)), "the first's reply", 30_000);
    await settle();

    const atA = await userTexts(a);

    assert.equal(count(atA, replyTo(b, first)), 1);
    assert.equal(count(atA, new RegExp(`to your message ${second} `)), 0, "none for the message taken back");
    assert.ok(!(await userTexts(b)).some((text) => text.includes("taken back")), "B never saw it");
});

test("a storm: dozens of messages among four sessions, across a restart of the router, each answered exactly once to its sender", async () => {
    const sessions = [await session("storm 1"), await session("storm 2"), await session("storm 3"), await session("storm 4")];
    const control = app.sessionControl;

    for (const [i, a] of sessions.entries()) {
        for (const b of sessions.slice(i + 1)) {
            await control.connect(me(), Number(a), Number(b), true);
        }
    }

    const sent: { id: number; from: ConversationId; to: ConversationId; words: string }[] = [];

    await Promise.all(
        Array.from({ length: 36 }, async (_, index) => {
            const from = sessions[index % 4]!;
            const to = sessions[(index + 1 + (index % 3)) % 4]!;
            const words = `storm job ${index}`;
            const id = await control.send(from, Number(to), words, false, crypto.randomUUID());

            sent.push({ id, from, to, words });
        }),
    );

    // Part way, the router stops and one of a new process starts on its file, as after a restart: it watches what is out
    // again, delivers what waits, and must send nothing twice.
    await until(() => sent.filter((each) => app.sessionRoutes.message(each.id)?.state === "answered").length >= 6, "some answers first", 60_000);
    app.sessionRoutes.close();
    const second = new SessionRoutes(app, app.dataDir);

    second.start();

    try {
        await until(() => sent.every((each) => second.message(each.id)?.state === "answered"), "every answer", 120_000);
    } finally {
        second.close();
    }

    await app.harness.waitForIdle(context);

    for (const target of sessions) {
        const texts = await userTexts(target);

        for (const each of sent) {
            if (each.to === target) {
                assert.equal(count(texts, new RegExp(`${each.words}\\n\\n\\(Message ${each.id},`)), 1, `#${String(target)} got message ${each.id} once`);
            }

            const answers = count(texts, new RegExp(`to your message ${each.id} \\(`));

            assert.equal(answers, each.from === target ? 1 : 0, `answer ${each.id} reached its sender once, and no one else`);
        }
    }
});
