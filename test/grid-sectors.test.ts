// A grid's sectors, cells, guardrails, Freeze and Kill (PP-723, after Kurowire's; `src/extensions-bundled/grid.ts`, the
// app's `session-freeze.ts` and `place-worktrees.ts`): a sector is a git worktree of the project on sector/<name> whose
// sessions work there, and closing it keeps its branch; a cell's Tell everyone reaches each of its sessions once; the
// guardrails refuse a start, one past the most sessions, a merge, with a clear message; Freeze starts no new run and holds
// what one session sends another until Undo; and the kill switch names what it stops, then stops every run.
import { type App, cleanUp, context, lastText, modelTexts, openApp, owner, root, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import { Projects } from "../src/server/projects.ts";

// A person's message `tool {"tool": …, "args": …}` makes Pi call that tool; its result comes back as `result: …`.
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);
    // The person's request, in the last messages from people, whatever the Grid's note for the session (PP-723) says by it.
    const trailing: string[] = [];

    for (const message of [...(request as { messages: { role: string; content: unknown }[] }).messages].reverse()) {
        // What came since Pi's last turn: the person's message, and the app's notes by it (a folder that changed).
        if (message.role === "assistant" || message.role === "toolResult") {
            break;
        }

        const content = message.content;

        trailing.push(...(typeof content === "string" ? [content] : Array.isArray(content) ? (content as { type: string; text?: string }[]).flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : [])) : []));
    }

    const asked = trailing.find((each) => each.startsWith("tool "));

    if (asked !== undefined) {
        const { tool, args } = JSON.parse(asked.slice("tool ".length)) as { tool: string; args: Record<string, unknown> };

        return fauxAssistantMessage([fauxToolCall(tool, args as never)], { stopReason: "toolUse" });
    }

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText(`result: ${text}`)]);
    }

    return fauxAssistantMessage([fauxText(`answered: ${text.slice(0, 80)}`)]);
};

let app: App;
let server: Server;
let base = "";
/** A git repository with one commit: the project a sector's worktree is made from. */
const repo = join(root, "shop");

before(async () => {
    mkdirSync(repo, { recursive: true });
    writeFileSync(join(repo, "README.md"), "# shop\n");

    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });

    git("init", "-q", "-b", "main");
    git("add", ".");
    git("commit", "-q", "-m", "first");

    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

