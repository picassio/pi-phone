// The Grid's server part (PP-701, `src/extensions-bundled/grid.ts`), the drop-in that comes with pi-phone, turned on:
// off until then; where each person put their cards, per grid, in its own data (`host.data`); and Pi's `grid_view` and
// `grid_place`, which read the grids and put cards on one or take them off (a session on one grid at most); and (PP-705)
// how Pi arranges a grid: beside a card with its session's family, lined up or tidied, lines drawn and cut (never one the
// person cut), each change kept with its Undo, for the person and for Pi.
import { type App, cleanUp, context, fakeTab, lastText, modelTexts, openApp, owner, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { SessionsDoc } from "../src/server/docs.ts";
import { Projects } from "../src/server/projects.ts";
import { resetWork, type WorkName, workCounts } from "../src/server/work.ts";

let call: { tool: string; args: Record<string, unknown> } = { tool: "grid_view", args: {} };

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("use the grid")) {
        return fauxAssistantMessage([fauxToolCall(call.tool, call.args as never)], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `grid: ${text}` : "done")]);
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

/** What Pi read when it used a tool of the Grid's. */
async function use(tool: string, args: Record<string, unknown>): Promise<string> {
    call = { tool, args };

    return (await modelTexts(app, await session("use the grid"))).join("\n");
}

const spots = () => (app.dataFor("grid").get(owner(app).id, "spots") ?? {}) as Record<string, Record<string, { x: number; y: number }>>;

test("it comes with pi-phone and is off until it is turned on", async () => {
    const grid = app.loader.list().find((module) => module.file === "grid.ts");

    assert.equal(grid?.source, "bundled");
    assert.equal(grid?.enabled, false);
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    assert.equal(app.loader.list().find((module) => module.file === "grid.ts")?.error, undefined);
    assert.ok(app.loader.list().find((module) => module.file === "grid.ts")?.extensions.some((extension) => extension.tools.includes("grid_view")));
});

test("Pi puts sessions on a grid, reads it with its lines, and takes them off; a session is on one grid at most", async () => {
    const lead = await session("hello", "The lead");
    const { id: started } = await app.sessionControl.startLinked(lead, { cwd: work, message: "go", key: crypto.randomUUID(), title: "Helper" });

    await app.harness.waitForIdle(context);
    assert.match(await use("grid_view", {}), /Grids: loose \(No board, 0 on it\)/, "nothing is on a grid until it is put there");
    assert.match(
        await use("grid_place", { place: "loose", cards: [{ card: `s${lead}`, x: 0, y: 0 }, { card: `s${started}`, x: 300.4, y: 40 }] }),
        /Put on loose: s\d+ at x 0 y 0, s\d+ at x 300 y 40\. It has 2 sessions on it\. Lying over each other: s\d+\/s\d+\. Your person can undo it \(change p\d+\)\./,
    );
    assert.deepEqual(spots().loose?.[`s${started}`], { x: 300, y: 40 }, "kept in its own data, rounded");

    const read = await use("grid_view", { place: "loose" });

    assert.match(read, new RegExp(`s${lead} #${lead} .{0,2}"The lead.{0,2}" · idle \\(Kuro awake\\) · x 0 y 0`));
    assert.match(read, new RegExp(`s${started} → s${lead} \\(started\\)`));

    // On the board's grid now: off the shared one.
    await use("grid_place", { place: "project:PP", cards: [{ card: `s${started}`, x: 0, y: 0 }] });
    assert.equal(spots().loose?.[`s${started}`], undefined);
    assert.deepEqual(spots()["project:PP"]?.[`s${started}`], { x: 0, y: 0 });

    assert.match(await use("grid_place", { place: "loose", remove: [`s${lead}`] }), /Took s\d+ off loose\./);
    assert.equal(spots().loose?.[`s${lead}`], undefined);
    assert.ok(app.sessionMeta(lead) !== undefined, "the session stays");
});

/** Call one of the Grid's routes as a tab of the owner's does. */
async function gridRoute(method: "GET" | "POST", path: string, body: Record<string, unknown> = {}): Promise<unknown> {
    const found = app.webs.match("grid", method, [path], owner(app));

    assert.ok(found !== undefined && "route" in found, `the Grid has ${method} ${path}`);

    return await found.route.handle({ method, params: found.params, query: new URLSearchParams(), body, user: owner(app), signal: new AbortController().signal } as never);
}

