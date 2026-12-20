// The session search's index after a restart (PP-594, src/server/session-index.ts): an app update restarts the server,
// and the index it opens has read every conversation already. It counts them read at once ("1182 of 1184", not "652 of
// 1197" rising 3 a minute), reads no entry of the storage again, and is not made again. What changed and was not read
// before the stop (a commit just before an update kills the process, or before the index opened) is read after it,
// and only that. An index from before this kept no such record: it checks each conversation once, then never again.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { ftsQuery, indexPace, type IndexSource, type IndexTarget, SessionIndex, SessionIndexer, termsOf } from "../src/server/session-index.ts";

// As in the app: the build waits a minute after a start, so what a start counts is what the index file says.
indexPace.startMs = 60_000;

const folder = mkdtempSync(join(tmpdir(), "pp594-"));

after(() => rmSync(folder, { recursive: true, force: true }));

/** A storage of conversations, global entry ids as Pi Durable gives them, that counts what is read from it. */
class FakeStorage implements IndexSource {
    readonly entriesOf = new Map<number, EntryRecord[]>();
    readonly targets: IndexTarget[] = [];
    #next = 1;
    /** Reads of the storage, and the entries they gave (each an entry read). */
    reads = 0;
    read: number[] = [];

    add(id: number, ...texts: string[]): void {
        if (!this.targets.some((target) => target.id === id)) {
            this.targets.push({ id, folder: "/work", start: 0, order: id });
            this.entriesOf.set(id, []);
        }

        for (const text of texts) {
            const entryId = this.#next++;

            this.entriesOf.get(id)!.push({ id: entryId, conversationId: id, kind: "pi.user", model: [{ role: "user", content: text, timestamp: 1000 + entryId }] } as never);
        }
    }

    conversations(): IndexTarget[] {
        return this.targets.map((target) => ({ ...target }));
    }

    async entries(id: number, after: number, limit: number) {
        this.reads++;
        const all = (this.entriesOf.get(id) ?? []).filter((entry) => Number(entry.id) > after);
        const items = all.slice(0, limit);

        this.read.push(...items.map((entry) => Number(entry.id)));

        return { items, last: items.length === 0 ? undefined : Number(items.at(-1)!.id), more: all.length > limit };
    }

    async authors() {
        return {};
    }

    busy() {
        return false;
    }

    reset(): void {
        this.reads = 0;
        this.read = [];
    }
}

const storage = new FakeStorage();
const file = join(folder, "search", "sessions.fts.sqlite");
const log: string[] = [];

function indexer(): SessionIndexer {
    return new SessionIndexer(new SessionIndex(file, (line) => log.push(line)), storage, (line) => log.push(line));
}

const finds = (each: SessionIndexer, word: string) => each.index.search({ fts: ftsQuery(termsOf(word))!, limit: 10 }).map((hit) => hit.conversation);

for (let id = 1; id <= 40; id++) {
    storage.add(id, `note ${id} on the heron`, `more on conversation ${id}`, ...(id % 7 === 0 ? [] : [`and the wren ${id}`]));
}

// One with no entries of its own yet.
storage.targets.push({ id: 41, folder: "/work", start: 0, order: 41 });

test("a restart on an index that has read everything counts every conversation read at once and reads nothing again", async () => {
    const first = indexer();

    first.start();
    await first.drain();
    assert.deepEqual(first.progress(), { done: 41, total: 41 });
    assert.equal(new Set(storage.read).size, storage.read.length, "the first build read each entry once");
    await first.close();

    // The update: the server stops and starts again on the same files.
    storage.reset();
    const again = indexer();

    again.start();
    assert.deepEqual(again.progress(), { done: 41, total: 41 }, "every conversation counts as read as the index opens, before any batch");
    assert.ok(again.upToDate(12));
    await again.drain();
    assert.deepEqual(storage.read, [], "no entry was read again");
    assert.equal(storage.reads, 0, "the storage was not read at all");
    assert.equal(again.stats.batches, 0);
    assert.deepEqual(finds(again, "heron").length, 10, "the old rows are there");
    assert.deepEqual(
        log.filter((line) => /made again/.test(line)),
        [],
        "the index was not made again",
    );
    await again.close();
});