/** One of the Grid's routes, as the owner's browser calls it. */
async function grid<T = Record<string, unknown>>(path: string, body?: unknown): Promise<{ status: number; body: T & { error?: string } }> {
    const response = await fetch(`${base}/api/x/grid/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    return { status: response.status, body: (await response.json()) as T & { error?: string } };
}

/** A session in `cwd`, idle, with a model. */
async function session(title: string, cwd = work): Promise<ConversationId> {
    const { id } = await app.commands.createSession(owner(app), { cwd, title });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });

    return id;
}

/** The person's message to a session, and its run to its end. */
async function say(id: ConversationId, text: string): Promise<void> {
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await until(() => !app.isBusy(id), "idle", 20_000);
}

/** Pi in session `id` calls `tool`: what it read back. */
async function use(id: ConversationId, tool: string, args: Record<string, unknown>): Promise<string> {
    const before = (await said(id)).filter((text) => text.startsWith("result: ")).length;

    await say(id, `tool ${JSON.stringify({ tool, args })}`);

    const after = (await said(id)).filter((text) => text.startsWith("result: "));

    assert.equal(after.length, before + 1, `${tool} answered: ${JSON.stringify((await said(id)).slice(-4))}`);

    return after.at(-1)!;
}

/** What a session's model has, as text, oldest first: the person's words, Pi's, what was sent to it. */
async function said(id: ConversationId | number): Promise<string[]> {
    return (await modelTexts(app, id as ConversationId)).map((content) => {
        const parts = JSON.parse(content) as string | { type: string; text?: string }[];

        return typeof parts === "string" ? parts : parts.flatMap((part) => (part.type === "text" && part.text !== undefined ? [part.text] : [])).join("\n");
    });
}

/** The words of a session's conversation, oldest first: the person's, Pi's, and what was sent to it. */
const texts = async (id: ConversationId | number) => (await app.transcripts.allEntries(id as ConversationId, false)).flatMap((entry) => ("text" in entry && typeof entry.text === "string" ? [entry.text] : []));
const userTexts = async (id: ConversationId | number) => (await app.transcripts.allEntries(id as ConversationId, false)).flatMap((entry) => (entry.kind === "user" ? [entry.text] : []));
const ok = (answer: { status: number; body: { error?: string } }) => assert.equal(answer.status, 200, answer.body.error ?? "");
const put = (place: string, cards: Record<string, { x: number; y: number }>) => grid("change", { ops: [{ place, put: Object.entries(cards).map(([id, spot]) => ({ id, ...spot })) }] });
const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test("a sector is a worktree of the project on sector/<name>: its sessions work there, a new one too; closing it keeps its branch", async () => {
    const a = await session("Login builder", repo);
    const b = await session("Login reviewer", repo);

    assert.equal((await put("loose", { [`s${a}`]: { x: 0, y: 0 }, [`s${b}`]: { x: 500, y: 0 } })).status, 200);

    const made = await grid<{ id: string; said: string }>("sector", { place: "loose", action: "make", name: "login", kind: "worktree", cards: [`s${a}`] });

    ok(made);
    const folder = join(realpathSync(repo), ".worktrees", "sector-login");

    assert.ok(existsSync(join(folder, "README.md")), "the worktree has the project's files");
    assert.equal(git(folder, "rev-parse", "--abbrev-ref", "HEAD"), "sector/login");
    assert.equal(app.cwdOf(a), folder, "a card moved in works in the sector's folder");
    assert.match(made.body.said, /Made sector login .* a worktree at .*sector-login on branch sector\/login, from main\. 1 session into sector login; #\d+ work in .* from their next step\./);

    // Its run there: Pi's command runs in the worktree.
    assert.match(await use(a, "bash", { command: "pwd && git rev-parse --abbrev-ref HEAD" }), new RegExp(`${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}[\\s\\S]*sector/login`));

    // A new session started in the sector gets its folder.
    const started = await grid<{ id: number }>("start", { place: "loose", x: 0, y: 600, message: "", title: "Login tests", sector: made.body.id });

    ok(started);
    assert.equal(app.cwdOf(started.body.id as unknown as ConversationId), folder);

    const view = await grid<{ sectors: Record<string, { name: string; members: number[]; branch: string; folder: string }> }>("view");

    assert.deepEqual(view.body.sectors[made.body.id]?.members.toSorted(), [Number(a), started.body.id].toSorted());

    // Moved in from the menu, and out again: its folder follows.
    assert.equal((await grid("sector", { place: "loose", action: "move", sector: "login", cards: [`s${b}`] })).status, 200);
    assert.equal(app.cwdOf(b), folder);
    assert.equal((await grid("sector", { place: "loose", action: "out", sector: "login", cards: [`s${b}`] })).status, 200);
    assert.equal(app.cwdOf(b), realpathSync(repo), "out of the sector, back in the project's folder");

    // Uncommitted changes keep it open, named.
    writeFileSync(join(folder, "draft.txt"), "wip\n");
    const dirty = await grid("sector", { place: "loose", action: "close", sector: "login" });

    assert.equal(dirty.status, 400);
    assert.match(dirty.body.error ?? "", /has uncommitted changes \(draft\.txt\): commit or discard them there first\./);

    git(folder, "add", "draft.txt");
    execFileSync("git", ["commit", "-q", "-m", "draft"], { cwd: folder, env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } });

    const closed = await grid<{ said: string }>("sector", { place: "loose", action: "close", sector: "login" });

    ok(closed);
    assert.match(closed.body.said, /Closed sector login: its worktree's folder is gone, its branch sector\/login stays/);
    assert.equal(existsSync(folder), false, "its folder is gone");
    assert.equal(git(repo, "branch", "--list", "sector/login"), "sector/login", "its branch stays");
    assert.equal(git(repo, "log", "-1", "--format=%s", "sector/login"), "draft", "with what was committed on it");
    assert.equal(app.cwdOf(a), realpathSync(repo), "its sessions work in the project's folder again");

    // A core sector is the project's own folder; Pi makes one with grid_sector.
    const core = await use(a, "grid_sector", { place: "loose", action: "make", sector: "core", kind: "core", folder: repo, cards: [`s${b}`] });

    assert.match(core, /Made sector core \(k\d+\) on loose: the project's own folder/);
});

test("a cell's Tell everyone reaches each of its sessions once, a retry too; its sessions start no session (PP-723)", async () => {
    const [a, b, c] = [await session("Cart"), await session("Totals"), await session("Checkout")];

    await put("loose", { [`s${a}`]: { x: 0, y: 1200 }, [`s${b}`]: { x: 500, y: 1200 }, [`s${c}`]: { x: 1000, y: 1200 } });

    const long = await grid("cell", { place: "loose", action: "make", goal: "x".repeat(401), cards: [`s${a}`, `s${b}`] });

    assert.equal(long.status, 400);
    assert.match(long.body.error ?? "", /A cell's goal is 1 to 400 characters \(this one has 401\)\./);

    const made = await grid<{ id: string }>("cell", { place: "loose", action: "make", goal: "Find out why checkout is slow, and fix it.", cards: [`s${a}`, `s${b}`, `s${c}`], lead: `s${c}` });

    ok(made);
    assert.ok((await grid<{ spots: Record<string, Record<string, unknown>> }>("view")).body.spots.loose?.[made.body.id] !== undefined, "its card is on the grid");

    const key = crypto.randomUUID();
    const told = await grid<{ told: number[] }>("cell", { action: "tell", id: made.body.id, text: "Stop and say where you are.", key });

    assert.deepEqual(told.body.told.toSorted(), [Number(a), Number(b), Number(c)].toSorted());
    // The same request again (a retry) sends nothing more.
    await grid("cell", { action: "tell", id: made.body.id, text: "Stop and say where you are.", key });
    await until(() => ![a, b, c].some((id) => app.isBusy(id)), "answered", 20_000);

    for (const id of [a, b, c]) {
        assert.equal((await userTexts(id)).filter((text) => text === "Stop and say where you are.").length, 1, `#${id} told once`);
    }

    // Nobody in a cell starts a session.
    assert.match(await use(a, "session_start", { folder: work, message: "help" }), /This session is in a cell on the grid of sessions in no board \("Find out why checkout is slow, and fix it\.", led by #\d+\): a cell's sessions start no sessions or subagents\./);

    // Broken up, its sessions are cards again, and start what they like.
    assert.equal((await grid("cell", { action: "close", id: made.body.id })).status, 200);
});

test("guardrails refuse a start, one past the most sessions, a merge and a send past the hour's count, each saying why (PP-723)", async () => {
    const lead = await session("Guarded lead");
    const other = await session("Guarded other");
    // On a board, so task_merge is one of its tools.
    const me = owner(app);

    await app.setExtensionEnabled(me, "projects.ts", true);
    await until(() => app.loader.extensionNames().includes("pocket-projects"), "the projects extension");
    const boards = new Projects(app.dataDir, () => app.config.users.map((user) => ({ id: user.id, name: user.name, role: user.role })));
    const actor = { kind: "person" as const, person: { id: me.id, name: me.name, role: me.role } };

    try {
        boards.create(actor, { key: "GD", name: "Guarded" });
        boards.setBoardMode(actor, String(lead), true, "GD");
    } finally {
        boards.close();
    }

    await put("project:GD", { [`s${lead}`]: { x: 0, y: 0 }, [`s${other}`]: { x: 500, y: 0 } });

    assert.equal((await grid("guard", { place: "project:GD", spawn: false })).status, 200);
    assert.match(await use(lead, "session_start", { folder: work, message: "help" }), /Your person's guardrails on the grid of board GD say its sessions start no sessions or subagents \(Grid › Guardrails\): ask them instead\./);
    assert.match(await use(lead, "subagent", { action: "spawn", name: "scout", message: "look" }), /start no sessions or subagents/);

    assert.equal((await grid("guard", { place: "project:GD", spawn: true, most: 2 })).status, 200);
    assert.match(await use(lead, "session_start", { folder: work, message: "help" }), /The grid of board GD has 2 sessions, the most its guardrails allow \(Grid › Guardrails\): ask your person before another\./);

    assert.equal((await grid("guard", { place: "project:GD", most: null, merge: false })).status, 200);
    assert.match(await use(lead, "task_merge", { task: "GD-1" }), /Your person's guardrails on the grid of board GD say its sessions do not merge \(Grid › Guardrails\): leave the merge to them\./);

    assert.equal((await grid("guard", { place: "project:GD", merge: true, sends: 0 })).status, 200);
    assert.match(await use(lead, "session_send", { session: Number(other), message: "hi" }), /This session sent or started 0 times in the last hour, the most the grid of board GD's guardrails allow/);

    // A bad value is refused, saying what it should be.
    const bad = await grid("guard", { place: "project:GD", most: -3 });

    assert.equal(bad.status, 400);
    assert.match(bad.body.error ?? "", /most is a whole number from 0 to 10000, or null for no limit\./);

    // Pi reads and sets them with grid_settings; push is advice, said in the session's prompt only.
    assert.match(await use(lead, "grid_settings", { place: "project:GD", sends: -1, push: false }), /Guardrails on project:GD: do not push branches or open pull requests: leave that to your person \(advice, not enforced\)\./);
    await say(other, "hello");
    assert.ok(
        (await texts(other)).some((text) => /This session is on your person's Grid \(the grid of board GD\): .*do not push branches or open pull requests: leave that to your person \(advice, not enforced\)/.test(text)) ||
            JSON.stringify(await (await app.harness.conversation(other, context))!.context(context)).includes("advice, not enforced"),
        "the guardrails said in its prompt",
    );
});

test("Freeze starts no new run: what one session sends another waits, and goes once Undo unfreezes it; the person's own words still go (PP-723)", async () => {
    const a = await session("Frozen sender");
    const b = await session("Frozen receiver");

    await put("loose", { [`s${a}`]: { x: 0, y: 2400 }, [`s${b}`]: { x: 500, y: 2400 } });

    const frozen = await grid<{ count: number; settings: Record<string, { frozen?: { ids: number[] } }> }>("freeze", { place: "loose", frozen: true });

    ok(frozen);
    assert.ok(frozen.body.settings.loose?.frozen?.ids.includes(Number(b)));

    // The person writes to a frozen session: it runs. Pi there sends the other one a message: it waits.
    const sent = await use(a, "session_send", { session: Number(b), message: "hello from the sender" });

    assert.match(sent, /Held \(message -\d+\): your person froze #\d+ or this session, so it goes once they unfreeze it/);
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal((await userTexts(b)).some((text) => text.includes("hello from the sender")), false, "nothing reached it");
    assert.equal(app.isBusy(b), false, "no run started");
    // Nothing starts on a frozen grid.
    assert.match(await use(a, "session_start", { folder: work, message: "help" }), /Your person froze the grid of sessions in no board: no session or subagent starts on it until they unfreeze it\./);

    const thawed = await grid<{ released: number }>("freeze", { place: "loose", frozen: false });

    ok(thawed);
    assert.equal(thawed.body.released, 1, "the held message went");
    await until(async () => (await userTexts(b)).some((text) => text.includes("hello from the sender")), "the message reached it", 10_000);
    await until(() => !app.isBusy(b), "its run ended", 20_000);
    assert.equal((await userTexts(b)).filter((text) => text.includes("hello from the sender")).length, 1, "once");
    assert.ok((await said(b)).some((text) => text.startsWith("answered:")), "it ran");
});

test("the kill switch names each thing it stops, then stops every run on the grid and leaves it frozen (PP-723)", async () => {
    const busy = await session("Long build");
    const idle = await session("Waiting reviewer");

    await put("project:KL", { [`s${busy}`]: { x: 0, y: 0 }, [`s${idle}`]: { x: 500, y: 0 } });
    await app.commands.submit(busy, owner(app), { text: `tool ${JSON.stringify({ tool: "bash", args: { command: "sleep 60" } })}`, requestId: crypto.randomUUID() });
    await until(() => app.isBusy(busy), "at work", 10_000);
    // A message waiting in its queue, withdrawn by the kill.
    await app.commands.submit(busy, owner(app), { text: "and then the docs", requestId: crypto.randomUUID() });

    const plan = await grid<{ items: { kind: string; text: string }[] }>("kill?place=project%3AKL");

    ok(plan);
    assert.deepEqual(
        plan.body.items.map((item) => item.kind),
        ["run", "queued"],
    );
    assert.match(plan.body.items[0]!.text, /"Long build" stops in the middle of what it does\./);
    assert.match(plan.body.items[1]!.text, /1 message waiting in "Long build"'s queue is withdrawn \("and then the docs"\)\./);

    const done = await grid<{ stopped: number }>("kill", { place: "project:KL", processes: false });

    ok(done);
    assert.equal(done.body.stopped, 1);
    await until(() => !app.isBusy(busy), "stopped", 10_000);
    assert.ok(((await grid<{ settings: Record<string, { frozen?: unknown }> }>("view")).body.settings["project:KL"]?.frozen ?? null) !== null, "left frozen");
    assert.deepEqual(await app.commands.queuedTexts(busy), [], "its queue withdrawn");

    // Pi's kill switch asks on a card that names what it stops.
    await grid("freeze", { place: "project:KL", frozen: false });
    await app.commands.submit(busy, owner(app), { text: `tool ${JSON.stringify({ tool: "bash", args: { command: "sleep 60" } })}`, requestId: crypto.randomUUID() });
    await until(() => app.isBusy(busy), "at work again", 10_000);
    await app.commands.submit(idle, owner(app), { text: `tool ${JSON.stringify({ tool: "grid_settings", args: { place: "project:KL", kill: true, reason: "runaway" } })}`, requestId: crypto.randomUUID() });
    await until(() => app.approvals.all().some((request) => request.tool === "grid_settings"), "the card", 10_000);
    const card = app.approvals.all().find((request) => request.tool === "grid_settings")!;

    assert.match(card.subject, /Kill switch for the grid of board KL: "Long build" stops in the middle of what it does\./);
    assert.equal(await app.answerApproval(card.id, true, owner(app)), true);
    await until(() => !app.isBusy(busy) && !app.isBusy(idle), "both idle", 20_000);
    assert.match((await said(idle)).at(-1) ?? "", /Killed every run on project:KL: 1 stopped/);
});