test("the Grid hears sessions change only while a page of it is open: its listeners go as the last tab closes or drops (PP-711, PP-732)", async () => {
    const before = app.sessionFeed.listening();
    const one = fakeTab(undefined, owner(app));
    const two = fakeTab(undefined, owner(app));

    await app.attach(one.client);
    await app.attach(two.client);

    try {
        app.setReferences(owner(app), one.client.connection, ["page:grid:main"], 1);
        assert.equal(app.sessionFeed.listening(), before + 4, "changed, removed, sent and the lines that carry messages (PP-702)");
        app.setReferences(owner(app), two.client.connection, ["page:grid:main"], 1);
        app.setReferences(owner(app), one.client.connection, ["page:grid:main"], 2);
        assert.equal(app.sessionFeed.listening(), before + 4, "once a person, however many tabs, and a list said again changes nothing");

        app.setReferences(owner(app), one.client.connection, [], 3);
        assert.equal(app.sessionFeed.listening(), before + 4, "another tab still shows it");
        app.setReferences(owner(app), one.client.connection, ["page:grid:main"], 2);
        assert.equal(app.references.holds(one.client).length, 0, "a list that came late is dropped");
        // The other tab's link drops (closed, asleep, the network gone): a departure, at once, with no lease to wait out.
        app.detach(two.client);
        assert.equal(app.sessionFeed.listening(), before, "no page open: nothing listens, so a beat of the list reads nothing more");
        assert.throws(() => app.setReferences(owner(app), one.client.connection, ["session:1"]), /page reference/);
        assert.equal(app.webs.match("grid", "POST", ["watch"], owner(app)), undefined, "no lease to keep: the watch route went");
    } finally {
        app.detach(one.client);
        app.detach(two.client);
    }
});

/** The change an answer of a Grid tool names, for its Undo. */
const changeIn = (text: string) => /change (p\d+)/.exec(text)?.[1] ?? assert.fail(`no change in: ${text}`);
/** Whether two cards of a grid lie over each other (open cards, 400 by 500). */
const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x + 400 <= b.x || b.x + 400 <= a.x || a.y + 500 <= b.y || b.y + 500 <= a.y;

test("Pi puts a session beside a card with its family, clear of the rest; the person's Undo puts back all it did (PP-705)", async () => {
    const other = await session("hello", "Other");
    const lead = await session("hello", "Family lead");
    const { id: started } = await app.sessionControl.startLinked(lead, { cwd: work, message: "go", key: crypto.randomUUID(), title: "Family helper" });

    await app.harness.waitForIdle(context);
    await use("grid_place", { place: "loose", remove: Object.keys(spots().loose ?? {}) });
    await use("grid_place", { place: "loose", cards: [{ card: `s${other}`, x: 0, y: 0 }] });

    const said = await use("grid_place", { place: "loose", cards: [{ card: `s${lead}`, beside: `s${other}`, family: true }] });

    assert.match(said, new RegExp(`Put on loose: s${lead} at x 500 y 0, s${started} at x \\d+ y -?\\d+\\.`), "right of it, the room for a line between");
    assert.match(said, new RegExp(`Its family, put by it: s${started}\\.`));
    assert.match(said, /Nothing lies over anything\./);
    assert.ok(apart(spots().loose![`s${started}`]!, spots().loose![`s${other}`]!) && apart(spots().loose![`s${started}`]!, spots().loose![`s${lead}`]!), "the one it started stands clear");
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`s${started} → s${lead} \\(started\\)`), "so their line shows");

    // The person's Undo: both come off again, the card that was there stays.
    assert.deepEqual(await gridRoute("POST", "undo", { id: changeIn(said) }), { done: "the cards are back where they stood" });
    assert.deepEqual(Object.keys(spots().loose ?? {}), [`s${other}`]);
    assert.match(await use("grid_view", { place: "loose" }), /Pi's changes here, newest first \(grid_undo takes one back\): p\d+ place .{0,2}"Other/, "what is left to take back");
    await assert.rejects(gridRoute("POST", "undo", { id: changeIn(said) }), /taken back already/);

    const activity = (app.dataFor("grid").get(owner(app).id, "activity") ?? []) as { kind: string; who?: string; count?: number }[];

    assert.deepEqual(activity.slice(-2).map((entry) => [entry.kind, entry.count]), [["pi-place", 2], ["pi-undo", 2]], "in the grid's Activity");
});

