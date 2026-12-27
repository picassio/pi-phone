// The database's cleanup at a start (PP-573, `db-maintenance.ts`), on Pi Durable 1.8's own schema with rows written
// as its tables hold them: the purge keeps a group a conversation that stays needs (a fork's parent, a subagent's owner
// through its task) or that holds unfinished work, and deletes every row of the rest; slimming touches only images in
// tools' results before the conversation's newest head, never the owner's own images nor a fork's parent; the copy
// comes first and is whole; no room, an older database, or a plan it cannot read changes nothing; a stop at any step
// leaves the database whole and the next start says so and tidies up; going back puts the copy in.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type TestContext, test } from "node:test";
import { applySqliteMigrations } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
    CLEANUP_COPY,
    COMPACT_FILE,
    DATABASE,
    type MaintenancePlan,
    purgeConversations,
    readLast,
    requestRestoreCopy,
    RESTORE_ASIDE,
    restoreCopyIfRequested,
    ROW_STEPS,
    type RowStep,
    runMaintenance,
    slimImages,
    tidyAtStart,
    writeLast,
} from "../src/server/db-maintenance.ts";
import { startupNow, startupStep, startupText } from "../src/server/startup-step.ts";

function folder(t: TestContext): string {
    const dir = mkdtempSync(join(tmpdir(), "pi-phone-maintenance-test-"));

    t.after(() => rmSync(dir, { recursive: true, force: true }));

    return dir;
}

let nextId = 1000;

/** A row id, and its `record_ids` row, as Pi Durable writes them. */
function id(database: DatabaseSync, type: string): number {
    const made = nextId++;

    database.prepare("INSERT INTO record_ids (id, record_type) VALUES (?, ?)").run(made, type);

    return made;
}

/** A schema 3 database, as Pi Durable 1.8 leaves it, open for writing rows. */
async function schemaThree(dir: string): Promise<DatabaseSync> {
    const file = join(dir, DATABASE);
    const database = await openNodeSqliteDatabase(file);

    await applySqliteMigrations(database);
    await database.close();

    const raw = new DatabaseSync(file);

    raw.exec("PRAGMA journal_mode = WAL");
    raw.exec("UPDATE durable_metadata SET next_seq = 500");

    return raw;
}

function conversation(database: DatabaseSync, { parent, ownerTask }: { parent?: number; ownerTask?: number } = {}): number {
    const made = id(database, "conversation");

    database
        .prepare("INSERT INTO conversations (id, owner_conversation_id, owner_task_id, record) VALUES (?, NULL, ?, ?)")
        .run(made, ownerTask ?? null, JSON.stringify({ id: made, ...(parent === undefined ? {} : { parent: { conversationId: parent, entryId: 1 } }) }));

    return made;
}

function task(database: DatabaseSync, conversationId: number, status = "terminal"): number {
    const made = id(database, "task");

    database.prepare("INSERT INTO tasks (id, conversation_id, kind, status, abort_requested, background, record) VALUES (?, ?, 'pi.tool', ?, 0, 0, '{}')").run(made, conversationId, status);

    return made;
}

/** A conversation-scoped document with two revisions. */
function document(database: DatabaseSync, owner: number): number {
    const made = id(database, "document");

    database
        .prepare("INSERT INTO documents (id, kind, family, key_value, scope_kind, owner_id, created_at, retired_at, record) VALUES (?, 'pocket.authors', 0, '', 'conversation', ?, 1, NULL, '{}')")
        .run(made, owner);
    database.prepare("INSERT INTO document_revisions (document_id, seq, kind, version, content) VALUES (?, 1, 'base', 1, '{}'), (?, 2, 'delta', 1, '[]')").run(made, made);

    return made;
}

const IMAGE = "A".repeat(40_000);

type Block = { type: string; text?: string; data?: string; mimeType?: string };

/** An entry: `head` set makes it a compaction's (its first kept entry). */
function entry(database: DatabaseSync, conversationId: number, record: Record<string, unknown>, head?: number): number {
    const made = id(database, "entry");

    database.prepare("INSERT INTO entries (id, conversation_id, head, commit_seq, record) VALUES (?, ?, ?, 1, ?)").run(made, conversationId, head ?? null, JSON.stringify({ ...record, id: made, conversationId }));

    return made;
}

