// Sessions' conversations in cards (PP-712, the Grid's large cards, `pocket.useTalk`): a tab gets the newest items of a
// session it shows in a card (what a person and Pi wrote, with times; Pi's steps; what Pi writes now) only while it asks,
// only what the person may see, and the items only when they changed.
import { type App, cleanUp, fakeTab, lastText, newSession, openApp, owner, say, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { MAX_TALKS } from "../src/server/app.ts";
import { createHandler } from "../src/server/http.ts";
import { type ClientEntry, TALK_BYTES, TALK_ITEMS, TALK_TEXT, talkOf } from "../src/server/projection.ts";
import type { TalkSummary } from "../src/server/room.ts";

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.includes("read the notes")) {
        return fauxAssistantMessage([fauxText("calling read"), fauxToolCall("read", { path: "notes.txt" })], { stopReason: "toolUse" });
    }

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText("read them")]);
    }

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};

let app: App;
let server: Server;
let base = "";

before(async () => {
    const model = scriptedModel(route);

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

const talks = (tab: ReturnType<typeof fakeTab>, id?: ConversationId) =>
    tab.events
        .filter((each) => each.event === "talk")
        .map((each) => each.data as unknown as Partial<TalkSummary> & { conversationId: ConversationId })
        .filter((talk) => id === undefined || talk.conversationId === id);
/** The items as a tab has them: an update without items keeps the last. */
const items = (tab: ReturnType<typeof fakeTab>, id: ConversationId) => talks(tab, id).findLast((talk) => talk.items !== undefined)?.items ?? [];
const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const shape = (list: TalkSummary["items"]) => list.map((item) => ("text" in item ? `${item.kind}: ${item.text}` : `${item.kind}: ${item.count}`));

test("a card's conversation: what was written with times, Pi's steps between, from its start; only while asked", async () => {
    const open = await newSession(app);
    const other = await newSession(app);

    await say(app, other, "hello there");
    const tab = fakeTab(open, owner(app));

    try {
        await app.attach(tab.client);
        app.setTalks(owner(app), tab.client.connection, [other]);
        await until(() => talks(tab, other).length > 0, "the first talk");
        const first = talks(tab, other)[0]!;

        assert.deepEqual(shape(first.items!), ["user: hello there", "assistant: echo: hello there"]);
        assert.equal(first.start, true, "it reaches the conversation's start");
        assert.ok(first.items!.every((item) => typeof item.at === "number"), "each with its time");
        assert.equal(first.live?.busy, false);

        // Being in a card is not being there: the session's tabs leave it out.
        const room = await app.room(other);

        assert.equal(room.clients.size, 0);
        assert.equal(room.talkers.size, 1);

        writeFileSync(join(work, "notes.txt"), "remember the milk");
        await say(app, other, "read the notes");
        await until(() => items(tab, other).at(-1)?.kind === "assistant" && "text" in items(tab, other).at(-1)! && (items(tab, other).at(-1) as { text: string }).text === "read them", "the answer");
        assert.deepEqual(shape(items(tab, other)).slice(-4), ["user: read the notes", "assistant: calling read", "steps: 1", "assistant: read them"]);

        // Nothing changed: nothing more is sent.
        await until(() => talks(tab, other).at(-1)?.live?.busy === false, "the run's end");
        await settle(1300);
        const sent = talks(tab, other).length;

        await settle(1300);
        assert.equal(talks(tab, other).length, sent);

        // Out of sight: nothing more, and the view closes as for a tab that left.
        app.setTalks(owner(app), tab.client.connection, []);
        await until(() => room.talkers.size === 0, "the card to be dropped");
        await say(app, other, "and again");
        await settle(1300);
        assert.equal(talks(tab, other).length, sent);
    } finally {
        app.detach(tab.client);
    }
});

test(`at most ${MAX_TALKS} conversations, only the person's, and they end with the tab or the access`, async () => {
    const mine = await newSession(app);
    const theirs = await newSession(app);
    const sam = app.config.addUser("Sam", "guest", [String(mine)]).user;
    const tab = fakeTab(undefined, sam);

    try {
        await app.attach(tab.client);
        app.setTalks(sam, tab.client.connection, [theirs, mine, 99_999 as unknown as ConversationId]);
        assert.deepEqual([...(tab.client.talks ?? [])], [mine]);
        await until(() => talks(tab).length > 0, "Sam's talk");
        await settle(200);
        assert.ok(talks(tab).every((talk) => talk.conversationId === mine));

        app.detach(tab.client);
        assert.equal(tab.client.talks, undefined);
        const room = await app.room(mine);

        await until(() => room.talkers.size === 0, "the card to end with the tab");
    } finally {
        app.detach(tab.client);
        app.config.removeUser(sam.id);
    }

    const many = await Promise.all(Array.from({ length: MAX_TALKS + 3 }, () => newSession(app)));
    const owners = fakeTab(undefined, owner(app));

    try {
        await app.attach(owners.client);
        app.setTalks(owner(app), owners.client.connection, many);
        assert.equal(owners.client.talks?.size, MAX_TALKS);
    } finally {
        app.detach(owners.client);
    }
});

test("the talks route checks what it is given, and the hello says the server sends them", async () => {
    const headers = { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1", "content-type": "application/json" };
    const post = (body: unknown) => fetch(`${base}/api/talks`, { method: "POST", headers, body: JSON.stringify(body) });

    assert.equal((await post({ connection: "c", ids: "1,2" })).status, 400);
    assert.equal((await post({ connection: "c", ids: [], seq: 1.5 })).status, 400);
    assert.equal((await post({ connection: "c", ids: [] })).status, 200);
});

test("a card gets the newest items, each text cut, all within a size, starting where the session does", () => {
    const user = (id: number, text: string): ClientEntry => ({ id, kind: "user", text, images: 0, at: id });
    const pi = (id: number, text: string, calls = 0): ClientEntry => ({
        id,
        kind: "assistant",
        blocks: [...(text === "" ? [] : [{ type: "text" as const, text }]), ...Array.from({ length: calls }, (_, index) => ({ type: "toolCall" as const, id: `c${id}-${index}`, name: "bash", args: {} }))],
        at: id,
    });
    const idle = { busy: false };
    const short = talkOf([user(1, "hi"), pi(2, "", 2), pi(3, "", 1), pi(4, "done")], idle, true);

    assert.deepEqual(shape(short.items), ["user: hi", "steps: 3", "assistant: done"], "steps in a row count as one item");
    assert.equal(short.start, true);

    const long = talkOf([user(1, "x".repeat(TALK_TEXT + 50))], idle, true);

    assert.equal((long.items[0] as { text: string }).text.length, TALK_TEXT);
    assert.equal((long.items[0] as { clipped?: boolean }).clipped, true);

    const many = talkOf(Array.from({ length: TALK_ITEMS + 10 }, (_, index) => user(index + 1, `m${index + 1}`)), idle, true);

    assert.equal(many.items.length, TALK_ITEMS);
    assert.equal(many.start, false, "the first ones were left out: not its start");

    const big = talkOf(Array.from({ length: 20 }, (_, index) => user(index + 1, "y".repeat(TALK_TEXT))), idle, true);

    assert.ok(JSON.stringify(big.items).length <= TALK_BYTES + TALK_TEXT, JSON.stringify(big.items).length.toString());
    assert.ok(big.items.length < 20 && big.items.at(-1)!.id === 20, "the newest kept");

    const writing = talkOf([user(1, "go")], { busy: true, generation: { attempt: 1, message: { blocks: [{ type: "text", text: "half" }, { type: "toolCall", id: "t", name: "read", args: {} }] } } }, true);

    assert.deepEqual(writing.live, { busy: true, text: "half", steps: 1 });
    assert.deepEqual(shape(talkOf([{ id: 1, kind: "compaction", summary: "s" }, user(2, "after")], idle, false).items), ["event: Context compacted", "user: after"]);
});