test("Pi lines cards up as a row and takes it back, and a tidy leaves nothing over anything (PP-705)", async () => {
    const ids = [await session("hello", "Row one"), await session("hello", "Row two"), await session("hello", "Row three")];
    const cards = ids.map((id) => `s${id}`);

    await use("grid_place", { place: "loose", remove: Object.keys(spots().loose ?? {}) });
    await use("grid_place", { place: "loose", cards: cards.map((card) => ({ card, x: 40, y: 40 })) });
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`Lying over each other: ${cards[0]}/${cards[1]}`), "told what lies over what");

    const row = await use("grid_arrange", { place: "loose", as: "row", cards, x: 0, y: 1000 });

    assert.match(row, new RegExp(`Lined up as a row on loose: ${cards[0]} at x 0 y 1000, ${cards[1]} at x 500 y 1000, ${cards[2]} at x 1000 y 1000\\. Nothing lies over anything\\.`));
    assert.match(await use("grid_undo", { change: changeIn(row) }), /Took back p\d+ \(line-up .*\): the cards are back where they stood\./);
    assert.deepEqual(cards.map((card) => spots().loose?.[card]), cards.map(() => ({ x: 40, y: 40 })));
    assert.match(await use("grid_undo", {}), /This session changed nothing on the grids/, "a session takes back only its own, by itself");

    assert.match(await use("grid_arrange", { place: "loose", as: "tidy" }), /grid: Tidied on loose: .*Nothing lies over anything\./);
    assert.match(await use("grid_arrange", { place: "loose", as: "column", cards: [cards[0]] }), /Give two cards or more/);
    assert.match(await use("grid_arrange", { place: "loose", as: "tidy", cards }), /tidy lays out the whole grid/);
});

test("Pi draws and cuts lines; one it cut it may draw again, one the person cut only they draw again (PP-705)", async () => {
    const [a, b] = [Number(await session("hello", "Line A")), Number(await session("hello", "Line B"))];
    const lineOf = () => app.sessionRoutes.lineBetween(a, b);

    await use("grid_place", { place: "loose", cards: [{ card: `s${a}`, x: 0, y: 3000 }, { card: `s${b}`, x: 600, y: 3000 }] });

    const drawn = await use("grid_line", { a, b, replies: true });

    assert.match(drawn, new RegExp(`Drew the line l\\d+ between #${a} and #${b}: answers come back along it\\. Both are on loose: the line shows there\\.`));
    assert.equal(lineOf()?.replies, true);
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`s${a} → s${b} \\(line l\\d+: carries their messages, answers come back\\)`));

    // Pi's cut holds nobody back; the person's Undo of Pi's line cuts it too.
    assert.match(await use("grid_line", { a, b, cut: true }), new RegExp(`Cut the line l\\d+ between #${a} and #${b}\\.`));
    assert.equal(lineOf(), undefined);
    assert.equal(app.sessionRoutes.isCut(a, b), false, "a cut of Pi's own");

    const again = await use("grid_line", { a, b });

    assert.match(again, /Drew the line .*: no answers come back along it\./);
    await gridRoute("POST", "undo", { id: changeIn(again) });
    assert.equal(lineOf(), undefined, "the person took Pi's line back");
    assert.equal(app.sessionRoutes.isCut(a, b), true, "and so cut it for Pi");
    assert.match(await use("grid_line", { a, b }), /Your person cut the line between #\d+ and #\d+: only they draw it again\./);
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`Cut by your person \\(only they draw these again\\): #${a} — #${b}`));
    assert.match(await use("grid_line", { a, b, cut: true }), /There is no line between/);
});

