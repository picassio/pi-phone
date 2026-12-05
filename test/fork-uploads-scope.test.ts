// What someone invited to a fork reaches of the uploads it inherited (PP-577 S5; pi-pocket 3c74dadb by Tanner
// Middleton binds a fork's files to the messages it inherited). pi-phone keeps uploads in each session's own folder
// and names each with random bits that show only in its message, so a fork's guest may load a file attached to a
// message the fork inherited; but the folder of a session it came from is not theirs to list, nor anything in it
// that is not a file at its top, so the uploads made there after the fork stay out of their reach. And a session whose
// folder holds the app's uploads (a home folder) gives its guest no other session's.
import { type App, cleanUp, context, newSession, openApp, owner, say, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";

let app: App;

before(async () => {
    app = await openApp(scriptedModel());
});

after(async () => {
    await app?.close();
    cleanUp();
});

/** The newest of Pi's answers in `id`, to fork from. */
async function lastAnswer(id: ConversationId): Promise<number> {
    const page = await (await app.harness.conversation(id, context))!.entries({}, 64, undefined, context);

    return Number(page.items.find((entry) => entry.kind === "pi.assistant")!.id);
}

test("a fork's guest loads an inherited upload, but cannot list the folder it came from or reach past its files", async () => {
    const source = await newSession(app);
    const sourceUploads = app.workspace.uploadDirectory(source);
    const inherited = join(sourceUploads, "lzx1-1a2b3c4d-plan.txt");

    writeFileSync(inherited, "the plan");
    await say(app, source, "here is the plan", [{ path: inherited, name: "plan.txt", mime: "text/plain", size: 8 }]);
    const { id: fork } = await app.commands.fork(source, owner(app), { entryId: await lastAnswer(source) });

    // Later, in the session the fork came from: an upload the fork's messages never name, and a folder.
    const later = join(sourceUploads, "lzx9-9f8e7d6c-salaries.txt");

    writeFileSync(later, "not for the fork");
    mkdirSync(join(sourceUploads, "nested"), { recursive: true });
    writeFileSync(join(sourceUploads, "nested", "deep.txt"), "deeper");

    const guest = app.config.addUser("Fork guest", "guest", [String(fork)]).user;

    // The file its inherited message carries: theirs to see.
    assert.equal((await app.workspace.viewFile(fork, guest, inherited)).kind, "text");
    assert.equal(app.workspace.conversationFile(guest, fork, inherited), inherited);
    assert.equal((await app.workspace.downloadFile(fork, guest, inherited)).data.toString(), "the plan");

    // The folder it came from: no listing, which would name the later upload.
    await assert.rejects(app.workspace.viewFile(fork, guest, sourceUploads), /is not there/);
    assert.throws(() => app.workspace.conversationFile(guest, fork, sourceUploads), /not found/);
    // Nor a folder in it, or what is in that.
    await assert.rejects(app.workspace.viewFile(fork, guest, join(sourceUploads, "nested")), /is not there/);
    await assert.rejects(app.workspace.viewFile(fork, guest, join(sourceUploads, "nested", "deep.txt")), /is not there/);

    // The owner, and the source's own guest, still list it.
    assert.equal((await app.workspace.viewFile(fork, owner(app), sourceUploads)).kind, "folder");
    const sourceGuest = app.config.addUser("Source guest", "guest", [String(source)]).user;

    assert.equal((await app.workspace.viewFile(source, sourceGuest, sourceUploads)).kind, "folder");

    // The fork's own uploads folder stays its guest's to list: everything in it came with the fork's messages.
    const own = app.workspace.uploadDirectory(fork);

    writeFileSync(join(own, "lzy1-0a0b0c0d-mine.txt"), "mine");
    assert.equal((await app.workspace.viewFile(fork, guest, own)).kind, "folder");
});

test("a session whose folder holds the app's data gives its guest no other session's uploads", async () => {
    const other = await newSession(app);
    const theirs = join(app.workspace.uploadDirectory(other), "lzz1-55556666-contract.pdf");

    writeFileSync(theirs, "%PDF other session");
    // A session in the folder above the app's data: a home folder, as on the phone.
    const home = dirname(app.dataDir);
    const id = await newSession(app, home);

    writeFileSync(join(home, "notes.txt"), "in the session's folder");
    const guest = app.config.addUser("Home guest", "guest", [String(id)]).user;

    assert.equal((await app.workspace.viewFile(id, guest, join(home, "notes.txt"))).kind, "text");
    await assert.rejects(app.workspace.viewFile(id, guest, theirs), /is not there/);
    await assert.rejects(app.workspace.viewFile(id, guest, join(app.dataDir, "uploads")), /is not there/);
    await assert.rejects(app.workspace.viewFile(id, guest, app.workspace.uploadDirectory(other)), /is not there/);
    // Its own uploads stay its own.
    const mine = join(app.workspace.uploadDirectory(id), "lzz2-77778888-mine.txt");

    writeFileSync(mine, "mine");
    assert.equal((await app.workspace.viewFile(id, guest, mine)).kind, "text");
    assert.equal((await app.workspace.viewFile(id, owner(app), theirs)).kind !== undefined, true);
});

test("a link in the source's uploads to its folder lists nothing for a fork's guest", async () => {
    const source = await newSession(app);
    const sourceUploads = app.workspace.uploadDirectory(source);

    await say(app, source, "hello");
    const { id: fork } = await app.commands.fork(source, owner(app), { entryId: await lastAnswer(source) });

    writeFileSync(join(sourceUploads, "lzx9-11112222-later.txt"), "later");
    // A link at the top of the folder that leads back to the folder itself.
    symlinkSync(sourceUploads, join(sourceUploads, "lzx2-33334444-loop"));
    const guest = app.config.addUser("Link guest", "guest", [String(fork)]).user;

    await assert.rejects(app.workspace.viewFile(fork, guest, join(sourceUploads, "lzx2-33334444-loop")), /is not there/);
});
