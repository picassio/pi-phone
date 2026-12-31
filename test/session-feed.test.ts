// Sessions as drop-ins read them (PP-706): `host.sessions.list` with each one's state and what joins it to others,
// `host.sessions.on` (changed, removed, sent) told only of what its person may see, `host.sessions.relations` and
// `.lastLines`; and `host.data`, a drop-in's own data for each person.
import { type App, cleanUp, context, lastText, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { SessionEntry } from "../src/server/session-feed.ts";
import { SessionsDoc, SubagentsDoc } from "../src/server/docs.ts";
import { Projects } from "../src/server/projects.ts";
import { resetWork, workCounts } from "../src/server/work.ts";

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify(request);
    const { role, text } = lastText(request as never);

    if (/You are the subagent \\"([^\\]+)\\"/.test(all)) {
        return fauxAssistantMessage([fauxText("scouted")]);
    }

    if (role === "user" && text.endsWith("spawn scout")) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "scout", message: "Look around." })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(`The last words of ${text.slice(-20)}`)]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
});

after(async () => {
    await app?.close();
    cleanUp();
});

async function session(text = "hello", title?: string): Promise<ConversationId> {
    const { id } = await app.commands.createSession(owner(app), { cwd: work, ...(title === undefined ? {} : { title }) });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    return id;
}

const host = () => app.sessionControl;
const me = () => ({ person: owner(app).id });