test("what changed before the stop and was not read yet is read after it, and only that", async () => {
    const running = indexer();

    running.start();
    await running.drain();
    // A commit just before the update killed the process: the build had not read it yet.
    storage.add(5, "a late word on the bittern");
    running.changed(5);
    storage.reset();
    await running.close();

    const again = indexer();

    again.start();
    assert.deepEqual(again.progress(), { done: 40, total: 41 });
    assert.equal(again.upToDate(5), false, "the conversation that changed is read again");
    await again.drain();
    assert.deepEqual(storage.read, [Number(storage.entriesOf.get(5)!.at(-1)!.id)], "only its new entry was read");
    assert.equal(storage.reads, 1);
    assert.deepEqual(finds(again, "bittern"), [5]);
    assert.deepEqual(again.progress(), { done: 41, total: 41 });
    await again.close();

    // Read, it is not read again at the next start.
    storage.reset();
    const third = indexer();

    third.start();
    assert.deepEqual(third.progress(), { done: 41, total: 41 });
    await third.drain();
    assert.equal(storage.reads, 0);
    await third.close();
});

test("a commit before the index opens (work that resumes at the start) is kept until it is read", async () => {
    const early = indexer();

    storage.add(9, "the egret came back");
    early.changed(9);
    early.start();
    assert.equal(early.upToDate(9), false);
    // Stopped again before the build began.
    await early.close();

    storage.reset();
    const again = indexer();

    again.start();
    assert.equal(again.upToDate(9), false, "still to read after a second stop");
    await again.drain();
    assert.equal(storage.read.length, 1);
    assert.deepEqual(finds(again, "egret"), [9]);
    await again.close();
});

test("a build stopped in the middle of a long conversation reads on from its mark after the restart", async () => {
    const batch = indexPace.batch;

    indexPace.batch = 2;

    try {
        storage.add(50, "one", "two", "three", "four", "a fifth on the plover");
        const running = indexer();

        running.start();
        storage.reset();
        // One batch of it: two of its five entries.
        await running.catchUp([50], 1);
        assert.equal(storage.read.length, 2);
        assert.equal(running.upToDate(50), false);
        await running.close();

        const again = indexer();

        again.start();
        assert.equal(again.upToDate(50), false, "not counted read with three entries to go");
        assert.deepEqual(again.progress(), { done: 41, total: 42 });
        await again.drain();
        assert.equal(new Set(storage.read).size, 5, "each entry read once");
        assert.equal(storage.read.length, 5);
        assert.deepEqual(finds(again, "plover"), [50]);
        assert.deepEqual(again.progress(), { done: 42, total: 42 });
        await again.close();
    } finally {
        indexPace.batch = batch;
    }
});

test("an index from before this kept no record of what changed: each conversation is checked once, then not again", async () => {
    // As build #559's index is: marks and rows, no record of what changed.
    const db = new DatabaseSync(file);

    db.exec("DROP TABLE IF EXISTS pending; DELETE FROM meta WHERE key <> 'version';");
    db.close();

    storage.reset();
    const old = indexer();

    old.start();
    assert.deepEqual(old.progress(), { done: 0, total: 42 }, "each is checked once");
    await old.drain();
    assert.deepEqual(storage.read, [], "checked from its mark: no entry is read again");
    assert.equal(storage.reads, 42);
    await old.close();

    storage.reset();
    const again = indexer();

    again.start();
    assert.deepEqual(again.progress(), { done: 42, total: 42 });
    await again.drain();
    assert.equal(storage.reads, 0);
    assert.deepEqual(log.filter((line) => /made again/.test(line)), []);
    await again.close();
});
