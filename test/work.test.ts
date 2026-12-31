// Work counters in every feed and hot path (PP-727, after Chord's cost guards, its design §30; PP-715 began them for the
// Grid, `test/grid-work.test.ts`): what the server does for a typical change, per hop, which does not depend on the
// machine as times do. The counters are one module, the web app's (`web/work.js`). The session list: one session's
// change is worked out once a beat and made JSON once for three tabs. Peeks: a tile's summary once a beat for every tab
// that shows it. Running now: a board reads the session list once. The Markdown export reads the history once, a page at
// a time, and makes the file once. The search index: a session's new message is read once, and nothing else is.
// `test/work-ui.test.ts` counts what the page draws.
import { type App, cleanUp, context, fakeTab, lastText, newSession, openApp, owner, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import type { PeekSummary } from "../src/server/room.ts";
import { runningBoard } from "../src/server/running.ts";
import { indexPace } from "../src/server/session-index.ts";
import { countWork, resetWork, type WorkName, workCounts } from "../src/server/work.ts";
import { countWork as countInPage, workCounts as pageCounts } from "../web/work.js";

// The index builds at once and pauses little: the tests wait for it, not for a minute.
indexPace.startMs = 0;
indexPace.idleGapMs = 5;
indexPace.busyGapMs = 5;

const route: FauxResponseStep = (request) => {
    const { text } = lastText(request as never);

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};

let app: App;
let server: Server;
let base = "";

before(async () => {
    const model = scriptedModel(route, { contextWindow: 1_000_000 });

    model.setResponses(Array.from({ length: 1000 }, () => route));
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
const headers = () => ({ authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1" });

/** An event stream as a browser opens it, collecting its events until closed. */
function openStream(tab: string) {
    const events: { event: string; data: unknown }[] = [];
    const stop = new AbortController();
    const done = (async () => {
        const response = await fetch(`${base}/api/events?tab=${tab}&p=5`, { headers: headers(), signal: stop.signal });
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

    return { events, close: () => (stop.abort(), done) };
}

/** Entries in a conversation's history, as the storage has them (read in pages, as the export reads it). */
async function entriesIn(id: ConversationId): Promise<number> {
    const before = count("history.entries");

    await app.transcripts.allEntries(id, true);

    return count("history.entries") - before;
}

test("one counter module: what the server counts is in the web app's counters, and the other way", () => {
    resetWork();
    countWork("list.beat");
    countInPage("list.row", 2);

    assert.deepEqual(pageCounts(), { "list.beat": 1, "list.row": 2 });
    assert.deepEqual(workCounts(), pageCounts());
    resetWork();
    assert.deepEqual(pageCounts(), {});
});

test("the session list: one session's change is worked out once a beat, made JSON once, and sent to each of three tabs", async () => {
    const ids: ConversationId[] = [];

    for (let n = 0; n < 8; n++) {
        ids.push(await newSession(app));
    }

    const streams = ["list-one", "list-two", "list-three"].map(openStream);

    try {
        await until(() => streams.every((stream) => stream.events.some((each) => each.event === "sessions")), "three tabs with the list");
        await settle(900);
        const rows = app.sessions().length;
        const before = streams.map((stream) => stream.events.length);
        const lists = () => streams.map((stream, index) => stream.events.slice(before[index]).filter((each) => each.event === "sessions"));

        resetWork();
        await app.commands.updateSession(ids[3]!, owner(app), { title: "Renamed for the counters" });
        await until(
            () => lists().every((sent) => sent.some((each) => (each.data as { id: number; title?: string }[]).some((session) => session.title === "Renamed for the counters"))),
            "each tab given the list",
        );
        await settle(900);

        const beats = count("list.beat");
        const sent = lists().reduce((sum, each) => sum + each.length, 0);

        console.log(`session list work, one session's change with three tabs: ${counted()}`);
        assert.ok(beats >= 1, "a beat of the list");
        assert.equal(count("list.read"), beats, `the list worked out once a beat, not once a tab: ${counted()}`);
        assert.equal(count("list.rows"), beats * rows, "each beat works out every row (PP-728 folds them)");
        assert.equal(count("encode:sessions"), beats, `made JSON once a beat for the three tabs: ${counted()}`);
        assert.equal(count("send:sessions"), sent, "each list a tab got counted as sent");
        assert.equal(count("send:sessions") + count("list.same"), beats * 3, "each beat goes to each tab, or is skipped where the tab has it");
    } finally {
        await Promise.all(streams.map((stream) => stream.close()));
    }
});

test("peeks: a tile's summary is worked out once a beat and made JSON once for the three tabs that show it", async () => {
    const other = await newSession(app);
    const open = await newSession(app);

    await say(app, other, "hello tiles");
    const tabs = [0, 1, 2].map(() => fakeTab(open, owner(app)));
    const peeks = (tab: (typeof tabs)[number]) => tab.events.filter((each) => each.event === "peek").map((each) => each.data as unknown as PeekSummary);

    try {
        for (const tab of tabs) {
            await app.attach(tab.client);
            app.setPeeks(owner(app), tab.client.connection, [other]);
        }

        await until(() => tabs.every((tab) => peeks(tab).length > 0), "each tab's tile");
        await settle(1300);
        const before = tabs.map((tab) => peeks(tab).length);

        resetWork();
        await say(app, other, "and once more");
        await app.harness.waitForIdle(context);
        await until(
            () => tabs.every((tab) => peeks(tab).at(-1)?.lines.some((line) => "text" in line && line.text === "echo: and once more") === true),
            "each tile shows the answer",
        );
        await settle(1300);

        const computed = count("peek.compute");
        const sent = tabs.reduce((sum, tab, index) => sum + peeks(tab).length - before[index]!, 0);

        console.log(`peek work, one session's message with three tabs: ${counted()}`);
        assert.ok(computed >= 1);
        assert.equal(count("encode:peek"), computed, `made JSON once a beat, not once a tab: ${counted()}`);
        assert.equal(count("send:peek"), sent, "each tile a tab got counted as sent");
        assert.ok(sent <= computed * 3, "at most one tile a beat for each tab");
    } finally {
        for (const tab of tabs) {
            app.setPeeks(owner(app), tab.client.connection, []);
            app.detach(tab.client);
        }
    }
});

test("Running now: a board reads the session list once, and the scheduled messages of each session", async () => {
    await app.harness.waitForIdle(context);
    const sessions = Object.values(app.sessionCatalogue()).filter((meta) => meta.pip === undefined).length;

    resetWork();
    const board = await runningBoard(app, owner(app));

    console.log(`running now work, one board: ${counted()}`);
    assert.equal(count("running.read"), 1);
    assert.equal(count("list.read"), 1, `one read of the session list, for its folders and models: ${counted()}`);
    assert.equal(count("running.schedules"), sessions, "each session's scheduled messages read once");
    assert.equal(count("running.sessions"), board.sessions.length);
});

test("the Markdown export reads the history once, a page at a time, makes the file once and compresses it once", async () => {
    const id = await newSession(app);

    for (let turn = 0; turn < 40; turn++) {
        await say(app, id, `turn ${turn}: ${"a few words to weigh something ".repeat(4)}`);
    }

    await app.harness.waitForIdle(context);
    const entries = await entriesIn(id);

    resetWork();
    const response = await fetch(`${base}/api/c/${id}/export`, { headers: { ...headers(), "accept-encoding": "br" } });
    const markdown = await response.text();

    console.log(`export work, ${entries} entries: ${counted()}`);
    assert.equal(response.status, 200);
    assert.match(markdown, /turn 39: a few words/);
    assert.equal(count("export.build"), 1, "the file made once");
    assert.equal(count("history.entries"), entries, `each entry read once: ${counted()}`);
    assert.equal(count("history.page"), Math.ceil(entries / 64), "in pages of 64");
    assert.equal(count("export.chars"), markdown.length);
    assert.equal(count("compress.sync"), 1, "compressed once");
    assert.equal(count("compress.bytes"), Buffer.byteLength(markdown));
});

test("the search index: one session's new message is read once and written once, and no other session is read", async () => {
    const ids: ConversationId[] = [];

    for (let n = 0; n < 5; n++) {
        const id = await newSession(app);

        await say(app, id, `the first note of session ${n}`);
        ids.push(id);
    }

    await app.harness.waitForIdle(context);
    const indexer = app.sessionSearch.indexer;

    await indexer.drain();
    await until(() => ids.every((id) => indexer.upToDate(Number(id))), "every session indexed");
    const id = ids[2]!;
    const had = await entriesIn(id);

    resetWork();
    await say(app, id, "a late note on the axolotl tank");
    await app.harness.waitForIdle(context);
    await until(() => indexer.upToDate(Number(id)), "the new message indexed");
    await indexer.drain();

    const work = counted();
    const reads = count("index.read");
    const read = count("index.entries");
    const writes = count("index.write");
    const targets = count("index.targets");
    const added = (await entriesIn(id)) - had;

    console.log(`index work, one session's message (${added} entries): ${work}`);
    assert.ok(added >= 2, "the message and its answer");
    assert.ok(reads >= 1);
    assert.equal(read, added, `each new entry read once, and no other session's: ${work}`);
    assert.ok(reads <= added + 1, `at most a read for each commit, and one to find it read to its end: ${work}`);
    assert.ok(writes <= reads);
    assert.ok(targets <= reads, `every conversation listed at most once a read (the pass's sweep): ${work}`);
});
