// A subagent made a session of its own (PP-697): session_fork without a message forks a session or a subagent to its
// end, last answer kept, after the person's card. The new session is listed, works in the subagent's folder (its own
// worktree too) on its model, thinking level and tools, with its full context (a compaction's summary too) and its
// library pins; its prompt has none of the subagent's instructions and it reports to nobody. The subagent stays as it
// is. Refused while it works, for someone without the rights, and for someone invited to one session.
import { cleanUpAll, context, lastText, modelTexts, newSession, openApp, owner, root, say, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { type FauxResponseStep, getCurrentSystemMessage } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { type ConversationId, LiveDoc } from "@earendil-works/pi-durable";
import { SubagentsDoc } from "../src/server/docs.ts";
import { libraryFiles } from "../src/server/library.ts";

/** A command that prints nothing and never ends by itself. */
const HANG = "exec tail -f /dev/null";
/** The session the self-fork asks about, set by its test. */
let self = 0;
/** Every request's system prompt as the model gets it (the system messages' sections, each its newest), newest last. */
const requests: string[] = [];

const route: FauxResponseStep = (request) => {
    // A transcript's system messages are changes: an old "You are the subagent" stays in the request's history, its
    // section cleared by a later one.
    const all = JSON.stringify(getCurrentSystemMessage((request as { messages: Parameters<typeof getCurrentSystemMessage>[0] }).messages) ?? {});
    const { role, text: said } = lastText(request as never);
    const text = said.replace(/^\[from: [^\]]+\] /, "");
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    requests.push(all);

    if (subagent !== undefined) {
        if (role === "user" && text.startsWith("Hang")) {
            return fauxAssistantMessage([fauxToolCall("bash", { command: HANG })], { stopReason: "toolUse" });
        }

        return fauxAssistantMessage([fauxText(`final answer of ${subagent}`)]);
    }

    const spawn = /^(spawn|hang|tree) (\S+)$/.exec(text);

    if (role === "user" && spawn !== null) {
        const [, how, name] = spawn;

        return fauxAssistantMessage(
            [fauxToolCall("subagent", { action: "spawn", name: name!, message: how === "hang" ? "Hang on." : `Research ${name!}.`, ...(how === "tree" ? { worktree: true } : {}) } as never)],
            { stopReason: "toolUse" },
        );
    }

    const split = /^split (\d+)$/.exec(text);

    if (role === "user" && split !== null) {
        return fauxAssistantMessage([fauxToolCall("session_fork", { session: Number(split[1]), title: "Research, on its own", reason: "the owner wants it as a session" })], { stopReason: "toolUse" });
    }

    if (role === "user" && text === "fork me to the end") {
        return fauxAssistantMessage([fauxToolCall("session_fork", { session: self, reason: "a branch" })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : `echo: ${text}`)]);
};

const data = join(root, "subagent-split");
let app: App;

before(async () => {
    app = await openApp(scriptedModel(route), data);
    // Only a stop ends the hanging call here, not the quiet limit of commands (PP-569).
    app.config.commandQuietMinutes = 0;
});

after(() => cleanUpAll(() => app?.close()));

const agent = async (id: ConversationId, name: string) => (await app.harness.snapshot(SubagentsDoc, id, context))?.agents[name];
const entries = async (id: ConversationId) => (await (await app.conversation(id)).entries({}, 500, undefined, context)).items;
const view = async (id: ConversationId) => (await app.harness.conversation(id, context))!.context(context);
const offered = async (id: ConversationId) => (await (await app.conversation(id)).agent(context)).tools.map((tool) => tool.name);
const reports = async (id: ConversationId) => (await modelTexts(app, id)).filter((each) => each.includes("[subagent ")).length;

