// "Remove this copy now" in Menu › Storage (PP-592): the copy from before a cleanup, or from before a Pi upgrade, goes
// before its 14 days, with SQLite's files beside it, through the owner's route (with the X-Pocket header) and Pi's
// app_action storage.removeCopy after the owner's card. A guest is refused; the database itself is no copy; the cleanup's
// copy stays while it is to go back in at the next start, and every copy while a cleanup runs.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { createHandler } from "../src/server/http.ts";
import { CLEANUP_COPY, DATABASE, readLast, writeLast } from "../src/server/db-maintenance.ts";
import { SAFETY_COPY } from "../src/server/storage-upgrade.ts";

/** "tool <name> <json>" calls that tool; anything else is answered. */
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);
    const asked = role === "user" ? /^(?:\[from: [^\]]+\] )?tool (\S+) (.*)$/s.exec(text) : null;

    return asked === null ? fauxAssistantMessage([fauxText(role === "toolResult" ? `told: ${text}` : "ok")]) : fauxAssistantMessage([fauxToolCall(asked[1]!, JSON.parse(asked[2]!))], { stopReason: "toolUse" });
};
const dir = join(root, "remove-copy");
let app: App;
let server: Server;
let base = "";

before(async () => {
    app = await openApp(scriptedModel(route), dir);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
    await new Promise((resolve) => server?.close(resolve));
    await app?.close();
    cleanUp();
});

/** A copy of `bytes`, with a log and a shared-memory file when `sidecars`. */
function copyOf(name: string, bytes: number, sidecars = false): void {
    writeFileSync(join(dir, name), Buffer.alloc(bytes));

    if (sidecars) {
        writeFileSync(join(dir, `${name}-wal`), Buffer.alloc(1000));
        writeFileSync(join(dir, `${name}-shm`), Buffer.alloc(500));
    }
}

function removeCopy(copy: string, token = app.config.ownerToken, pocket = true): Promise<Response> {
    return fetch(`${base}/api/storage/remove-copy`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(pocket ? { "x-pocket": "1" } : {}) },
        body: JSON.stringify({ copy }),
    });
}

test("the route removes the cleanup's copy with its -wal and -shm, then an upgrade's; the sheet's status follows; a guest, a request without X-Pocket and the database itself are refused", async () => {
    copyOf(CLEANUP_COPY, 3000, true);
    copyOf(SAFETY_COPY, 2000);
    const status = await app.storageCleanup.status(owner(app));

    assert.equal(status.copy?.bytes, 4500, "the copy and SQLite's files beside it");
    assert.deepEqual(status.upgradeCopies.map((each) => [each.name, each.bytes]), [[SAFETY_COPY, 2000]]);

    const guest = app.config.addUser("Gus", "guest").token;

    assert.equal((await removeCopy(CLEANUP_COPY, guest)).status, 403);
    assert.equal((await removeCopy(CLEANUP_COPY, app.config.ownerToken, false)).status, 403, "no X-Pocket header");
    assert.equal((await removeCopy(DATABASE)).status, 400, "the database is no copy");
    assert.equal((await removeCopy("../outside")).status, 400);
    assert.ok(existsSync(join(dir, CLEANUP_COPY)) && existsSync(join(dir, DATABASE)));

    const removed = await removeCopy(CLEANUP_COPY);
    const after = (await removed.json()) as { copy?: unknown; freed: { name: string; bytes: number }; removed: { waiting: number }; upgradeCopies: unknown[] };

    assert.equal(removed.status, 200);
    assert.deepEqual(after.freed, { name: CLEANUP_COPY, bytes: 4500 });
    assert.equal(after.removed.waiting, 0, "the rest of the status as it was");
    assert.equal(after.copy, undefined, "the sheet no longer shows it");
    assert.equal(after.upgradeCopies.length, 1);

    for (const file of [CLEANUP_COPY, `${CLEANUP_COPY}-wal`, `${CLEANUP_COPY}-shm`]) {
        assert.equal(existsSync(join(dir, file)), false, file);
    }

    assert.ok(existsSync(join(dir, DATABASE)), "the database stays");
    assert.equal((await removeCopy(CLEANUP_COPY)).status, 404, "gone already");

    const upgrade = (await (await removeCopy(SAFETY_COPY)).json()) as { freed: { bytes: number }; upgradeCopies: unknown[] };

    assert.equal(upgrade.freed.bytes, 2000);
    assert.deepEqual(upgrade.upgradeCopies, []);
    assert.equal(existsSync(join(dir, SAFETY_COPY)), false);
});