test("list: each session and subagent with its state, folder, model, and what joins it to others; by scope", async () => {
    const lead = await session("spawn scout", "The lead");

    await until(async () => (await app.harness.snapshot(SubagentsDoc, lead, context))?.agents.scout?.answeredAt !== undefined, "the scout's answer", 20_000);
    await app.harness.waitForIdle(context);

    const { id: started } = await app.sessionControl.startLinked(lead, { cwd: work, message: "help", key: crypto.randomUUID(), title: "Helper" });

    await app.harness.waitForIdle(context);

    const entries = host().list(me(), {});
    const leadEntry = entries.find((entry) => entry.id === Number(lead))!;
    const scout = entries.find((entry) => entry.kind === "subagent" && entry.parent === Number(lead))!;
    const helper = entries.find((entry) => entry.id === started)!;

    assert.equal(leadEntry.kind, "session");
    assert.equal(leadEntry.title, "The lead");
    assert.equal(leadEntry.state, "idle");
    assert.equal(leadEntry.folder, work);
    assert.equal(leadEntry.model, "faux-1");
    assert.equal(typeof leadEntry.lastActivityAt, "number");
    assert.equal(scout.title, "scout");
    assert.equal(scout.state, "done");
    assert.equal(scout.asked, "Look around.");
    assert.equal(helper.startedFrom, Number(lead));

    // The same through a session's eyes: the person Pi works for there.
    assert.deepEqual(host().list(lead, {}).map((entry) => entry.id).sort(), entries.map((entry) => entry.id).sort());
    // Scopes: these ids, those in no board, a board's (none here).
    assert.deepEqual(host().list(me(), { scope: [started] }).map((entry) => entry.id), [started]);
    assert.ok(host().list(me(), { scope: "none" }).some((entry) => entry.id === started));
    assert.deepEqual(host().list(me(), { scope: "PP" }), []);
    assert.throws(() => host().list(me(), { scope: "pp" }), /board's key/);

    const { links } = host().relations(me());

    assert.ok(links.some((link) => link.kind === "subagent" && link.from === scout.id && link.to === Number(lead)));
    assert.ok(links.some((link) => link.kind === "started" && link.from === started && link.to === Number(lead)));
});

test("on: a change, a removal and a message between sessions, each told only to whom may see it", async () => {
    const one = await session("first");
    const { user: guest } = app.config.addUser("One session", "guest", [String(one)]);
    const mine: SessionEntry[] = [];
    const theirs: SessionEntry[] = [];
    const removed: unknown[] = [];
    const sent: unknown[] = [];
    const stops = [
        host().on(me(), "changed", (entry) => mine.push(entry as SessionEntry)),
        host().on({ person: guest.id }, "changed", (entry) => theirs.push(entry as SessionEntry)),
        host().on(me(), "removed", (gone) => removed.push(gone)),
        host().on(me(), "sent", (send) => sent.push(send)),
    ];
    const other = await session("second", "Not the guest's");

    await until(() => mine.some((entry) => entry.id === Number(other) && entry.title === "Not the guest's"), "the owner hears of it");
    assert.ok(!theirs.some((entry) => entry.id === Number(other)), "the guest never hears of a session they may not see");

    await app.commands.updateSession(other, owner(app), { archived: true });
    await until(() => removed.some((gone) => (gone as { id: number }).id === Number(other)), "it leaves the owner's list");

    await app.sessionControl.send(one, Number(other), "hello there", false, crypto.randomUUID());
    await until(() => sent.some((send) => (send as { from: number; to: number }).from === Number(one) && (send as { to: number }).to === Number(other)), "the message");
    assert.ok(host().relations(me()).sends.some((send) => send.from === Number(one) && send.to === Number(other)));
    assert.deepEqual(host().relations({ person: guest.id }).sends, [], "the guest sees one end only");

    for (const stop of stops) {
        stop();
    }

    assert.throws(() => host().on(me(), "nothing" as never, () => {}), /changed, removed, sent, routes or created/);
});

test("on created (PP-718): the sessions just made from another, once a beat, each once for each way it is joined; not what was there before", async () => {
    const lead = await session("hello", "Made from");
    const before = await session("hello", "There before");
    const { user: guest } = app.config.addUser("Only the lead", "guest", [String(lead)]);
    const mine: { id: number; forkOf?: number; startedFrom?: number; board?: { key: string; role: string }; lead?: number }[][] = [];
    const theirs: unknown[] = [];
    const stops = [host().on(me(), "created", (made) => mine.push(made as never)), host().on({ person: guest.id }, "created", (made) => theirs.push(made))];
    const heard = () => mine.flat();

    try {
        const { id: started } = await app.sessionControl.startLinked(lead, { cwd: work, message: "go", key: crypto.randomUUID(), title: "Made" });

        await until(() => heard().some((each) => each.id === started), "the started one");
        assert.deepEqual(heard().find((each) => each.id === started), { id: started, startedFrom: Number(lead) });
        assert.ok(mine.every((batch) => Array.isArray(batch) && batch.length > 0), "a list a beat");
        assert.ok(!heard().some((each) => each.id === Number(before) || each.id === Number(lead)), "not those made before it listened");

        // A session put in a board as a task a moment after it starts is heard again, with the board's main session.
        const main = await session("hello", "Main");
        const task = await session("hello", "Task");
        const group = (id: ConversationId, role: "lead" | "task") =>
            app.harness.commit(async (tx) => {
                (await tx.doc(SessionsDoc)).items[String(id)]!.group = { id: "project:FD", title: "FD · Feed", role };
            }, context);

        await group(main, "lead");
        await group(task, "task");
        await until(() => heard().some((each) => each.id === Number(task) && each.board?.role === "task"), "the task session");
        assert.deepEqual(heard().find((each) => each.id === Number(task)), { id: Number(task), board: { key: "FD", role: "task" }, lead: Number(main) });
        await new Promise((resolve) => setTimeout(resolve, 900));
        assert.equal(heard().filter((each) => each.id === started || each.id === Number(task)).length, 2, "each once");
        assert.deepEqual(theirs, [], "the guest sees none of them");
    } finally {
        for (const stop of stops) {
            stop();
        }
    }
});

/** A board's task run from `by` (task_run), its task session `task`: as `project-runs.ts` keeps it, the run's `reportTo`. */
function ranFrom(task: ConversationId, by: ConversationId, key: string): void {
    const boards = new Projects(app.dataDir, () => app.config.users.map((user) => ({ id: user.id, name: user.name, role: user.role })));
    const me = owner(app);
    const actor = { kind: "person" as const, person: { id: me.id, name: me.name, role: me.role } };

    try {
        boards.create(actor, { key, name: "Runs", folder: work });
        const run = boards.queueRun(actor, boards.createTask(actor, key, { title: "A task" }).ref, String(by));

        boards.setRun(run.id, { state: "done", conversationId: String(task), endedAt: Date.now() });
    } finally {
        boards.close();
    }
}

test("a task session names the session that ran its task (PP-718, the run's reportTo), heard as made, and only for whom may see it", async () => {
    const runner = await session("hello", "Runs tasks");
    const mine: { id: number; ranBy?: number }[][] = [];
    const stop = host().on(me(), "created", (made) => mine.push(made as never));

    try {
        const task = await session("hello", "FD-2 · a task");

        // As a run does: its session first, then the session in the board (the change the session list hears).
        ranFrom(task, runner, "RN");
        await app.harness.commit(async (tx) => {
            (await tx.doc(SessionsDoc)).items[String(task)]!.group = { id: "project:RN", title: "RN · Runs", role: "task" };
        }, context);
        await until(() => mine.flat().some((each) => each.id === Number(task) && each.ranBy === Number(runner)), "heard with the session that ran it");
        assert.equal(host().list(me(), { scope: [Number(task)] })[0]?.ranBy, Number(runner));
        assert.ok(host().relations(me()).links.some((link) => link.kind === "run" && link.from === Number(task) && link.to === Number(runner)));
        assert.equal(host().list(me(), { scope: [Number(runner)] })[0]?.ranBy, undefined, "not the other way");

        // A guest who may see the task session but not the one that ran it is not told of it.
        const { user: guest } = app.config.addUser("Only the task", "guest", [String(task)]);

        assert.equal(host().list({ person: guest.id }, {}).find((entry) => entry.id === Number(task))?.ranBy, undefined);
    } finally {
        stop();
    }
});

test("lastLines: the end of each session's last answer, read once and kept", async () => {
    const one = await session("tell me");
    const lines = await host().lastLines(me(), [Number(one), 999_999]);

    assert.match(lines[String(one)] ?? "", /The last words of/);
    assert.equal(lines["999999"], undefined, "no such session");
});

test("lastLines are kept across a restart: the list has them, and no session's context is read for one again (PP-739)", async () => {
    const dataDir = join(root, "feed-restart");
    const first = await openApp(scriptedModel(route), dataDir);
    let id = 0 as unknown as ConversationId;

    try {
        ({ id } = await first.commands.createSession(owner(first), { cwd: work }));
        await first.commands.configure(id, owner(first), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
        const { submissionId } = await first.commands.submit(id, owner(first), { text: "before the restart", requestId: crypto.randomUUID() });

        await (await first.harness.submission(submissionId, context))!.wait(context);
        await first.harness.waitForIdle(context);
        await until(() => first.sessionControl.list({ person: owner(first).id }, { scope: [Number(id)] })[0]?.lastLine !== undefined, "its last line in the list");
    } finally {
        await first.close();
    }

    const again = await openApp(scriptedModel(route), dataDir);

    try {
        resetWork();
        const entry = again.sessionControl.list({ person: owner(again).id }, { scope: [Number(id)] })[0];

        assert.match(entry?.lastLine ?? "", /The last words of/, "in the list at once");
        assert.match((await again.sessionControl.lastLines({ person: owner(again).id }, [Number(id)]))[String(id)] ?? "", /The last words of/);
        assert.equal(workCounts()["lines.read"] ?? 0, 0, "nothing read for it");
    } finally {
        await again.close();
    }
});

test("a last-lines file that does not read is as none: the app opens, the list works, a line is read again (PP-739)", async () => {
    const dataDir = join(root, "feed-broken-lines");

    mkdirSync(dataDir, { recursive: true });
    writeFileSync(join(dataDir, "last-lines.json"), '{"12": "cut sho');
    const broken = await openApp(scriptedModel(route), dataDir);

    try {
        const { id } = await broken.commands.createSession(owner(broken), { cwd: work });

        assert.doesNotThrow(() => broken.sessionControl.list({ person: owner(broken).id }, { scope: [Number(id)] }));
        await assert.doesNotReject(broken.sessionControl.lastLines({ person: owner(broken).id }, [Number(id)]), "no throw");
    } finally {
        await broken.close();
    }
});

test("host.data: a drop-in's own data for each person, as JSON, in its data folder, with limits", () => {
    const data = app.dataFor("grid");
    const person = owner(app).id;

    data.set(person, "loose", { s1: { x: 0, y: 20 } });
    assert.deepEqual(data.get(person, "loose"), { s1: { x: 0, y: 20 } });
    assert.deepEqual(data.keys(person), ["loose"]);
    assert.equal(data.get("someone-else", "loose"), undefined, "each person's own");
    assert.ok(existsSync(join(app.dataDir, "extension-data", "grid", "people", `${person}.json`)));
    data.remove(person, "loose");
    assert.equal(data.get(person, "loose"), undefined);
    assert.throws(() => data.set(person, "bad key", 1), /a key is 1 to 128/);
    assert.throws(() => data.set(person, "big", "x".repeat(300 * 1024)), /at most 256 KB/);
    assert.throws(() => data.set(person, "fn", () => 1), /a value is JSON/);
    assert.throws(() => app.dataFor("../up"), /no drop-in's name/);
});
