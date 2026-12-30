// A long session's first view comes in parts, newest first (PP-607): built and sent at once, a 12,000-entry view (31 MB)
// held the server's loop for 0.3 to 0.7 s, and the phone's app took a server that did not answer for one that was
// starting. What a room reads is the active transcript as Pi Durable's `context()` has it; a tab of protocol 4 gets it
// in parts that add up to the view a tab of older code gets whole. (The server answering others meanwhile:
// test/open-long-session.test.ts.)
import { type App, cleanUp, cleanUpAll, context, fakeTab, newSession, openApp, owner, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import {
    AssistantEntry,
    CompactionEntry,
    type ConversationId,
    type EntryId,
    ResetEntry,
    ToolResultEntry,
    UserEntry,
} from "@earendil-works/pi-durable";
import { activeEntries, viewParts } from "../src/server/room.ts";

let app: App;
const sizes = { ...viewParts };

before(async () => {
    app = await openApp(scriptedModel());
});

after(() =>
    cleanUpAll(
        () => Object.assign(viewParts, sizes),
        () => app?.close(),
        () => cleanUp(),
    ),
);

const user = (text: string): Message => ({ role: "user", content: [{ type: "text", text }], timestamp: Date.now() });

/** `turns` more turns in a session: a question, Pi's call, its result, and Pi's answer of about `bytes`. */
async function addTurns(id: ConversationId, turns: number, bytes = 1500, from = 0): Promise<void> {
    for (let done = 0; done < turns; ) {
        await app.harness.commit(async (tx) => {
            for (let batch = 0; batch < 50 && done < turns; batch++, done++) {
                const n = from + done;
                const call = fauxToolCall("bash", { command: `echo ${n}` }, { id: `call-${id}-${n}` });

                await tx.appendEntry(UserEntry, id, { model: [user(`Question ${n}`)] });
                await tx.appendEntry(AssistantEntry, id, { model: [fauxAssistantMessage([call], { stopReason: "toolUse" })] });
                await tx.appendEntry(ToolResultEntry, id, {
                    model: [{ role: "toolResult", toolCallId: call.id, toolName: "bash", content: [{ type: "text", text: `${n}` }], isError: false, timestamp: Date.now() }],
                    data: { diagnostics: [] },
                });
                await tx.appendEntry(AssistantEntry, id, { model: [fauxAssistantMessage([fauxText(`Answer ${n}: ${"words ".repeat(bytes / 6)}`)])] });
            }
        }, context);
    }
}

/** The ids of the active transcript as Pi Durable's `context()` reads it, and as a room reads it. */
async function both(id: ConversationId): Promise<{ context: number[]; room: number[] }> {
    const conversation = (await app.harness.conversation(id, context))!;

    return {
        context: (await conversation.context(context)).entries.map((entry) => Number(entry.id)),
        room: (await activeEntries(conversation)).map((entry) => Number(entry.id)),
    };
}

test("a room reads the active transcript as Pi Durable's context does, a page at a time", async () => {
    const id = await newSession(app);

    // Past one page of the read, with no head marker yet.
    await addTurns(id, 150);
    let read = await both(id);

    assert.equal(read.context.length, 600);
    assert.deepEqual(read.room, read.context, "no marker");

    // A compaction that keeps nothing before it, then more turns.
    await app.harness.commit(async (tx) => {
        await tx.appendEntry(CompactionEntry, id, { model: [user("Summary one")], head: "self", data: { reason: "threshold" } });
    }, context);
    await addTurns(id, 80, 1500, 150);
    read = await both(id);
    assert.deepEqual(read.room, read.context, "a compaction of all before it");

    // A compaction that keeps the newest turns before it: its head is an entry before the marker.
    const kept = read.context.at(-40)!;

    await app.harness.commit(async (tx) => {
        await tx.appendEntry(CompactionEntry, id, { model: [user("Summary two")], head: kept as unknown as EntryId, data: { reason: "threshold" } });
    }, context);
    await addTurns(id, 70, 1500, 230);
    read = await both(id);
    assert.equal(read.context.length, 1 + 40 + 70 * 4, "the marker, the entries it kept, and those after");
    assert.deepEqual(read.room, read.context, "a compaction that keeps some");

    // A fork inherits its source's transcript up to where it forks.
    const answer = (await (await app.harness.conversation(id, context))!.context(context)).entries
        .slice(0, -100)
        .findLast((entry) => (entry.model?.[0] as { stopReason?: string } | undefined)?.stopReason === "stop")!;
    const { id: fork } = await app.commands.fork(id, owner(app), { entryId: Number(answer.id) });

    await addTurns(fork, 10, 1500, 1000);
    read = await both(fork);
    assert.ok(read.context.length > 100);
    assert.deepEqual(read.room, read.context, "a fork");

    // A reset starts afresh.
    await app.harness.commit(async (tx) => {
        await tx.appendEntry(ResetEntry, id, { model: [user("Start again")], head: "self" });
    }, context);
    await addTurns(id, 3, 1500, 2000);
    read = await both(id);
    assert.equal(read.context.length, 1 + 3 * 4);
    assert.deepEqual(read.room, read.context, "a reset");
});

type ViewEvent = { full: boolean; more?: number; entries: { id: number }[]; order?: number[] };

/** The views a tab got, merged as `mergeView` in web/store.js does: entries by id, the last order, and what is left. */
function merged(views: ViewEvent[]): { order: number[]; entries: Map<number, unknown> } {
    let order: number[] = [];
    let entries = new Map<number, unknown>();

    for (const view of views) {
        entries = view.full ? new Map() : entries;
        order = view.order ?? (view.full ? [] : order);

        for (const entry of view.entries) {
            entries.set(entry.id, entry);
        }

        const keep = new Set(order);

        for (const key of entries.keys()) {
            if (!keep.has(key)) {
                entries.delete(key);
            }
        }
    }

    return { order, entries };
}

/** A merged view's entries in its order. */
const inOrder = (view: ReturnType<typeof merged>) => view.order.map((id) => view.entries.get(id));

const viewsOf = (tab: ReturnType<typeof fakeTab>) => tab.events.filter((each) => each.event === "view").map((each) => each.data as unknown as ViewEvent);

/** Whether the tab has its whole view: a view came that names no `more`. */
const whole = (tab: ReturnType<typeof fakeTab>) => viewsOf(tab).some((view) => view.more === undefined);

test("a tab of protocol 4 gets a long view in parts, newest first, which add up to the whole view", async () => {
    const id = await newSession(app);

    await addTurns(id, 200);
    viewParts.bytes = 24 * 1024;

    try {
        // Older code: the whole view at once, as before.
        const old = fakeTab(id, owner(app), 3);

        await app.attach(old.client);
        const oldViews = viewsOf(old);

        assert.equal(oldViews.length, 1);
        assert.equal(oldViews[0]!.more, undefined);
        const all = merged(oldViews);

        assert.equal(all.order.length, 800);
        app.detach(old.client);

        const tab = fakeTab(id, owner(app), 4);

        await app.attach(tab.client);
        const first = viewsOf(tab)[0]!;

        // The first view: the newest entries, the rest still to come.
        assert.equal(first.full, true);
        assert.ok((first.more ?? 0) > 0, "more to come");
        assert.ok(first.entries.length < 60, `a part (${first.entries.length} entries)`);
        assert.deepEqual(first.order, all.order.slice(-first.order!.length), "the newest");
        assert.ok(JSON.stringify(first.entries).length < 2 * viewParts.bytes);

        await until(() => whole(tab), "the whole view");
        // The parts end with the first view that names no more. An update the room sends after it (a slow machine's
        // late change: Build APK #656) is no part: it names no more either, and never comes between the parts.
        const got = viewsOf(tab);
        const end = got.findIndex((view) => view.more === undefined);
        const views = got.slice(0, end + 1);

        assert.ok(
            got.slice(end + 1).every((view) => view.more === undefined && !view.full),
            `after the whole view only updates: ${JSON.stringify(got.slice(end + 1).map((view) => ({ full: view.full, more: view.more, entries: view.entries.length })))}`,
        );

        assert.ok(views.length > 10, `${views.length} parts`);

        // Each part: older entries than the one before, each at most about a part's size.
        for (let index = 1; index < views.length; index++) {
            const part = views[index]!;
            const before = Math.min(...views[index - 1]!.entries.map((entry) => entry.id));

            assert.equal(part.full, false);
            assert.ok(part.entries.every((entry) => entry.id < before), `part ${index} is older`);
            assert.ok(JSON.stringify(part.entries).length < 2 * viewParts.bytes, `part ${index} is small`);
            assert.equal(part.more === undefined, index === views.length - 1, "only the last names no more");
        }

        const joined = merged(views);

        assert.deepEqual(joined.order, all.order, "the same order as the whole view");
        assert.deepEqual(inOrder(joined), inOrder(all), "the same entries");
        app.detach(tab.client);
    } finally {
        Object.assign(viewParts, sizes);
    }
});

test("what comes while parts are on their way goes once, in its place; a tab that leaves gets no more", async () => {
    const id = await newSession(app);

    await addTurns(id, 60);
    viewParts.bytes = 16 * 1024;

    try {
        const tab = fakeTab(id, owner(app), 4);
        // The tab takes nothing for now: the parts wait.
        let taking = false;

        tab.client.backlog = () => (taking ? 0 : Number.POSITIVE_INFINITY);
        await app.attach(tab.client);
        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(viewsOf(tab).length, 1, "the parts wait while the tab takes nothing");

        // A new message comes meanwhile: it goes as an update, with the order of what the tab has.
        await app.harness.commit(async (tx) => {
            await tx.appendEntry(UserEntry, id, { model: [user("A new question")] });
        }, context);
        await until(() => viewsOf(tab).some((view) => view.entries.length === 1), "the new message");
        const update = viewsOf(tab).at(-1)!;

        assert.ok((update.more ?? 0) > 0, "still in parts");
        assert.equal(update.order!.at(-1), update.entries[0]!.id);

        taking = true;
        await until(() => whole(tab), "the whole view");
        const full = fakeTab(id, owner(app), 2);

        await app.attach(full.client);
        const all = merged(viewsOf(full));
        const got = merged(viewsOf(tab));

        assert.deepEqual(got.order, all.order);
        assert.deepEqual(inOrder(got), inOrder(all));
        // Each entry went once.
        const sent = viewsOf(tab).flatMap((view) => view.entries.map((entry) => entry.id));

        assert.equal(new Set(sent).size, sent.length);
        app.detach(full.client);
        app.detach(tab.client);

        // A tab that leaves while parts are on their way gets no more of them.
        const leaving = fakeTab(id, owner(app), 4);

        await app.attach(leaving.client);
        app.detach(leaving.client);
        const count = leaving.events.length;

        await new Promise((resolve) => setTimeout(resolve, 100));
        assert.equal(leaving.events.length, count);
        assert.equal(whole(leaving), false);
    } finally {
        Object.assign(viewParts, sizes);
    }
});