/** A session that spawned `name`, once the subagent answered and both are idle (`hang`: once its call hangs): the session and the subagent. */
async function spawned(ask: string, cwd?: string): Promise<{ session: ConversationId; sub: ConversationId }> {
    const session = await newSession(app, cwd);
    const name = ask.split(" ")[1]!;

    await say(app, session, ask);
    await until(async () => (await agent(session, name)) !== undefined, "its record");
    const sub = (await agent(session, name))!.conversationId;

    if (ask.startsWith("hang ")) {
        await until(async () => (await app.harness.snapshot(LiveDoc, sub, context))?.tools?.some((tool) => tool.status === "running") === true, "its hanging call");

        return { session, sub };
    }

    await until(async () => (await reports(session)) > 0 && !app.isBusy(sub) && !app.isBusy(session), "its answer, reported", 20_000);

    return { session, sub };
}

test("a subagent made a session of its own: listed, its whole history to its end, its folder, model and tools, none of a subagent's prompt, reporting to nobody; the subagent stays", async () => {
    const { session, sub } = await spawned("spawn researcher");

    // Its own model and thinking level, as a spawn's model may be.
    await (await app.harness.conversation(sub, context))!.configure({ model: { provider: "faux", modelId: "faux-2" }, thinkingLevel: "low" }, context);
    // A library skill pinned to the session it works for: the subagent has it, and so does the new session.
    app.library.save("skill", "split-skill", libraryFiles("skill", "split-skill", { files: { "SKILL.md": "---\nname: split-skill\ndescription: A skill for the split test.\n---\nDo it.\n" } }));
    app.library.setPin("skill", "split-skill", { scope: "session", target: String(session) }, true);
    assert.ok(app.libraryPinned(sub).some((item) => item.name === "split-skill"));

    const before = { entries: (await entries(sub)).length, reports: await reports(session) };
    const made = (await app.commands.forkToEnd(sub, owner(app), { title: "Researcher alone" })).id;
    const meta = app.sessionMeta(made);

    // Listed as an ordinary session, forked from the subagent at its newest entry.
    assert.equal(meta?.title, "Researcher alone");
    assert.equal(meta?.forkedFrom?.id, Number(sub));
    assert.equal(meta?.forkedFrom?.entryId, Number((await entries(sub))[0]!.id));
    assert.ok(app.sessions(owner(app)).some((each) => each.id === Number(made)));
    assert.equal(app.parentOf(made), undefined, "no subagent of anyone's");

    // Its whole history to its end: the request and the last answer.
    const texts = (await modelTexts(app, made)).join("\n");

    assert.match(texts, /Research researcher\./);
    assert.match(texts, /final answer of researcher/);
    assert.match((await modelTexts(app, made)).at(-1)!, /final answer of researcher/, "the last answer is its end");

    // Its folder, model, thinking level; the subagent's step tool gone, the subagent tool its own.
    const state = await app.agentState(made);

    assert.equal(app.cwdOf(made), app.cwdOf(sub));
    assert.deepEqual(state?.model, { provider: "faux", modelId: "faux-2" });
    assert.equal(state?.thinkingLevel, "low");
    assert.ok(!(state?.instructions ?? "").includes("You are the subagent"), "none of a subagent's instructions");
    assert.ok((await offered(sub)).includes("subagent_step"));
    assert.ok(!(await offered(sub)).includes("subagent"));
    assert.ok(!(await offered(made)).includes("subagent_step"), "no step tool");
    assert.ok((await offered(made)).includes("subagent"), "it spawns subagents of its own, as a session does");
    assert.ok(app.libraryPinned(made).some((item) => item.name === "split-skill" && item.pin.scope === "session" && item.pin.target === String(made)));

    // Pi there answers as a session's Pi, and the session the subagent worked for hears nothing of it.
    requests.length = 0;
    await say(app, made, "after the split");
    await app.harness.waitForIdle(context);
    assert.match((await modelTexts(app, made)).at(-1)!, /echo: after the split/);
    assert.ok(requests.length > 0 && requests.every((each) => !each.includes("You are the subagent")), "no subagent prompt in its requests");
    assert.equal(await reports(session), before.reports, "no report to the subagent's session");

    // The subagent is as it was, still its session's.
    assert.equal((await entries(sub)).length, before.entries, "its history as it was");
    assert.equal((await agent(session, "researcher"))?.conversationId, sub);
    assert.equal(app.parentOf(sub), session);
    assert.match((await app.agentState(sub))?.instructions ?? "", /^You are the subagent "researcher"/);

    // The session search counts it with the subagent's session, and the session's removal waits for it.
    await app.commands.updateSession(session, owner(app), { archived: true });
    const [plan] = await app.sessionRemoval.plan(owner(app), [Number(session)]);

    assert.equal(plan?.stays, "fork");
    assert.deepEqual(plan?.forkTitles, ["Researcher alone"]);
});

