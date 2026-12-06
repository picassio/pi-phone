// `worktree: true` on spawn (PP-600, as task_run makes a task's worktree): the app makes a git worktree and branch from
// the parent's repository, the subagent works there, its report names the branch, and nothing removes it. A name taken
// already makes none; a folder outside git is refused with why. A spawn cut off by a restart after its commit runs again
// to its start, in the worktree it made.
import { cleanUpAll, context, lastText, newSession, openApp, owner, root, scriptedModel, until, type App } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { SqliteStorage } from "@earendil-works/pi-durable/storage/sqlite";
import { SubagentsDoc } from "../src/server/docs.ts";

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify(request);
    const { role, text: said } = lastText(request as never);
    const text = said.replace(/^\[from: [^\]]+\] /, "");
    const subagent = /You are the subagent \\"([^\\]+)\\"/.exec(all)?.[1];

    if (subagent !== undefined) {
        return role === "user" && text.startsWith("Note ")
            ? fauxAssistantMessage([fauxToolCall("write", { path: "note.txt", content: `${subagent}\n` })], { stopReason: "toolUse" })
            : fauxAssistantMessage([fauxText(`wrote the note, ${subagent}`)]);
    }

    const spawn = /^spawn (\S+)$/.exec(text);

    if (spawn !== null) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: spawn[1]!, message: `Note ${spawn[1]!}.`, worktree: true } as never)], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `tool said: ${text}` : "noted")]);
};

let app: App;
const open = () => openApp(scriptedModel(route), join(root, "subagent-worktree"));

before(async () => {
    app = await open();
});

after(() => cleanUpAll(() => app?.close()));

async function say(id: ConversationId, text: string): Promise<void> {
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
}

async function heard(id: ConversationId): Promise<string[]> {
    return (await (await app.harness.conversation(id, context))!.context(context)).messages
        .filter((message) => message.role === "user" || message.role === "toolResult")
        .map((message) => (typeof message.content === "string" ? message.content : (message.content as { text?: string }[]).map((part) => part.text ?? "").join("")));
}

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

/** A repository with one commit. */
function repository(name: string): string {
    const folder = join(root, name);

    mkdirSync(folder, { recursive: true });
    git(folder, "init", "-q", "-b", "main");
    git(folder, "config", "user.email", "test@example.com");
    git(folder, "config", "user.name", "Test");
    writeFileSync(join(folder, "README.md"), "# repo\n");
    git(folder, "add", "README.md");
    git(folder, "commit", "-q", "-m", "first");

    return folder;
}

test("spawn with worktree: true works in a worktree and branch of its own, and its report names the branch", async () => {
    const repo = repository("wt-repo");
    const id = await newSession(app, repo);

    await say(id, "spawn builder");
    const branch = `subagent/${id}-builder`;
    const folder = join(repo, ".worktrees", `subagent-${id}-builder`);

    await until(async () => (await heard(id)).some((each) => each.startsWith("[subagent builder answered")), "its report");
    const record = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.builder!;

    assert.deepEqual(record.worktree, { folder, branch });
    assert.equal(app.cwdOf(record.conversationId), folder);
    assert.equal(git(folder, "rev-parse", "--abbrev-ref", "HEAD"), branch);
    // Its work is there, not in the parent's folder.
    assert.equal(readFileSync(join(folder, "note.txt"), "utf8"), "builder\n");
    assert.ok(!existsSync(join(repo, "note.txt")));
    // Kept out of the repository's status.
    assert.equal(git(repo, "status", "--porcelain"), "");

    const said = await heard(id);

    assert.ok(said.some((each) => each.includes(`It works in its own git worktree: branch ${branch}, folder ${folder}.`)), said.join("\n"));
    assert.ok(said.some((each) => each.startsWith(`[subagent builder answered, no reply needed; its work is on branch ${branch}] wrote the note`)), said.join("\n"));

    // The same name again makes no second worktree.
    await say(id, "spawn builder");
    assert.ok((await heard(id)).some((each) => each === "builder already exists; use send."));
    assert.equal(git(repo, "worktree", "list").split("\n").length, 2);
});

test("a spawn with worktree: true cut off by a restart after its commit runs again to its start, on the same branch", async () => {
    const repo = repository("wt-replay");
    const id = await newSession(app, repo);
    const commit = SqliteStorage.prototype.commit;
    let held = false;

    // The server stops after the spawn's commit (its subagent, worktree and reporter written), before the call wrote
    // down its answer: that write fails, and a failed write stops the storage, as a crash would.
    SqliteStorage.prototype.commit = function (this: SqliteStorage, ...args: Parameters<typeof commit>) {
        const answer = args[0].flat().some((write) => write.type === "task" && write.value.memos !== undefined && Object.hasOwn(write.value.memos, "subagent.sent"));

        if (!answer || held) {
            return commit.apply(this, args);
        }

        held = true;

        return Promise.reject(new Error("the server stopped"));
    };

    try {
        await app.commands.submit(id, owner(app), { text: "spawn replayer", requestId: crypto.randomUUID() });
        await until(() => held, "the spawn's answer cut off");
        await app.close();
    } finally {
        SqliteStorage.prototype.commit = commit;
    }

    app = await open();
    const record = (await app.harness.snapshot(SubagentsDoc, id, context))!.agents.replayer!;
    const branch = `subagent/${id}-replayer`;

    assert.equal(record.worktree?.branch, branch, "the commit before the restart made it");
    // "replayer already exists; use send." would be wrong: the agent is the one this call made.
    const answered = async () => (await heard(id)).find((each) => each.startsWith("Started replayer") || each.startsWith("replayer already exists"));

    await until(async () => (await answered()) !== undefined, "the spawn's answer after the restart", 20_000);
    const answer = (await answered())!;

    assert.match(answer, /^Started replayer\./);
    assert.ok(answer.includes(`It works in its own git worktree: branch ${branch},`), answer);
    // One worktree: the run again took the one it made.
    assert.equal(git(repo, "worktree", "list").split("\n").length, 2);
    assert.deepEqual((await app.harness.snapshot(SubagentsDoc, id, context))!.agents.replayer!.worktree, record.worktree);
});

test("worktree: true outside a git repository is refused, and starts nothing", async () => {
    const folder = join(root, "wt-plain");

    mkdirSync(folder, { recursive: true });
    const id = await newSession(app, folder);

    await say(id, "spawn loose");
    assert.ok((await heard(id)).some((each) => /is not in a git repository with a commit, so worktree: true cannot be done/.test(each)));
    assert.equal((await app.harness.snapshot(SubagentsDoc, id, context))?.agents.loose, undefined);
});