const toolCall = (callId: string, path: string) => ({ kind: "pi.assistant", model: [{ role: "assistant", content: [{ type: "toolCall", id: callId, name: "read", arguments: { path } }] }] });
const toolResult = (callId: string, blocks: Block[]) => ({ kind: "pi.tool-result", model: [{ role: "toolResult", toolCallId: callId, toolName: "read", content: blocks }] });
const userImage = () => ({ kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: "look" }, { type: "image", data: IMAGE, mimeType: "image/png" }] }] });

function recordOf(database: DatabaseSync, entryId: number): { model: { content: Block[] }[] } {
    return JSON.parse(String((database.prepare("SELECT record FROM entries WHERE id = ?").get(entryId) as { record: string }).record)) as { model: { content: Block[] }[] };
}

const count = (database: DatabaseSync, sql: string, ...args: number[]) => Number((database.prepare(sql).get(...args) as { n: number }).n);

test("the purge deletes a removed group's every row, its subagents' too, and keeps what a conversation that stays needs", async (t) => {
    const database = await schemaThree(folder(t));
    // A removed session with a subagent (owned through a task of the session's, as pi-phone's are).
    const gone = conversation(database);
    const anchor = task(database, gone);
    const subagent = conversation(database, { ownerTask: anchor });

    entry(database, gone, { kind: "pi.user" });
    entry(database, subagent, { kind: "pi.user" });
    document(database, gone);
    document(database, subagent);
    // A removed session a live fork reads.
    const parent = conversation(database);

    entry(database, parent, { kind: "pi.user" });
    conversation(database, { parent });
    // A removed session with unfinished work.
    const busy = conversation(database);

    task(database, busy, "waiting");
    // A session that stays, untouched.
    const stays = conversation(database);

    entry(database, stays, { kind: "pi.user" });
    document(database, stays);

    const before = count(database, "SELECT count(*) AS n FROM record_ids");
    const result = purgeConversations(database, { [gone]: [gone], [parent]: [parent], [busy]: [busy], absent: [999_999] });

    assert.deepEqual(result.purgedKeys.sort(), [String(gone), "absent"].sort());
    assert.deepEqual(result.keptKeys.sort(), [String(parent), String(busy)].sort());
    assert.deepEqual(result.conversations.sort(), [gone, subagent].sort(), "the subagent with its session");

    for (const each of [gone, subagent]) {
        assert.equal(count(database, "SELECT count(*) AS n FROM conversations WHERE id = ?", each), 0);
        assert.equal(count(database, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", each), 0);
        assert.equal(count(database, "SELECT count(*) AS n FROM documents WHERE owner_id = ?", each), 0);
    }

    assert.equal(count(database, "SELECT count(*) AS n FROM tasks WHERE conversation_id = ?", gone), 0);
    assert.equal(count(database, "SELECT count(*) AS n FROM document_revisions r LEFT JOIN documents d ON d.id = r.document_id WHERE d.id IS NULL"), 0, "no revision left without its document");
    assert.equal(count(database, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", parent), 1, "the fork's parent stays");
    assert.equal(count(database, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", stays), 1);
    // 2 conversations, 2 entries, 1 task, 2 documents.
    assert.equal(count(database, "SELECT count(*) AS n FROM record_ids"), before - 7, "their ids' rows go; durable_metadata is untouched");
    assert.equal(count(database, "SELECT next_seq AS n FROM durable_metadata"), 500);
    database.close();
});

test("the purge keeps a removed session whose subagent became a session of its own (PP-697): the new session reads the subagent's entries", async (t) => {
    const database = await schemaThree(folder(t));
    const gone = conversation(database);
    const subagent = conversation(database, { ownerTask: task(database, gone) });

    entry(database, subagent, { kind: "pi.user" });
    // The new session: ownerless, forked from the subagent.
    const split = conversation(database, { parent: subagent });
    const result = purgeConversations(database, { [gone]: [gone] });

    assert.deepEqual(result.keptKeys, [String(gone)]);
    assert.deepEqual(result.purgedKeys, []);
    assert.equal(count(database, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", subagent), 1, "the subagent's entries stay");
    assert.equal(count(database, "SELECT count(*) AS n FROM conversations WHERE id = ?", split), 1);
    database.close();
});

test("slimming: tools' images before the newest head become a line naming the tool, the file and the size; nothing else changes", async (t) => {
    const database = await schemaThree(folder(t));
    const session = conversation(database);

    entry(database, session, toolCall("c1", "/work/shot.png"));
    const old = entry(database, session, toolResult("c1", [{ type: "text", text: "Read image file" }, { type: "image", data: IMAGE, mimeType: "image/png" }]));
    const ownImage = entry(database, session, userImage());
    const firstKept = entry(database, session, { kind: "pi.user", model: [{ role: "user", content: [{ type: "text", text: "after" }] }] });

    entry(database, session, { kind: "pi.compaction" }, firstKept);
    entry(database, session, toolCall("c2", "/work/new.png"));
    const recent = entry(database, session, toolResult("c2", [{ type: "image", data: IMAGE, mimeType: "image/png" }]));
    // A fork's parent, compacted too: a fork reads its entries, so none changes.
    const parent = conversation(database);

    entry(database, parent, toolCall("c3", "/work/p.png"));
    const parentOld = entry(database, parent, toolResult("c3", [{ type: "image", data: IMAGE, mimeType: "image/png" }]));
    const parentKept = entry(database, parent, { kind: "pi.user", model: [] });

    entry(database, parent, { kind: "pi.compaction" }, parentKept);
    conversation(database, { parent });

    const estimate = slimImages(database, { write: false });

    assert.deepEqual(estimate, { entries: 1, images: 1, bytes: IMAGE.length });
    assert.equal(recordOf(database, old).model[0]!.content[1]!.type, "image", "an estimate writes nothing");

    const steps: number[] = [];
    const done = slimImages(database, { write: true, progress: (at) => steps.push(at) });

    assert.deepEqual(done, estimate);
    assert.ok(steps.length > 0, "it told its progress");
    const slimmed = recordOf(database, old).model[0]!.content;

    assert.equal(slimmed[0]!.text, "Read image file", "the result's text stays");
    assert.deepEqual(slimmed[1], {
        type: "text",
        text: "[Image removed to free space on the phone (the owner's storage cleanup): read of /work/shot.png, image/png, 30 KB]",
    });
    assert.equal(recordOf(database, ownImage).model[0]!.content[1]!.data, IMAGE, "the owner's own image stays");
    assert.equal(recordOf(database, recent).model[0]!.content[0]!.data, IMAGE, "in the model's context: stays");
    assert.equal(recordOf(database, parentOld).model[0]!.content[0]!.data, IMAGE, "a fork's parent: stays");
    assert.deepEqual(slimImages(database, { write: true }), { entries: 0, images: 0, bytes: 0 }, "a second run finds nothing");
    database.close();
});

const plan = (purge: Record<string, number[]> = {}, nextSeq = 500): MaintenancePlan => ({ version: 1, requestedAt: Date.now(), requestedBy: "owner", nextSeq, purge, slim: true });

test("the row steps run in their list's order after the purge, each when its plan asks, with its progress; one that throws stops the cleanup before the compaction, the copy kept", async (t) => {
    // PP-587's move of images to files is the next after `slim` (`ROW_STEPS` in db-maintenance.ts); a plan without
    // `media` does not ask for it.
    assert.deepEqual(ROW_STEPS.map((each) => each.stage), ["slim", "media"]);

    const dir = folder(t);
    const database = await schemaThree(dir);
    const gone = conversation(database);

    entry(database, gone, { kind: "pi.user" });
    database.close();

    const ran: string[] = [];
    const steps = ROW_STEPS as RowStep[];
    const after: RowStep = {
        stage: "slim",
        wanted: () => true,
        run: (open, { record, progress }) => {
            ran.push(`after slim: ${String(record.slim?.entries)} slimmed, ${count(open, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", gone)} rows of the purged`);
            progress(1, 2);
            throw new Error("no room for the files");
        },
    };

    steps.push(after);
    t.after(() => steps.splice(steps.indexOf(after), 1));

    const seen: string[] = [];
    const record = runMaintenance(dir, plan({ [gone]: [gone] }), { progress: (step) => seen.push("done" in step ? `${step.stage} ${step.done}/${step.total}` : step.stage), freeBytes: () => 100e9 });

    assert.deepEqual(ran, ["after slim: 0 slimmed, 0 rows of the purged"], "after the purge and the slimming, on the same database");
    assert.deepEqual([...new Set(seen)], ["copy", "purge", "slim 0/0", "slim 1/2"]);
    assert.equal(seen.at(-1), "slim 1/2", "the added step's progress, last");
    assert.equal(record.state, "failed");
    assert.equal(record.error, "no room for the files");
    assert.equal(record.step, "slim");
    assert.equal(record.seconds.compact, undefined, "no compaction");
    assert.ok(existsSync(join(dir, CLEANUP_COPY)), "the copy is there");
    assert.equal(existsSync(join(dir, COMPACT_FILE)), false);

    // A plan that does not ask for a step skips it.
    ran.length = 0;
    after.wanted = () => false;
    rmSync(join(dir, CLEANUP_COPY));
    assert.equal(runMaintenance(dir, { ...plan(), slim: false }, { freeBytes: () => 100e9 }).state, "done");
    assert.deepEqual(ran, []);
});

test("a cleanup: a whole copy first, the purge and the slimming, then the compacted database in the old one's place", async (t) => {
    const dir = folder(t);
    const database = await schemaThree(dir);
    const gone = conversation(database);

    for (let index = 0; index < 50; index++) {
        entry(database, gone, { kind: "pi.user", filler: "x".repeat(20_000) });
    }

    const session = conversation(database);

    entry(database, session, toolCall("c1", "/a.png"));
    const old = entry(database, session, toolResult("c1", [{ type: "image", data: IMAGE.repeat(5), mimeType: "image/png" }]));
    const kept = entry(database, session, { kind: "pi.user" });

    entry(database, session, { kind: "pi.compaction" }, kept);
    database.close();

    const before = statSync(join(dir, DATABASE)).size;
    const stages: string[] = [];
    const record = runMaintenance(dir, plan({ [gone]: [gone] }), { progress: (step) => stages.push(step.stage), freeBytes: () => 100e9 });

    assert.equal(record.state, "done", record.error ?? "");
    assert.deepEqual([...new Set(stages)], ["copy", "purge", "slim", "compact", "check"]);
    assert.deepEqual(record.purge?.purgedKeys, [String(gone)]);
    assert.equal(record.slim?.images, 1);
    assert.ok(record.afterBytes! < before / 2, `smaller on disk: ${before} to ${record.afterBytes}`);
    assert.deepEqual(readLast(dir), record, "the record on disk is the one answered");
    assert.equal(existsSync(join(dir, `${DATABASE}-wal`)), false, "one file, no log beside it");
    assert.equal(existsSync(join(dir, COMPACT_FILE)), false);

    const after = new DatabaseSync(join(dir, DATABASE), { readOnly: true });

    assert.equal((after.prepare("PRAGMA quick_check").get() as { quick_check: string }).quick_check, "ok");
    assert.equal(count(after, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", gone), 0);
    assert.match(String((after.prepare("SELECT record FROM entries WHERE id = ?").get(old) as { record: string }).record), /Image removed/);
    after.close();

    // The copy is the database as it was before: the purged rows, the image.
    const copy = new DatabaseSync(join(dir, CLEANUP_COPY), { readOnly: true });

    assert.equal(count(copy, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", gone), 50);
    assert.doesNotMatch(String((copy.prepare("SELECT record FROM entries WHERE id = ?").get(old) as { record: string }).record), /Image removed/);
    copy.close();

    // Going back: the copy in its place at the next start, the cleaned one set aside; the record no longer marks purges.
    requestRestoreCopy(dir, "owner");
    assert.match(restoreCopyIfRequested(dir) ?? "", /Went back/);
    const restored = new DatabaseSync(join(dir, DATABASE), { readOnly: true });

    assert.equal(count(restored, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", gone), 50);
    restored.close();
    assert.ok(existsSync(join(dir, RESTORE_ASIDE)));
    assert.equal(existsSync(join(dir, CLEANUP_COPY)), false);
    assert.equal(readLast(dir)?.purge, undefined);
    assert.equal(readLast(dir)?.synced, true);
});

test("no room, a database older than the plan, or another schema: nothing changes, and the record says why", async (t) => {
    const dir = folder(t);
    const database = await schemaThree(dir);
    const gone = conversation(database);

    entry(database, gone, { kind: "pi.user" });
    database.close();

    const unchanged = () => {
        const check = new DatabaseSync(join(dir, DATABASE), { readOnly: true });

        try {
            return count(check, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", gone) === 1 && !existsSync(join(dir, CLEANUP_COPY));
        } finally {
            check.close();
        }
    };

    const noRoom = runMaintenance(dir, plan({ [gone]: [gone] }), { freeBytes: () => 1_000_000 });

    assert.equal(noRoom.state, "skipped");
    assert.match(noRoom.error ?? "", /needs .* MB free for its copy and the compacted database, and the phone has 1 MB\. Nothing changed/);
    assert.ok(unchanged());

    const older = runMaintenance(dir, plan({ [gone]: [gone] }, 501), { freeBytes: () => 100e9 });

    assert.equal(older.state, "skipped");
    assert.match(older.error ?? "", /older than the plan/);
    assert.ok(unchanged());

    const raw = new DatabaseSync(join(dir, DATABASE));

    raw.exec("UPDATE durable_schema SET version = 2");
    raw.close();
    assert.match(runMaintenance(dir, plan({ [gone]: [gone] }), { freeBytes: () => 100e9 }).error ?? "", /schema 2/);
    assert.ok(unchanged());
});

test("room for the copy but not for the compaction: the copy and the purge stand, the database stays whole, and it says so", async (t) => {
    const dir = folder(t);
    const database = await schemaThree(dir);
    const gone = conversation(database);

    entry(database, gone, { kind: "pi.user", filler: "x".repeat(50_000) });
    database.close();

    let asked = 0;
    // Enough at first; none once the copy is made.
    const record = runMaintenance(dir, plan({ [gone]: [gone] }), { freeBytes: () => (asked++ === 0 ? 100e9 : 1) });

    assert.equal(record.state, "failed");
    assert.match(record.error ?? "", /compacting needs .* the database stays as it is, cleaned but not smaller on disk/);
    assert.deepEqual(record.purge?.purgedKeys, [String(gone)]);
    assert.ok(existsSync(join(dir, CLEANUP_COPY)));

    const check = new DatabaseSync(join(dir, DATABASE), { readOnly: true });

    assert.equal((check.prepare("PRAGMA quick_check").get() as { quick_check: string }).quick_check, "ok");
    assert.equal(count(check, "SELECT count(*) AS n FROM entries WHERE conversation_id = ?", gone), 0);
    check.close();
});

test("the starting screen says each step of a cleanup, with the slimming's share and each step's own time", () => {
    startupStep({ stage: "cleanup", step: "copy" }, 1_000);
    assert.match(startupText(31_000), /keeping a copy of its data before the cleanup \(30 s so far\)\. You asked for this cleanup/);
    startupStep({ stage: "cleanup", step: "slim", done: 0, total: 200 }, 40_000);
    startupStep({ stage: "cleanup", step: "slim", done: 50, total: 200 }, 50_000);
    assert.match(startupText(52_000), /removing old images from its data \(25%\)/);
    assert.equal(startupNow(52_000)?.seconds, 12, "the slimming's own start, not the copy's");
    startupStep({ stage: "cleanup", step: "compact" }, 60_000);
    assert.equal(startupNow(65_000)?.seconds, 5);
    assert.match(startupText(65_000), /compacting its data \(5 s so far\)/);
    startupStep(undefined);
    assert.equal(startupText(), "pi-phone is starting…");
});

test("a start after a cleanup that stopped says so, keeps its purge to record, and removes its partial files; old copies go after 14 days", async (t) => {
    const dir = folder(t);

    writeLast(dir, {
        version: 1,
        state: "running",
        step: "compact",
        requestedBy: "owner",
        startedAt: 1,
        beforeBytes: 10,
        seconds: {},
        purge: { purgedKeys: ["7"], keptKeys: [], conversations: [7], rows: 3 },
        copy: { file: join(dir, CLEANUP_COPY), bytes: 1 },
        synced: false,
    });
    writeFileSync(join(dir, `${COMPACT_FILE}.partial`), "half");
    writeFileSync(join(dir, CLEANUP_COPY), "copy");

    const said = tidyAtStart(dir, Date.now());

    assert.match(said.join("\n"), /was stopped during its compact/);
    assert.match(said.join("\n"), /Removed pocket\.sqlite\.compact\.partial/);
    assert.equal(existsSync(join(dir, `${COMPACT_FILE}.partial`)), false);
    assert.equal(readLast(dir)?.state, "stopped");
    assert.match(readLast(dir)?.error ?? "", /stopped during the cleanup's compact\. The database is as its last finished step left it; the copy from before it is pocket\.sqlite\.before-cleanup/);
    assert.deepEqual(readLast(dir)?.purge?.purgedKeys, ["7"], "its purge is still recorded at the next sync");
    assert.ok(existsSync(join(dir, CLEANUP_COPY)), "a fresh copy stays");

    assert.match(tidyAtStart(dir, Date.now() + 15 * 24 * 3600 * 1000).join("\n"), /Removed pocket\.sqlite\.before-cleanup \(14 days old\)/);
    assert.equal(existsSync(join(dir, CLEANUP_COPY)), false);
});