test("session_fork without a message makes a subagent a session after the person's card; it is refused at once while it works, and goes once it is stopped", async () => {
    const { session, sub } = await spawned("hang sleeper");
    const control = app.sessionControl;

    assert.ok(app.isBusy(sub));
    assert.throws(() => control.checkFork(session, Number(sub), undefined), /#\d+ is working: wait until it is idle, or stop it, then fork it\./);
    await assert.rejects(app.commands.forkToEnd(sub, owner(app), {}), /The subagent sleeper is working: wait until it is idle, or stop it, then fork it\./);
    assert.throws(() => control.checkFork(session, Number(sub), 1), /A subagent is forked to its end only: leave message out\./);

    await app.commands.abort(sub, owner(app));
    await until(() => !app.isBusy(sub) && !app.isBusy(session), "stopped");
    const count = app.sessions(owner(app)).length;

    // The card says what it does; a no changes nothing.
    const ask = async (allow: boolean) => {
        const { submissionId } = await app.commands.submit(session, owner(app), { text: `split ${Number(sub)}`, requestId: crypto.randomUUID() });

        await until(() => app.approvals.forConversation(session).length > 0, "the card");
        const card = app.approvals.forConversation(session)[0]!;

        await app.answerApproval(card.id, allow, owner(app));
        await (await app.harness.submission(submissionId, context))!.wait(context);
        await app.harness.waitForIdle(context);

        return { card, said: (await modelTexts(app, session)).filter((each) => each.includes("Forked #") || each.includes("said no")).at(-1) ?? "" };
    };
    const refused = await ask(false);

    assert.match(refused.card.subject, /^Make the subagent “sleeper” #\d+ of #\d+ “.*” · idle · .* a session of its own, with its whole history$/);
    assert.match(refused.said, /said no: nothing was forked/);
    assert.equal(app.sessions(owner(app)).length, count);

    const allowed = await ask(true);
    const made = Number(/as #(\d+)/.exec(allowed.said)![1]) as unknown as ConversationId;

    assert.match(allowed.said, /It has the whole history, to its end/);
    assert.equal(app.sessionMeta(made)?.title, "Research, on its own");
    // Its stopped call is in its history, with its result: the session goes on from there.
    assert.match((await modelTexts(app, made)).join("\n"), /tail -f \/dev\/null/);
});

test("this session forked to its end from its own run is refused at once, with what to do instead", async () => {
    const session = await newSession(app);

    self = Number(session);
    await say(app, session, "fork me to the end");
    await app.harness.waitForIdle(context);
    assert.match((await modelTexts(app, session)).join("\n"), /This session is working, on this very call: fork it before one of the person's messages \(message\)/);
    assert.equal(app.approvals.forConversation(session).length, 0, "no card");
});

test("a session forked to its end keeps every message and its last answer; the session stays as it is", async () => {
    const caller = await newSession(app);
    const other = await newSession(app);

    // Pi acts for the person whose message led to its work.
    await say(app, caller, "hello");
    await say(app, other, "first ask");
    await say(app, other, "second ask");
    await app.harness.waitForIdle(context);
    const made = (await app.sessionControl.fork(caller, Number(other), undefined, "Both asks")).id as unknown as ConversationId;
    const people = async (id: ConversationId) => (await app.transcripts.allEntries(id, false)).flatMap((entry) => (entry.kind === "user" ? [entry.text] : []));

    assert.equal(app.sessionMeta(made)?.title, "Both asks");
    assert.deepEqual(await people(made), ["first ask", "second ask"]);
    assert.match((await modelTexts(app, made)).at(-1)!, /echo: second ask/);
    assert.deepEqual(await people(other), ["first ask", "second ask"]);
});

test("a subagent whose history has a compaction: the new session has its summary and the same context", async () => {
    const { sub } = await spawned("spawn summarized");

    await app.commands.compact(sub, owner(app), undefined);
    await until(async () => (await entries(sub)).some((entry) => entry.kind === "pi.compaction"), "its compaction", 20_000);
    await until(() => !app.isBusy(sub), "idle");
    const made = (await app.commands.forkToEnd(sub, owner(app), {})).id;
    const shape = (messages: readonly { role: string; content: unknown }[]) => messages.filter((message) => message.role !== "system").map((message) => JSON.stringify([message.role, message.content]));
    const theirs = await view(sub);
    const mine = await view(made);

    assert.ok(mine.head !== undefined, "the compaction's head");
    assert.equal(mine.head?.kind, theirs.head?.kind);
    assert.deepEqual(shape(mine.messages), shape(theirs.messages));
    assert.match(app.sessionMeta(made)?.title ?? "", / · summarized$/, "its session's title and its name");
});

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("a subagent in a worktree of its own: the new session works in that folder, and nothing removes the worktree", async () => {
    const repo = join(root, "split-repo");

    mkdirSync(repo, { recursive: true });
    git(repo, "init", "-q", "-b", "main");
    git(repo, "config", "user.email", "test@example.com");
    git(repo, "config", "user.name", "Test");
    writeFileSync(join(repo, "README.md"), "# repo\n");
    git(repo, "add", "README.md");
    git(repo, "commit", "-q", "-m", "first");

    const { session, sub } = await spawned("tree builder", repo);
    const folder = (await agent(session, "builder"))!.worktree!.folder;
    const made = (await app.commands.forkToEnd(sub, owner(app), {})).id;

    assert.equal(app.cwdOf(made), folder);
    assert.equal(app.sessionMeta(made)?.cwd, folder);
    assert.equal(app.sessionMeta(made)?.worktree, undefined, "the worktree stays nobody's to remove with a session");

    await app.commands.updateSession(session, owner(app), { archived: true });
    const [plan] = await app.sessionRemoval.plan(owner(app), [Number(session)]);

    assert.equal(plan?.stays, "fork", "the session it came from stays while the new one reads it");
    assert.ok(existsSync(folder));
});

test("who may not start a session may not make one of a subagent: someone invited to one session, a viewer, someone who cannot see it", async () => {
    const { session, sub } = await spawned("spawn guarded");
    const other = await newSession(app);
    const { user: elsewhere } = app.config.addUser("Elsewhere", "guest", [String(other)]);
    const { user: invited } = app.config.addUser("Invited", "guest", [String(session)]);
    const { user: viewer } = app.config.addUser("Viewer", "viewer");
    const count = app.sessions(owner(app)).length;

    await assert.rejects(app.commands.forkToEnd(sub, elsewhere, {}), /not shared with you/);
    await assert.rejects(app.commands.forkToEnd(sub, invited, {}), /invited to one session and cannot start new ones/);
    await assert.rejects(app.commands.forkToEnd(sub, viewer, {}), /not steer Pi/);
    await assert.rejects(app.commands.forkToEnd(999_999 as unknown as ConversationId, owner(app), {}), /Only sessions and subagents can be forked/);
    assert.equal(app.sessions(owner(app)).length, count);
});