test("refused while the cleanup's copy is to go back in at the next start, and while a cleanup runs", async () => {
    const me = owner(app);

    copyOf(CLEANUP_COPY, 3000);
    copyOf(SAFETY_COPY, 2000);
    await app.storageCleanup.restoreCopy(me, true);
    const refused = await removeCopy(CLEANUP_COPY);

    assert.equal(refused.status, 409);
    assert.match(((await refused.json()) as { error: string }).error, /goes back in at the next start/);
    assert.ok(existsSync(join(dir, CLEANUP_COPY)));
    assert.equal((await app.storageCleanup.status(me)).copy?.restoring, true, "still going back in");
    await app.storageCleanup.restoreCopy(me, false);

    const last = readLast(dir);

    writeLast(dir, { version: 1, state: "running", requestedBy: me.id, startedAt: Date.now(), beforeBytes: 0, seconds: {}, synced: true });

    try {
        assert.equal((await removeCopy(CLEANUP_COPY)).status, 409);
        assert.equal((await removeCopy(SAFETY_COPY)).status, 409);
        assert.ok(existsSync(join(dir, CLEANUP_COPY)) && existsSync(join(dir, SAFETY_COPY)));
    } finally {
        if (last === undefined) {
            writeLast(dir, { version: 1, state: "done", requestedBy: me.id, startedAt: Date.now(), beforeBytes: 0, seconds: {}, synced: true });
        } else {
            writeLast(dir, last);
        }
    }

    assert.equal((await removeCopy(CLEANUP_COPY)).status, 200);
    assert.equal((await removeCopy(SAFETY_COPY)).status, 200);
});

test("Pi removes a copy with app_action storage.removeCopy only after the owner's card, which names the copy and its size", async () => {
    const id = await newSession(app);
    const me = owner(app);
    const ask = async (answer: boolean): Promise<{ subject: string; said: string }> => {
        const args = { id: "storage.removeCopy", args: { copy: CLEANUP_COPY }, reason: "Free the room now" };
        const { submissionId } = await app.commands.submit(id, me, { text: `tool app_action ${JSON.stringify(args)}`, requestId: crypto.randomUUID() });

        await until(() => app.approvals.forConversation(id).length > 0, "the card");
        const card = app.approvals.forConversation(id)[0]!;

        await app.answerApproval(card.id, answer, me);
        await (await app.harness.submission(submissionId, context))!.wait(context);
        await app.harness.waitForIdle(context);

        return { subject: card.subject, said: (await modelTexts(app, id)).at(-1)! };
    };

    copyOf(CLEANUP_COPY, 3 * 1024 ** 2, true);

    const no = await ask(false);

    assert.match(no.subject, /Remove the database copy pocket\.sqlite\.before-cleanup \(3 MB\) now: there is no going back to it after/);
    assert.ok(existsSync(join(dir, CLEANUP_COPY)), "no: it stays");

    const yes = await ask(true);

    assert.match(yes.said, /Removed pocket\.sqlite\.before-cleanup: 3 MB freed/);
    assert.equal(existsSync(join(dir, CLEANUP_COPY)), false);
    assert.equal(existsSync(join(dir, `${CLEANUP_COPY}-wal`)), false);
});