test("what is no grid, no card, too far, or no session of theirs is refused, saying what it should be", async () => {
    const one = await session();

    assert.match(await use("grid_place", { place: "PP", cards: [{ card: `s${one}`, x: 0, y: 0 }] }), /loose .* or project:<KEY>/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `x${one}`, x: 0, y: 0 }] }), /s<session>, a<subagent>, c<session's cell>, g<cell> or n<note>/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `s${one}`, x: 5e6, y: 0 }] }), /within a million/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: "s999999", x: 0, y: 0 }] }), /no session or subagent s999999/);
    assert.match(await use("grid_place", { place: "loose" }), /Give cards to put, or remove/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `s${one}`, x: 0 }] }), /Give x and y both/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `s${one}`, beside: "s999998" }] }), /s999998 is not on loose: put it there first/);
});

type PiChange = { id: string; session: number; kind: string; count: number; place?: string };
const piChanges = () => ((app.dataFor("grid").get(owner(app).id, "pi-changes") as { items: PiChange[] } | undefined)?.items ?? []);
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const near = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.abs(a.x - b.x) <= 1100 && Math.abs(a.y - b.y) <= 1100;
/** Put a session in a board, as a task's run does a moment after its session starts (`project-runs.ts` groupSession). */
async function group(id: ConversationId, key: string, role: "lead" | "task"): Promise<void> {
    await app.harness.commit(async (tx) => {
        (await tx.doc(SessionsDoc)).items[String(id)]!.group = { id: `project:${key}`, title: `${key} · Board`, role };
    }, context);
}

test("a session made from a card joins its grid by itself, by that card, with its line; the person's Undo takes it off (PP-718)", async () => {
    const lead = await session("hello", "Joining lead");

    await use("grid_place", { place: "loose", cards: [{ card: `s${lead}`, x: 8000, y: 8000 }] });

    const { id: started } = await app.sessionControl.startLinked(lead, { cwd: work, message: "go", key: crypto.randomUUID(), title: "Joining helper" });

    await until(() => spots().loose?.[`s${started}`] !== undefined, "the session it started on the lead's grid");
    assert.ok(near(spots().loose![`s${started}`]!, { x: 8000, y: 8000 }), `by the lead: ${JSON.stringify(spots().loose![`s${started}`])}`);

    const joined = piChanges().findLast((each) => each.kind === "join")!;

    assert.deepEqual([joined.session, joined.count, joined.place], [Number(lead), 1, "loose"], "kept as the lead's change, with its Undo");
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`s${started} → s${lead} \\(started\\)`), "so their line shows");

    const activity = (app.dataFor("grid").get(owner(app).id, "activity") ?? []) as { kind: string; count?: number }[];

    assert.ok(activity.some((entry) => entry.kind === "pi-join" && entry.count === 1), "in the grid's Activity");
    await gridRoute("POST", "undo", { id: joined.id });
    assert.equal(spots().loose?.[`s${started}`], undefined, "the person's Undo takes it off");
    await settle(900);
    assert.equal(spots().loose?.[`s${started}`], undefined, "and it does not come back by itself");

    // A fork of the lead joins too, and a task session of a board whose main session is on a grid, once it is in the board.
    await app.harness.waitForIdle(context);
    const { id: fork } = await app.commands.forkToEnd(lead, owner(app), {});

    await until(() => spots().loose?.[`s${fork}`] !== undefined, "the fork on the lead's grid");

    const main = await session("hello", "Board main");

    await group(main, "QA", "lead");
    await use("grid_place", { place: "project:QA", cards: [{ card: `s${main}`, x: 0, y: 0 }] });

    const task = await session("hello", "QA-1 · a task");

    await settle(600);
    assert.equal(JSON.stringify(spots()).includes(`"s${task}"`), false, "in no board yet: on no grid");
    await group(task, "QA", "task");
    await until(() => spots()["project:QA"]?.[`s${task}`] !== undefined, "the task session by its board's main session");
    assert.match(await use("grid_view", { place: "project:QA" }), new RegExp(`s${task} → s${main} \\(task\\)`));
});

/** A board's task run from `by` (task_run), its task session `task`, as `project-runs.ts` keeps it (the run's `reportTo`). */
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

