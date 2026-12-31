// The Grid's work, counted (PP-715, after Chord's cost guards): what the server does for a change, per hop, which does not
// depend on the machine as times do. With no Grid page open a beat of the session list does nothing for it; with three
// tabs, one session's change is read once, made JSON once and sent to each tab; a card's conversation goes whole once,
// then as what changed (Chord's delta), diffed and made JSON once however many tabs show it; and a tab that does not
// keep up gets what changed meanwhile as one update once it does.
import { type App, cleanUp, fakeTab, newSession, openApp, owner, say, scriptedModel, lastText, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { after, before, test } from "node:test";
import { applyImmutable, type Op } from "@earendil-works/chord/delta";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import { TALK_BACKLOG, TALK_OPS_PROTOCOL, type TalkValue } from "../src/server/room.ts";
import { resetWork, type WorkName, workCounts } from "../src/server/work.ts";

const route: FauxResponseStep = (request) => {
    const { text } = lastText(request as never);

    return fauxAssistantMessage([fauxText(`An answer to "${text}", long enough to weigh something: ${"words ".repeat(40)}`)]);
};

let app: App;
let server: Server;
let base = "";

before(async () => {
    const model = scriptedModel(route);

    model.setResponses(Array.from({ length: 1000 }, () => route));
    app = await openApp(model);
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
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

/** The pages a stream's tab shows, as the app says them (`web/references.js`). */
async function holdPage(stream: ReturnType<typeof openStream>, refs: string[]): Promise<void> {
    const connection = stream.events.find((each) => each.event === "hello")?.data.connection;
    const response = await fetch(`${base}/api/references`, {
        method: "POST",
        headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1", "content-type": "application/json" },
        body: JSON.stringify({ connection, refs }),
    });

    assert.equal(response.status, 200, await response.text());
}

/** An event stream as a browser opens it (protocol 5), collecting its events until closed. */
function openStream(tab: string) {
    const events: { event: string; data: Record<string, unknown> }[] = [];
    const stop = new AbortController();
    const done = (async () => {
        const response = await fetch(`${base}/api/events?tab=${tab}&p=${TALK_OPS_PROTOCOL}`, {
            headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1" },
            signal: stop.signal,
        });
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

test("no Grid page open: a beat of the session list reads nothing for it and sends nothing", async () => {
    const id = await newSession(app);

    await settle(600);
    resetWork();
    await app.commands.updateSession(id, owner(app), { title: "Renamed with nobody watching" });
    await settle(900);

    assert.equal(count("feed.beat"), 0, "no list read for the Grid");
    assert.equal(count("feed.list"), 0);
    assert.equal(count("send:ext"), 0, "nothing sent to a tab");
});

test("three Grid tabs: one session's change is read once a beat, made JSON once, and sent to each tab", async () => {
    const id = await newSession(app);
    const streams = ["work-tab-one", "work-tab-two", "work-tab-three"].map(openStream);

    try {
        await until(() => streams.every((stream) => stream.events.some((each) => each.event === "hello")), "three tabs connected");

        // Each tab shows the Grid's page, as the app tells the server (PP-732).
        for (const stream of streams) {
            await holdPage(stream, ["page:grid:main"]);
        }

        await settle(900);
        resetWork();
        const before = streams.map((stream) => stream.events.length);
        const changedOf = (stream: (typeof streams)[number], from: number) =>
            stream.events.slice(from).filter((each) => each.event === "ext" && each.data.module === "grid" && each.data.event === "changed" && (each.data.data as { id?: number }).id === id);

        await app.commands.updateSession(id, owner(app), { title: "Renamed with three tabs" });
        await until(() => streams.every((stream, index) => changedOf(stream, before[index]!).some((each) => (each.data.data as { title?: string }).title === "Renamed with three tabs")), "each tab told");
        await settle(600);

        const ext = streams.map((stream, index) => stream.events.slice(before[index]).filter((each) => each.event === "ext").length);

        console.log(`grid work, one session's change with three tabs (${ext[0]} events each): ${JSON.stringify(workCounts())}`);

        assert.ok(ext.every((n) => n === ext[0]), `each tab got the same: ${ext.join(", ")}`);
        assert.ok(count("feed.beat") >= 1);
        assert.equal(count("feed.list"), count("feed.beat"), "the person's list read once a beat, whoever listens (changed, removed) and however many tabs");
        assert.equal(count("encode:ext"), ext[0], `each of the Grid's events made JSON once, not once a tab: ${JSON.stringify(workCounts())}`);
        assert.equal(count("send:ext"), ext[0]! * 3, "and sent to each of the three tabs");
        // The app's own session list, as each beat sends it: made JSON once for the three tabs too.
        assert.equal(count("encode:sessions"), count("feed.beat"), `the session list made JSON once a beat, not once a tab: ${JSON.stringify(workCounts())}`);
    } finally {
        for (const stream of streams) {
            await holdPage(stream, []);
        }

        await Promise.all(streams.map((stream) => stream.close()));
    }
});

/** The `talk` events a tab got of a session. */
const talksOf = (tab: ReturnType<typeof fakeTab>, id: ConversationId) =>
    tab.events.filter((each) => each.event === "talk" && each.data.conversationId === id).map((each) => each.data as Partial<TalkValue> & { ops?: Op[] });
/** The conversation as a tab of protocol 5 has it: the last whole, and what changed since applied on it. */
function heldBy(tab: ReturnType<typeof fakeTab>, id: ConversationId): TalkValue | undefined {
    let value: TalkValue | undefined;

    for (const talk of talksOf(tab, id)) {
        value = talk.ops === undefined ? { items: talk.items!, start: talk.start!, live: talk.live! } : applyImmutable(value, talk.ops);
    }

    return value;
}
const lastWords = (value: TalkValue | undefined) => {
    const last = value?.items.at(-1);

    return last !== undefined && "text" in last ? last.text : undefined;
};

test("a card's conversation goes whole once, then as what changed: diffed and made JSON once for three tabs, a fraction of the whole", async () => {
    const id = await newSession(app);

    for (let index = 0; index < 10; index++) {
        await say(app, id, `message ${index}`);
    }

    const tabs = [0, 1, 2].map(() => fakeTab(undefined, owner(app), TALK_OPS_PROTOCOL));
    const old = fakeTab(undefined, owner(app), TALK_OPS_PROTOCOL - 1);

    try {
        for (const tab of [...tabs, old]) {
            await app.attach(tab.client);
            app.setTalks(owner(app), tab.client.connection, [id]);
        }

        await until(() => [...tabs, old].every((tab) => talksOf(tab, id).length > 0), "the first whole in each tab");
        const whole = JSON.stringify(talksOf(tabs[0]!, id)[0]).length;

        assert.equal(heldBy(tabs[0]!, id)!.items.length, 20, "ten messages and their answers");
        await settle(1200);
        resetWork();
        const before = tabs.map((tab) => talksOf(tab, id).length);
        const oldBefore = talksOf(old, id).length;

        await say(app, id, "one more");
        await until(() => tabs.every((tab) => lastWords(heldBy(tab, id))?.startsWith('An answer to "one more"') === true), "the answer in each tab");
        await until(() => heldBy(tabs[0]!, id)!.live.busy === false, "the run's end");
        await settle(1200);

        const updates = tabs.map((tab, index) => talksOf(tab, id).slice(before[index]));

        assert.ok(updates.every((list) => list.length === updates[0]!.length && list.every((each) => each.ops !== undefined)), "each update what changed, never the whole again");
        const oldUpdates = talksOf(old, id).length - oldBefore;
        const work = JSON.stringify(workCounts());

        console.log(`grid work, a new message in a card shown in three tabs and an older one (whole ${whole} bytes): ${work}`);

        assert.ok(count("talk.diff") >= updates[0]!.length && count("talk.diff") <= count("talk.compute"), `one diff a beat for the three tabs, not three: ${work}`);
        assert.equal(count("talk.ops"), updates[0]!.length * 3, work);
        assert.equal(count("talk.whole") + count("talk.live"), oldUpdates, `only the older tab's are whole: ${work}`);
        assert.equal(count("encode:talk"), updates[0]!.length + oldUpdates, `made JSON once an update for the three tabs: ${work}`);
        assert.equal(count("send:talk"), updates[0]!.length * 3 + oldUpdates, work);

        const largest = Math.max(...updates[0]!.map((each) => JSON.stringify(each).length));

        assert.ok(largest * 4 < whole, `an update is a fraction of the whole: ${largest} of ${whole} bytes`);

        // What the tabs have is what the server has: unchanged items kept.
        const room = await app.room(id);
        const now = room.talk()!;

        assert.deepEqual(heldBy(tabs[1]!, id), { items: now.items, start: now.start, live: now.live });

        // A tab of older code still gets its items whole when they changed.
        assert.ok(talksOf(old, id).at(-1)!.ops === undefined);
        assert.equal(lastWords({ items: talksOf(old, id).findLast((each) => each.items !== undefined)!.items!, start: false, live: { busy: false, steps: 0 } })?.startsWith('An answer to "one more"'), true);
    } finally {
        for (const tab of [...tabs, old]) {
            app.detach(tab.client);
        }
    }
});

test("a tab that does not keep up is held, then gets what changed meanwhile as one update", async () => {
    const id = await newSession(app);

    await say(app, id, "first");
    const tab = fakeTab(undefined, owner(app), TALK_OPS_PROTOCOL);
    let behind = 0;

    tab.client.backlog = () => behind;

    try {
        await app.attach(tab.client);
        app.setTalks(owner(app), tab.client.connection, [id]);
        await until(() => talksOf(tab, id).length > 0, "the first whole");
        behind = TALK_BACKLOG + 1;
        resetWork();
        const sent = talksOf(tab, id).length;

        await say(app, id, "second");
        await say(app, id, "third");
        await settle(1500);
        assert.equal(talksOf(tab, id).length, sent, "nothing while it is behind");
        assert.ok(count("talk.held") >= 1);

        behind = 0;
        await until(() => talksOf(tab, id).length > sent, "what changed, once it keeps up");
        await settle(1200);
        const after = talksOf(tab, id).slice(sent);

        assert.equal(after.length, 1, "one update for both messages");
        assert.ok(after[0]!.ops !== undefined, "as what changed");
        assert.deepEqual(
            heldBy(tab, id)!.items.map((item) => ("text" in item ? item.text.split(",")[0] : item.kind)),
            ["first", 'An answer to "first"', "second", 'An answer to "second"', "third", 'An answer to "third"'],
        );
    } finally {
        app.detach(tab.client);
    }
});

test("no card shows a session: a message to it works out no conversation for cards", async () => {
    const id = await newSession(app);

    await settle(1200);
    resetWork();
    await say(app, id, "nobody looks");
    await settle(1300);
    assert.equal(count("talk.compute"), 0);
    assert.equal(count("send:talk"), 0);
});
