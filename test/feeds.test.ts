// Feeds only while followed, as folded deltas (PP-728, after Chord's design §11, "Followed members and demand" and its
// watches that fold; PP-715 proved both on the Grid). Counted, not timed: a tab that does not follow a feed gets nothing
// of it, and its work does not run for it; a burst of changes goes as at most two deltas; a tab back in sight gets what
// it missed folded into one; a new connection reads the whole once, or only the number of the snapshot it named. The
// feeds: the session list, Running now, the subagents board, a project board's changes (to the tabs that show it), and
// notices (a burst of the same shows once). The format is one module for both sides (`web/feed.js`).
import { type App, cleanUp, fakeTab, newSession, openApp, owner, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import { FEED_PROTOCOL } from "../src/server/feeds.ts";
import { UPKEEP } from "../src/server/step-check.ts";
import { resetWork, type WorkName, workCounts } from "../src/server/work.ts";
import { applyFeed, FeedGap, snapshotOf, updateOf } from "../web/feed.js";

let app: App;
let server: Server;
let base = "";

before(async () => {
    const model = scriptedModel(() => fauxAssistantMessage([fauxText("ok")]));

    model.setResponses(Array.from({ length: 100 }, () => fauxAssistantMessage([fauxText("ok")])));
    app = await openApp(model);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const count = (name: WorkName) => workCounts()[name] ?? 0;
const counted = () => JSON.stringify(workCounts());
const headers = { authorization: "", "x-pocket": "1", "content-type": "application/json" };

type Payload = { rev: number; base?: number; whole?: Record<string, unknown[]>; parts?: Record<string, { set: unknown[]; order?: unknown[] }>; held?: true };
type Stream = ReturnType<typeof openStream>;

/** An event stream as the app's code opens it (protocol 6), naming the feeds it follows (`f`), collecting its events. */
function openStream(tab: string, query = "") {
    const events: { event: string; data: Record<string, unknown> }[] = [];
    const stop = new AbortController();
    const done = (async () => {
        const response = await fetch(`${base}/api/events?tab=${tab}&p=${FEED_PROTOCOL}${query}`, { headers: { ...headers, authorization: `Bearer ${app.config.ownerToken}` }, signal: stop.signal });
        const reader = response.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        for (;;) {
            const { value, done: ended } = await reader.read();

            if (ended) {
                return;
            }

            buffer += decoder.decode(value, { stream: true });
            let end = buffer.indexOf("\n\n");

            while (end >= 0) {
                const block = buffer.slice(0, end);

                buffer = buffer.slice(end + 2);
                end = buffer.indexOf("\n\n");
                const event = /^event: (.*)$/m.exec(block)?.[1];
                const data = /^data: (.*)$/m.exec(block)?.[1];

                if (event !== undefined && data !== undefined) {
                    events.push({ event, data: JSON.parse(data) });
                }
            }
        }
    })().catch(() => {});

    return { events, of: (event: string) => events.filter((each) => each.event === event).map((each) => each.data as Payload), close: () => (stop.abort(), done) };
}

/** What a stream's tab shows and follows now, as `web/references.js` says it. */
async function follow(stream: Stream, feeds: string[], refs: string[] = []): Promise<void> {
    await until(() => stream.events.some((each) => each.event === "hello"), "the tab's hello");
    const connection = stream.events.find((each) => each.event === "hello")!.data.connection;
    const response = await fetch(`${base}/api/references`, {
        method: "POST",
        headers: { ...headers, authorization: `Bearer ${app.config.ownerToken}` },
        body: JSON.stringify({ connection, refs, feeds }),
    });

    assert.equal(response.status, 200, await response.text());
}

/** The session list as a tab that applied every payload has it. */
function listOf(stream: Stream) {
    let kept: ReturnType<typeof applyFeed> | null = null;

    for (const payload of stream.of("sessions")) {
        kept = applyFeed(kept, payload as never);
    }

    return (kept?.parts.sessions ?? []) as { id: number; title?: string }[];
}

test("the format: a change, a move, a new row and a gone one as what changed; the whole when that is as large; a gap refused", () => {
    const rows = Array.from({ length: 40 }, (_, index) => ({ id: index + 1, title: `session ${index + 1}`, words: "some words ".repeat(20) }));
    const first = snapshotOf({ sessions: rows });

    assert.equal(snapshotOf({ sessions: rows.map((row) => ({ ...row })) }, first), first, "the same rows are the same snapshot");

    const renamed = rows.map((row) => (row.id === 7 ? { ...row, title: "renamed" } : row));
    const moved = [renamed[6]!, ...renamed.filter((row) => row.id !== 7)];
    const changed = [...moved.filter((row) => row.id !== 40), { id: 41, title: "new", words: "" }];
    const second = snapshotOf({ sessions: changed }, first);
    const update = updateOf(first, second)!;

    assert.equal(update.kind, "delta");
    assert.deepEqual(JSON.parse(update.json), update.payload, "its JSON is its payload");
    assert.deepEqual(
        (update.payload as unknown as { parts: { sessions: { set: { id: number }[] } } }).parts.sessions.set.map((row) => row.id),
        [7, 41],
        "only the rows that changed or came",
    );
    assert.ok(update.json.length < JSON.stringify(changed).length / 5, `much smaller than the whole: ${update.json.length}`);

    const had = applyFeed({ rev: first.rev, parts: { sessions: rows } }, update.payload);

    assert.deepEqual(had.parts.sessions, changed, "the tab has what the server has");
    assert.equal(had.parts.sessions[1], rows[0], "a row that did not change keeps its object");
    assert.equal(updateOf(second, second), null, "nothing for a tab that has it");
    assert.equal(updateOf(undefined, second)!.kind, "whole");

    const all = snapshotOf({ sessions: rows.map((row) => ({ ...row, title: `${row.title}!` })) }, second);

    assert.equal(updateOf(second, all)!.kind, "whole", "every row changed: the whole, which is no larger");
    assert.throws(() => applyFeed({ rev: first.rev, parts: { sessions: rows } }, { rev: all.rev, base: second.rev, parts: {} }), FeedGap, "a delta from a snapshot the tab does not have");
    assert.throws(() => applyFeed(null, { rev: all.rev, held: true }), FeedGap);
    assert.throws(() => snapshotOf({ sessions: [{ id: 1 }, { id: 1 }] }), /each have their own key: 1 came twice in sessions/);

    // Subagents are told apart by their conversation: their `id` is the session they work in, which several share.
    const before = [{ id: 5, conversationId: 51, name: "a" }, { id: 5, conversationId: 52, name: "b" }];
    const working = [before[0]!, { id: 5, conversationId: 52, name: "b, at work" }];
    const agents = snapshotOf({ subagents: before });
    const next = snapshotOf({ subagents: working }, agents);

    assert.deepEqual(applyFeed({ rev: agents.rev, parts: { subagents: before } }, updateOf(agents, next)!.payload).parts.subagents, working);
});

test("the session list: only the tabs that follow it get it, a burst goes as at most two deltas, a tab back gets one", async () => {
    const ids: ConversationId[] = [];

    for (let n = 0; n < 12; n++) {
        ids.push(await newSession(app));
    }

    const shown = openStream("shown", "&f=sessions");
    const hidden = openStream("hidden", "&f=");

    try {
        await until(() => shown.of("sessions").length === 1 && hidden.events.some((each) => each.event === "hello"), "the first list, and a hello");
        await settle(900);
        assert.ok(shown.of("sessions")[0]!.whole !== undefined, "the first is the whole");
        assert.equal(hidden.of("sessions").length, 0, "a tab that does not follow it gets none, not even the first");

        // A burst: ten sessions renamed at once.
        resetWork();
        const shownBefore = shown.of("sessions").length;

        await Promise.all(ids.slice(0, 10).map((id, n) => app.commands.updateSession(id, owner(app), { title: `burst ${n}` })));

        await until(() => listOf(shown).some((row) => row.title === "burst 9"), "the burst's last name");
        await settle(900);
        const burst = shown.of("sessions").slice(shownBefore);

        console.log(`a burst of 10 renames, one tab following, one not: ${counted()}`);
        assert.ok(burst.length >= 1 && burst.length <= 2, `at most two updates for the burst: ${burst.length}`);
        assert.ok(burst.every((each) => each.parts !== undefined), "each a delta, not the whole");
        assert.equal(count("send:sessions"), burst.length, "sent only to the tab that follows it");
        assert.equal(count("whole:sessions"), 0);
        assert.equal(hidden.of("sessions").length, 0, "still nothing for the tab that does not follow");
        assert.deepEqual(listOf(shown).map((row) => row.id), app.sessions().map((row) => row.id), "the tab's list is the server's, in order");

        // The tab comes into sight: the whole, once (it had none on this connection). The other one goes out of sight.
        resetWork();
        await follow(hidden, ["sessions"]);
        await follow(shown, []);
        await until(() => hidden.of("sessions").length === 1, "the list as the tab comes into sight");
        assert.ok(hidden.of("sessions")[0]!.whole !== undefined);

        const away = shown.of("sessions").length;

        for (let n = 0; n < 6; n++) {
            await app.commands.updateSession(ids[3 + n]!, owner(app), { title: `while away ${n}` });
            await settle(150);
        }

        await settle(900);
        assert.equal(shown.of("sessions").length, away, "nothing to a tab out of sight, however many changes");

        // Back in sight: what it missed, folded into one delta.
        await follow(shown, ["sessions"]);
        await until(() => shown.of("sessions").length === away + 1, "what changed while away");
        await settle(900);
        const back = shown.of("sessions").slice(away);

        assert.equal(back.length, 1, "one update for all it missed");
        assert.ok(back[0]!.parts !== undefined, "a delta");
        assert.equal((back[0]!.parts!.sessions!.set as unknown[]).length, 6, "the six rows that changed while away");
        assert.deepEqual(listOf(shown), listOf(hidden), "both tabs have the same list");
        assert.deepEqual(listOf(shown).map((row) => row.title), app.sessions().map((row) => row.title));
    } finally {
        await Promise.all([shown.close(), hidden.close()]);
    }
});

test("the session list: a beat with no tab that follows it reads nothing; a reconnect reads the whole once, or only its number", async () => {
    const id = await newSession(app);
    const away = openStream("away", "&f=");

    try {
        await until(() => away.events.some((each) => each.event === "hello"), "a hello");
        await settle(900);
        resetWork();
        await app.commands.updateSession(id, owner(app), { title: "nobody looks" });
        await settle(900);
        console.log(`a change with no tab following the list: ${counted()}`);
        assert.ok(count("list.beat") >= 1);
        assert.equal(count("list.read"), 0, `no list worked out: ${counted()}`);
        assert.equal(count("list.idle"), count("list.beat"));
        assert.equal(count("send:sessions"), 0);
    } finally {
        await away.close();
    }

    const first = openStream("again", "&f=sessions");

    await until(() => first.of("sessions").length === 1, "the first list");
    const rev = first.of("sessions")[0]!.rev;

    await first.close();

    // The same tab connects again (a session opened), naming the snapshot it holds: only the number.
    resetWork();
    const held = openStream("again", `&f=sessions&sl=${rev}`);
    const fresh = openStream("fresh", "&f=sessions");

    try {
        await until(() => held.of("sessions").length === 1 && fresh.of("sessions").length === 1, "each tab's first");
        await settle(900);
        assert.deepEqual(held.of("sessions"), [{ rev, held: true }], "it holds it already: nothing but the number");
        assert.ok(fresh.of("sessions")[0]!.whole !== undefined, "one that holds none reads the whole");
        assert.equal(fresh.of("sessions").length, 1, "once");
        assert.equal(count("whole:sessions"), 1);
        assert.equal(count("held:sessions"), 1);
    } finally {
        await Promise.all([held.close(), fresh.close()]);
    }
});

test("Running now: worked out only while a tab has it open, sent only as it changes, once for all of a person's tabs", async () => {
    const id = await newSession(app);
    const by = { id: owner(app).id, name: owner(app).name };

    // Two scheduled messages already: a third is what changed, smaller than the whole.
    await app.schedules.add(id, { when: "in 3h", text: "look at the logs", by }, UPKEEP);
    await app.schedules.add(id, { when: "in 4h", text: "write the notes", by }, UPKEEP);
    await settle(500);
    resetWork();
    await settle(2500);
    assert.equal(count("running.beat"), 0, "no board worked out while no tab has it open");

    const one = openStream("running-one", "&f=sessions,running");
    const two = openStream("running-two", "&f=sessions");

    try {
        await until(() => one.of("running").length === 1, "the board as the sheet opens");
        assert.ok(one.of("running")[0]!.whole !== undefined);
        await follow(two, ["sessions", "running"]);
        await until(() => two.of("running").length === 1, "the second tab's board");
        await settle(4500);
        const beats = count("running.beat");

        console.log(`Running now, two tabs, nothing changing: ${counted()}`);
        assert.ok(beats >= 3, `a beat every 2 s: ${beats}`);
        assert.equal(count("running.read"), beats, "one board a beat for both tabs");
        assert.equal(count("send:running"), 2, `nothing more while nothing changed: ${counted()}`);

        // A scheduled message: one delta to each tab, with only that row.
        await app.schedules.add(id, { when: "in 2h", text: "check the build", by }, UPKEEP);
        await until(() => one.of("running").length === 2 && two.of("running").length === 2, "the change");
        const change = one.of("running")[1]!;

        assert.ok(change.parts !== undefined, "a delta");
        assert.deepEqual(Object.keys(change.parts!), ["schedules"], "only the part that changed");
        assert.equal(change.parts!.schedules!.set.length, 1);
        assert.equal(count("encode:running"), 3, "the whole for each tab as its sheet opened, and the change once for both");

        // The sheets close: no more beats.
        await follow(one, ["sessions"]);
        await follow(two, ["sessions"]);
        await settle(300);
        const closed = count("running.beat");

        await settle(4500);
        assert.equal(count("running.beat"), closed, "no board worked out after the last sheet closed");

        // Opened again: the whole again, as the sheet kept nothing.
        await follow(one, ["sessions", "running"]);
        await until(() => one.of("running").length === 3, "the board again");
        assert.ok(one.of("running")[2]!.whole !== undefined);
    } finally {
        await Promise.all([one.close(), two.close()]);
    }

    await settle(300);
    const gone = count("running.beat");

    await settle(2500);
    assert.equal(count("running.beat"), gone, "a dropped link stops the beats too");
});

test("the subagents board: the whole as it opens, then nothing while nothing changes", async () => {
    const tab = fakeTab(undefined, owner(app), FEED_PROTOCOL);

    await app.attach(tab.client);

    try {
        resetWork();
        app.setBoard(owner(app), tab.client.connection, true);
        assert.equal(count("whole:subagents"), 1);
        await app.commands.updateSession(await newSession(app), owner(app), { title: "a beat" });
        await settle(900);
        assert.equal(tab.events.filter((each) => each.event === "subagents").length, 1, `the board did not change: ${counted()}`);
        app.setBoard(owner(app), tab.client.connection, false);
        app.setBoard(owner(app), tab.client.connection, true);
        assert.equal(count("whole:subagents"), 2, "opened again: the whole again");
    } finally {
        app.detach(tab.client);
    }
});

test("a project board's changes: a burst told once, only to the tabs that show its page or one of its sheets", async () => {
    await app.setExtensionEnabled(owner(app), "projects.ts", true);
    await until(() => app.loader.extensionNames().includes("pocket-projects"), "the extension");
    const call = (method: string, path: string, body?: unknown) =>
        fetch(`${base}/api/x/projects/${path}`, { method, headers: { ...headers, authorization: `Bearer ${app.config.ownerToken}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

    assert.equal((await call("POST", "projects", { key: "FD", name: "Feeds" })).status, 200);
    const page = openStream("board-page", "&f=sessions");
    const sheet = openStream("board-sheet", "&f=sessions");
    const elsewhere = openStream("board-elsewhere", "&f=sessions");
    const changes = (stream: Stream) => stream.events.filter((each) => each.event === "ext" && each.data.module === "projects" && each.data.event === "changed");

    try {
        await follow(page, ["sessions"], ["page:projects:projects"]);
        await follow(sheet, ["sessions"], ["sheet:projects:task"]);
        await until(() => elsewhere.events.some((each) => each.event === "hello"), "the third tab");
        await settle(500);
        resetWork();
        const had = [page, sheet, elsewhere].map((stream) => changes(stream).length);

        const made = await Promise.all(Array.from({ length: 8 }, (_, n) => call("POST", "projects/FD/tasks", { title: `task ${n}` })));

        assert.deepEqual(made.map((each) => each.status), Array(8).fill(200));

        const told = (index: number) => changes([page, sheet, elsewhere][index]!).length - had[index]!;

        await until(() => told(0) > 0 && told(1) > 0, "the change on the board");
        await settle(800);
        console.log(`8 tasks made, a board page, a task sheet, and a tab elsewhere: ${counted()}`);
        assert.ok(told(0) <= 2, `at most two for the burst: ${told(0)}`);
        assert.equal(told(1), told(0));
        assert.equal(changes(elsewhere).length, 0, "nothing to a tab that shows no board, not even before");
        assert.equal(count("send:ext"), told(0) * 2);
        assert.ok((changes(page).at(-1)!.data.data as { projectIds: string[] }).projectIds.length >= 1, "the projects that changed");
    } finally {
        await Promise.all([page.close(), sheet.close(), elsewhere.close()]);
        await app.setExtensionEnabled(owner(app), "projects.ts", false);
    }
});

test("notices: a burst of the same notice shows once on each tab; another one shows at once", async () => {
    const tab = fakeTab(undefined, owner(app), FEED_PROTOCOL);

    await app.attach(tab.client);

    try {
        resetWork();

        for (let n = 0; n < 5; n++) {
            app.ownerNotice("warning", "The same warning, again and again.");
        }

        app.ownerNotice("info", "Something else.");
        const notices = tab.events.filter((each) => each.event === "notice").map((each) => each.data.message);

        assert.deepEqual(notices, ["The same warning, again and again.", "Something else."]);
        assert.ok(count("notice.folded") >= 4, "four folded for this tab (and as many for any other owner's tab still here)");
    } finally {
        app.detach(tab.client);
    }
});
