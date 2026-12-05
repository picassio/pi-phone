// PP-587: the maintenance's step that moves the pictures an older pi-phone left in the database out of it (once, at a
// start, after PP-573's slimming): a session on the phone's to the media folder, a session on a machine's to the outbox
// for its machine (with the file it read there), a machine gone from pi-phone's to the phone. The entries name them; the
// model and the route get them back; a second run changes nothing; with too little room it stops before writing.
import { cleanUp, newSession, openApp, owner, root, say, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import { type MaintenanceStep, nextSeq, runMaintenance } from "../src/server/db-maintenance.ts";
import { type MediaMovePlan, moveImagesToFiles } from "../src/server/media-move.ts";
import { MEDIA_FOLDER, OUTBOX_FOLDER } from "../src/server/media-store.ts";
import { imagesIn, type Message, type Part, png, reader } from "./media-fixtures.ts";

after(cleanUp);

type Row = { id: number; conversation_id: number; record: string };

/** An app's database as an older pi-phone wrote it: pictures as base64 in the entries, no files beside it. */
async function oldDatabase(dataDir: string) {
    const requests: Message[][] = [];
    const app = await openApp(scriptedModel(reader(requests)), dataDir);
    const sessions: ConversationId[] = [];

    for (const [index, name] of ["phone", "remote", "gone"].entries()) {
        const id = await newSession(app);

        await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-vision" } });
        writeFileSync(join(work, `${name}.png`), png(30 + index, 20, index * 50));
        await say(app, id, `read ${name}.png`);
        sessions.push(id);
    }

    const upload = join(app.workspace.uploadDirectory(sessions[0]!), "mine.png");

    writeFileSync(upload, png(12, 12, 99));
    await say(app, sessions[0]!, "look", [{ path: upload, name: "mine.png", mime: "image/png", size: readFileSync(upload).length }]);
    await app.close();

    const database = new DatabaseSync(join(dataDir, "pocket.sqlite"));
    let images = 0;

    for (const row of database.prepare("SELECT id, conversation_id, record FROM entries WHERE instr(record, 'pocketMedia') > 0").all() as Row[]) {
        const record = JSON.parse(row.record) as { model: { content: Part[] }[] };

        for (const message of record.model) {
            message.content = message.content.map((part) => {
                if (part.pocketMedia === undefined) {
                    return part;
                }

                images++;
                const file = join(dataDir, MEDIA_FOLDER, part.pocketMedia.sha256.slice(0, 2), `${part.pocketMedia.sha256}.png`);

                return { type: "image", data: readFileSync(file).toString("base64"), mimeType: part.pocketMedia.mimeType };
            });
        }

        database.prepare("UPDATE entries SET record = ? WHERE id = ?").run(JSON.stringify(record), row.id);
    }

    rmSync(join(dataDir, MEDIA_FOLDER), { recursive: true, force: true });

    return { database, sessions, images, requests };
}

const imageRows = (database: DatabaseSync) => (database.prepare(`SELECT count(*) AS n FROM entries WHERE instr(record, '"type":"image"') > 0`).get() as { n: number }).n;

test("pictures left in the database go to the media folder, or the outbox of their machine; a second run changes nothing", async () => {
    const dataDir = join(root, "data");
    const { database, sessions, images, requests } = await oldDatabase(dataDir);
    const [phone, remote, gone] = sessions;

    assert.equal(images, 4, "four pictures as base64, as before PP-587");
    assert.equal(imageRows(database), 4);
    const plan: MediaMovePlan = {
        places: { [String(remote)]: "machine:m1:/home/u/project", [String(gone)]: "machine:m0:/srv/x" },
        machines: { m1: { name: "box", home: "/home/u", windows: false } },
    };
    const seen: number[] = [];
    const result = moveImagesToFiles(database, { dataDir, plan, freeBytes: () => 1e12, batchBytes: 1, progress: (done) => seen.push(done) });

    assert.equal(result.images, 4);
    assert.equal(result.entries, 4);
    assert.equal(result.transactions, 4, "one entry each, with batches of one byte");
    assert.equal(result.phone.files, 3, "the phone's session (a read and the owner's own), and the gone machine's");
    assert.deepEqual(Object.keys(result.machines), ["m1"]);
    assert.equal(imageRows(database), 0, "no image part is left in the entries");
    assert.ok(seen.length >= 2 && seen.at(-1)! >= seen[0]!, "progress went forward");

    // The machine's picture waits in its outbox, with the file it read there for the push to check.
    const ref = (conversation: ConversationId) => {
        const row = database.prepare("SELECT record FROM entries WHERE conversation_id = ? AND instr(record, 'pocketMedia') > 0").get(conversation) as Row;

        return (JSON.parse(row.record) as { model: { content: Part[] }[] }).model[0]!.content.find((part) => part.pocketMedia !== undefined)!.pocketMedia!;
    };
    const there = ref(remote!);

    assert.equal(there.store, "machine");
    assert.equal(there.machine, "m1");
    assert.equal(there.path, "/home/u/project/remote.png");
    const waiting = join(dataDir, OUTBOX_FOLDER, "m1", there.sha256.slice(0, 2), `${there.sha256}.png`);

    assert.ok(existsSync(waiting));
    assert.equal(readFileSync(`${waiting}.path`, "utf8"), "/home/u/project/remote.png");
    assert.equal(ref(gone!).store, "media", "a machine gone from pi-phone: kept on the phone");
    assert.equal(ref(phone!).store, "media");

    // Again: nothing left to move.
    const again = moveImagesToFiles(database, { dataDir, plan, freeBytes: () => 1e12 });

    assert.equal(again.entries, 0);
    assert.equal(again.transactions, 0);
    assert.deepEqual(again.swept, { files: 0, bytes: 0 }, "every file is named, and none is a day old");

    // The sweep: files no entry names go once a day old (a stopped batch's, a purged session's); named ones stay.
    const orphan = join(dataDir, MEDIA_FOLDER, "ab", `${"ab".repeat(32)}.png`);
    const orphanOut = join(dataDir, OUTBOX_FOLDER, "m1", "cd", `${"cd".repeat(32)}.png`);

    for (const file of [orphan, orphanOut]) {
        mkdirSync(join(file, ".."), { recursive: true });
        writeFileSync(file, "left");
    }

    writeFileSync(`${orphanOut}.path`, "/home/u/x.png");
    assert.deepEqual(moveImagesToFiles(database, { dataDir, plan, freeBytes: () => 1e12 }).swept, { files: 0, bytes: 0 }, "not a day old yet");
    const later = moveImagesToFiles(database, { dataDir, plan, freeBytes: () => 1e12, now: Date.now() + 2 * 86_400_000 });

    assert.deepEqual(later.swept, { files: 2, bytes: 8 });
    assert.equal(existsSync(orphan) || existsSync(orphanOut) || existsSync(`${orphanOut}.path`), false);
    assert.ok(existsSync(waiting), "the named picture stays");
    assert.ok(existsSync(`${waiting}.path`));
    database.close();

    // Pi Durable opens the database as it is now: the model gets the phone session's pictures from the media folder.
    const app = await openApp(scriptedModel(reader(requests)), dataDir);

    try {
        await say(app, phone!, "and now?");
        assert.equal(imagesIn(requests.at(-1)!).length, 1, "the read's picture");
        assert.equal(imagesIn(requests.at(-1)!, "user").length, 1, "the owner's own");
        assert.equal(imagesIn(requests.at(-1)!)[0]!.data, png(30, 20, 0).toString("base64"));
    } finally {
        await app.close();
    }
});

test("the cleanup at a start runs it as its row step after the slimming, says its progress, and compacts what it freed", async () => {
    const dataDir = join(root, "data-cleanup");
    const { database, sessions } = await oldDatabase(dataDir);
    const plan = {
        version: 1 as const,
        requestedAt: Date.now(),
        requestedBy: "owner",
        nextSeq: nextSeq(database),
        purge: {},
        slim: true,
        media: { places: { [String(sessions[1])]: "machine:m1:/home/u/project" }, machines: { m1: { name: "box", home: "/home/u", windows: false } } },
    };

    database.close();
    const steps: MaintenanceStep[] = [];
    const record = runMaintenance(dataDir, plan, { progress: (step) => steps.push(step) });

    assert.equal(record.state, "done", record.error ?? "");
    assert.equal(record.media?.images, 4);
    assert.equal(Object.keys(record.media?.machines ?? {}).join(), "m1");
    assert.equal(typeof record.seconds.media, "number");
    const order = [...new Set(steps.map((step) => step.stage))];

    assert.deepEqual(order, ["copy", "purge", "slim", "media", "compact", "check"], "media right after slim, before the compaction");
    assert.ok(steps.some((step) => step.stage === "media" && "total" in step && step.total > 0), "with its progress");
    const after = new DatabaseSync(join(dataDir, "pocket.sqlite"), { readOnly: true });

    assert.equal(imageRows(after), 0);
    after.close();
});

test("with too little room for its next files it stops before writing any: the database stays as it was", async () => {
    const dataDir = join(root, "data-full");
    const { database } = await oldDatabase(dataDir);
    const before = (database.prepare("SELECT group_concat(record) AS all_ FROM entries").get() as { all_: string }).all_;
    const result = moveImagesToFiles(database, { dataDir, plan: { places: {}, machines: {} }, freeBytes: () => 100_000_000 });

    assert.equal(result.entries, 0);
    assert.match(result.stopped ?? "", /has 100 MB free/);
    assert.equal((database.prepare("SELECT group_concat(record) AS all_ FROM entries").get() as { all_: string }).all_, before);
    assert.equal(existsSync(join(dataDir, MEDIA_FOLDER)), false, "no file written");
    database.close();
});