test("a task session joins by the session that ran its task (task_run, not its board's main session), with a run line; family brings it too (PP-718)", async () => {
    const runner = await session("hello", "pi-phone dev");

    await use("grid_place", { place: "loose", cards: [{ card: `s${runner}`, x: 12000, y: 0 }] });

    const task = await session("hello", "RA-1 · a task");

    // As a run does: its session first, then the session in the board (the change the session list hears).
    ranFrom(task, runner, "RA");
    await group(task, "RA", "task");
    await until(() => spots().loose?.[`s${task}`] !== undefined, "the task session by the session that ran it");
    assert.ok(near(spots().loose![`s${task}`]!, { x: 12000, y: 0 }), JSON.stringify(spots().loose![`s${task}`]));
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`s${task} → s${runner} \\(run: its task was run from there`));

    // Taken off, it comes back with the runner's family in one call (what the owner missed on build #658).
    await use("grid_place", { place: "loose", remove: [`s${task}`] });
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `s${runner}`, family: true }] }), new RegExp(`Its family, put by it: s${task}\\.`));
});

test("sessions join a grid by themselves unless the person turned it off for it; one made from a card on no grid costs no reading (PP-718)", async () => {
    const lead = await session("hello", "Quiet lead");

    await use("grid_place", { place: "loose", cards: [{ card: `s${lead}`, x: -8000, y: 0 }] });
    assert.deepEqual(await gridRoute("POST", "settings", { place: "loose", join: false }), { settings: { loose: { join: false } } });
    assert.match(await use("grid_view", { place: "loose" }), /Sessions made from its cards do not join it by themselves\./);

    const { id: quiet } = await app.sessionControl.startLinked(lead, { cwd: work, message: "go", key: crypto.randomUUID(), title: "Stays off" });

    await settle(1200);
    assert.equal(JSON.stringify(spots()).includes(`"s${quiet}"`), false, "turned off: it stays off every grid");
    assert.match(await use("grid_hide", { place: "loose", join: true }), /Sessions made from a card on loose join it by themselves\./, "Pi turns it on again");

    // A session whose starter is on no grid: heard, and nothing more is read for it.
    const alone = await session("hello", "On no grid");
    const before = JSON.stringify(spots());
    const count = (name: WorkName) => workCounts()[name] ?? 0;

    await settle(900);
    resetWork();
    await app.sessionControl.startLinked(alone, { cwd: work, message: "go", key: crypto.randomUUID(), title: "Off the grid" });
    await until(() => count("feed.created") > 0, "the new session heard");
    await settle(900);
    assert.equal(count("feed.read"), count("feed.list"), `no reading of its own, only the beats' for open pages: ${JSON.stringify(workCounts())}`);
    assert.equal(JSON.stringify(spots()), before, "no grid changed");
});

test("the person hides a card and keeps it on its grid; Pi hides and shows them too, with Undo (PP-718)", async () => {
    const one = await session("hello", "Hidden one");
    const other = await session("hello", "Shown one");
    const hidden = () => (app.dataFor("grid").get(owner(app).id, "hidden") ?? {}) as Record<string, string[]>;

    await use("grid_place", { place: "loose", cards: [{ card: `s${one}`, x: 0, y: 9000 }, { card: `s${other}`, x: 600, y: 9000 }] });
    assert.deepEqual(await gridRoute("POST", "hide", { place: "loose", cards: [`s${one}`], hidden: true }), { hidden: { loose: [`s${one}`] } });
    assert.deepEqual(spots().loose?.[`s${one}`], { x: 0, y: 9000 }, "it keeps its place");
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`s${one} #${one} .*x 0 y 9000 · hidden from your person`));

    const shown = await use("grid_hide", { place: "loose", show: [`s${one}`] });

    assert.match(shown, new RegExp(`Showed s${one} on loose; your person can undo it \\(change p\\d+\\)\\.`));
    assert.deepEqual(hidden(), {});
    assert.match(await use("grid_undo", { change: changeIn(shown) }), /the cards are hidden again/);
    assert.deepEqual(hidden().loose, [`s${one}`]);
    assert.match(await use("grid_hide", { place: "loose", hide: [`s${one}`] }), /were hidden already/);

    // Taken off the grid, it is no longer hidden there.
    await use("grid_place", { place: "loose", remove: [`s${one}`] });
    assert.equal(hidden().loose, undefined);
    assert.match(await use("grid_hide", { place: "loose", hide: [`s${one}`] }), new RegExp(`s${one} is not on loose`));
    assert.match(await use("grid_hide", { place: "loose", hide: [`c${other}`] }), /not a session's card/);
    assert.match(await use("grid_hide", { place: "loose" }), /Give cards to hide or show, finished: true .*, or join/);
    await assert.rejects(gridRoute("POST", "hide", { place: "loose", cards: [] }), /Give cards/);
});

