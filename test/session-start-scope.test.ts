// Sessions Pi or a drop-in starts for a person, and the folder they start in (PP-483; pi-pocket 9f892caa and 24d91712 by
// Tanner Middleton): a start with no folder takes the app's default folder, never the folder of the session it starts
// from, so a guest inherits no place they could not choose; someone invited to one session starts none, wherever their
// session is (a machine's folder included); and stop and archive reach no session the person cannot see.
import { type App, cleanUp, context, openApp, owner, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { User } from "../src/server/config.ts";

let app: App;

before(async () => {
    app = await openApp(scriptedModel());
});

after(async () => {
    await app?.close();
    cleanUp();
});

/** A session of the owner's in `cwd`, with one message from `from`: the person Pi works for there. */
async function sessionBy(from: User, cwd = work): Promise<ConversationId> {
    const { id } = await app.commands.createSession(owner(app), { cwd });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });

    const { submissionId } = await app.commands.submit(id, from, { text: "hello", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    return id;
}

test("a start with no folder takes the app's default folder, not the folder of the session it starts from", async () => {
    const inherited = join(work, "the-owners-project");

    mkdirSync(inherited, { recursive: true });

    const { user: guest } = app.config.addUser("All sessions", "guest");
    const source = await sessionBy(guest, inherited);

    assert.equal(app.attribution.requesterOf(source), guest.id, "Pi works for the guest there");

    const { session } = await app.extensionSessions.start(source, {}, crypto.randomUUID());

    assert.equal(app.cwdOf(session), app.defaultCwd);
    assert.notEqual(app.cwdOf(session), inherited);
});

test("someone invited to one session starts no session, from Pi or a drop-in, wherever their session is", async () => {
    const { id: shared } = await app.commands.createSession(owner(app), { cwd: work });
    const { user: guest } = app.config.addUser("One session", "guest", [String(shared)]);

    await app.commands.configure(shared, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });

    const { submissionId } = await app.commands.submit(shared, guest, { text: "start one", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    // Every session, as the owner's own session lists them.
    const ownerView = await sessionBy(owner(app));
    const count = () => app.sessionControl.list(ownerView).length;
    const before = count();

    // Pi's session_start, in a machine's folder or its own: refused before any place is looked at.
    await assert.rejects(app.sessionControl.startLinked(shared, { cwd: "machine:m1:/srv/owners-app", message: "x", key: crypto.randomUUID() }), /invited to one session/);
    await assert.rejects(app.sessionControl.startLinked(shared, { cwd: work, message: "x", key: crypto.randomUUID() }), /invited to one session/);
    // A drop-in's host.sessions.start with no folder: the same.
    await assert.rejects(app.extensionSessions.start(shared, {}, crypto.randomUUID()), /invited to one session/);
    assert.equal(count(), before, "nothing was made");
});

test("stop and archive reach no session the person Pi works for cannot see", async () => {
    const other = await sessionBy(owner(app));
    const { id: shared } = await app.commands.createSession(owner(app), { cwd: work });
    const { user: guest } = app.config.addUser("Shared one", "guest", [String(shared)]);

    await app.commands.configure(shared, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });

    const { submissionId } = await app.commands.submit(shared, guest, { text: "stop the other", requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    await assert.rejects(app.sessionControl.stop(shared, Number(other)), /not shared with you/);
    await assert.rejects(app.sessionControl.update(shared, Number(other), { archived: true }), /not shared with you/);
    await assert.rejects(app.sessionControl.read(shared, Number(other)), /not shared with you/);
    assert.notEqual(app.sessionMeta(other)?.archived, true);
});