test("a grid's main card: the one most hang from, or the one the person makes main; Pi hides the finished cards but it, with Undo (PP-719)", async () => {
    const place = "project:MN";
    const main = await session("hello", "Main one");
    const kids = [
        (await app.sessionControl.startLinked(main, { cwd: work, message: "one", key: "kid-1", title: "Kid one" })).id,
        (await app.sessionControl.startLinked(main, { cwd: work, message: "two", key: "kid-2", title: "Kid two" })).id,
    ];
    const busy = await session("hello", "Still at it");
    const settings = () => (app.dataFor("grid").get(owner(app).id, "settings") ?? {}) as Record<string, unknown>;

    await until(() => kids.every((id) => !app.isBusy(id as unknown as ConversationId)), "the kids idle", 20_000);
    await use("grid_place", { place, cards: [{ card: `s${main}`, x: 0, y: 0 }, { card: `s${busy}`, x: 0, y: 3000 }, ...kids.map((id, index) => ({ card: `s${id}`, x: 1000, y: index * 600 }))] });

    // Most hang from it: the main card, larger, in Pi's view of the grid; a tidy puts it in the middle of them.
    assert.match(await use("grid_view", { place }), new RegExp(`the main card s${main} 600×750 \\(most cards hang from it\\)[\\s\\S]*s${main} #${main} .* · the main card`));
    await use("grid_arrange", { place, as: "tidy" });
    const at = spots()[place]!;

    assert.ok(at[`s${kids[0]}`]!.x > at[`s${main}`]!.x && at[`s${kids[1]}`]!.x < at[`s${main}`]!.x, `one either side of it: ${JSON.stringify(at)}`);

    // The person makes another main; null lets the grid choose again. Only a card on that grid.
    assert.deepEqual(((await gridRoute("POST", "look", { place, main: `s${busy}`, dim: false })) as { settings: Record<string, unknown> }).settings[place], { main: `s${busy}`, dim: false });
    assert.match(await use("grid_view", { place }), new RegExp(`the main card s${busy} .*\\(your person made it main\\)`));
    await assert.rejects(gridRoute("POST", "look", { place, main: "s999999" }), /main is a session's card on project:MN/);
    await assert.rejects(gridRoute("POST", "look", { place }), /Give main/);
    assert.deepEqual(((await gridRoute("POST", "look", { place, main: null })) as { settings: Record<string, unknown> }).settings[place], { dim: false });
    // Pi sets the same: a main card, and whether finished cards step back.
    assert.match(await use("grid_hide", { place, main: `s${busy}`, dim: true }), new RegExp(`s${busy} is the main card of ${place}.* Finished cards step back`));
    assert.match(await use("grid_hide", { place, main: "s1" }), /main is a session's card on project:MN/);
    assert.match(await use("grid_hide", { place, main: "" }), /chooses its main card again/);
    assert.deepEqual(settings()[place], { dim: true });

    // Finished: the settled ones hide, the main card and one at work stay; Undo shows them again.
    for (const id of kids) {
        await app.commands.updateSession(id as unknown as ConversationId, owner(app), { settled: true });
    }

    await app.commands.updateSession(main, owner(app), { settled: true });

    const hid = await use("grid_hide", { place, finished: true });
    const hidden = () => ((app.dataFor("grid").get(owner(app).id, "hidden") ?? {}) as Record<string, string[]>)[place] ?? [];

    assert.match(hid, new RegExp(`Hid s${kids[0]}, s${kids[1]} on ${place}`));
    assert.deepEqual(hidden().toSorted(), kids.map((id) => `s${id}`).toSorted(), "not the main card, settled too, nor one not settled");
    assert.match(await use("grid_hide", { place, finished: true }), /No finished session's card shows on project:MN/);
    assert.match(await use("grid_undo", { change: changeIn(hid) }), /the cards show again/);
    assert.deepEqual(hidden(), []);
});
