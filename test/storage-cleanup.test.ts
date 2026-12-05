// Removing archived sessions for good and cleaning up the database (PP-573, from pi-pocket #367 and #396), through the
// app: a removed session leaves the app at once (the list, folder groups, rails, its artifacts, its uploads on the
// phone) while its rows wait in the database; a session a live fork reads, one not archived, or the Wiki capture's
// stays and says why; only the owner removes, and Pi only after the owner's card. The cleanup scheduled for the next
// start purges their rows, slims old images in tools' results without changing what the model reads, compacts, and
// records what it did in `pocket.deleted`; going back to its copy brings the rows back. Deleting an artifact (#365)
// retires all its versions, takes it off the rail, refuses viewers, and its id starts after its last version.
import { type App, cleanUp, context, lastText, modelTexts, newSession, openApp, owner, root, say, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deflateSync, crc32 } from "node:zlib";
import { after, test } from "node:test";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { CLEANUP_COPY, DATABASE, readLast, RESTORE_ASIDE } from "../src/server/db-maintenance.ts";
import { ArtifactBodyDoc, ArtifactsDoc, DeletedDoc, KeptPagesDoc, SessionsDoc, SubagentsDoc } from "../src/server/docs.ts";
import { indexPace, SEARCH_FILE, SEARCH_FOLDER } from "../src/server/session-index.ts";

after(cleanUp);

/** A PNG of noise, `size` pixels square: it does not compress, so its base64 is tens of kilobytes. */
function noise(size: number): Buffer {
    const chunk = (type: string, data: Buffer) => {
        const length = Buffer.alloc(4);
        const sum = Buffer.alloc(4);
        const body = Buffer.concat([Buffer.from(type, "ascii"), data]);

        length.writeUInt32BE(data.length);
        sum.writeUInt32BE(crc32(body));

        return Buffer.concat([length, body, sum]);
    };
    const header = Buffer.alloc(13);

    header.writeUInt32BE(size, 0);
    header.writeUInt32BE(size, 4);
    header[8] = 8;
    header[9] = 2;

    const rows = Array.from({ length: size }, () => Buffer.concat([Buffer.from([0]), randomBytes(size * 3)]));

    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const picture = join(work, "noise.png");

/** "read the picture" reads it; "tool <name> <json>" calls that tool; anything else is answered. */
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("read the picture")) {
        return fauxAssistantMessage([fauxToolCall("read", { path: picture })], { stopReason: "toolUse" });
    }

    const asked = role === "user" ? /^(?:\[from: [^\]]+\] )?tool (\S+) (.*)$/s.exec(text) : null;

    return asked === null ? fauxAssistantMessage([fauxText(`said: ${text.slice(0, 40)}`)]) : fauxAssistantMessage([fauxToolCall(asked[1]!, JSON.parse(asked[2]!))], { stopReason: "toolUse" });
};

function rowsOf(dir: string, conversation: ConversationId): number {
    const database = new DatabaseSync(join(dir, DATABASE), { readOnly: true });

    try {
        return Number((database.prepare("SELECT count(*) AS n FROM entries WHERE conversation_id = ?").get(Number(conversation)) as { n: number }).n);
    } finally {
        database.close();
    }
}

/** An artifact with `versions` versions in a conversation, as the artifact tool writes it. */
async function artifact(app: App, id: ConversationId, name: string, versions: number): Promise<void> {
    await app.harness.commit(async (tx) => {
        const doc = await tx.doc(ArtifactsDoc, id);

        doc.items[name] = { title: name, type: "html", versions: Array.from({ length: versions }, (_, index) => ({ version: index + 1, taskId: 1 as never, size: 9, createdAt: Date.now() })) };

        for (let version = 1; version <= versions; version++) {
            await tx.doc(ArtifactBodyDoc, id, `${name}@${version}`, { content: `<p>${version}</p>` });
        }
    }, context);
}

test("removed for good: out of the app at once, its rows purged at the next start's cleanup with old images slimmed, the model's context unchanged; going back brings them back", async () => {
    const dir = join(root, "cleanup");
    const model = scriptedModel(route);
    let app = await openApp(model, dir);
    const me = owner(app);

    writeFileSync(picture, noise(96));

    try {
        // A session that read an image, then compacted past it: the image is out of the model's context.
        app.settings.applyOverrides({ compaction: { enabled: true, keepRecentTokens: 50 } });
        const kept = await newSession(app);

        await app.commands.configure(kept, me, { model: { provider: "faux", modelId: "faux-vision" } });
        await say(app, kept, "read the picture");
        await say(app, kept, "one");
        await say(app, kept, "two");
        await app.commands.compact(kept, me, undefined);
        await until(async () => (await app.transcripts.allEntries(kept, true)).some((entry) => entry.kind === "compaction"), "the compaction", 20_000);
        const seen = await modelTexts(app, kept);

        assert.ok(!seen.some((text) => text.includes('"type":"image"')), "the image is out of the model's context");

        // An archived session with an upload, an artifact on the owner's rail, in a folder group.
        const gone = await newSession(app);

        await say(app, gone, "hello");
        mkdirSync(join(dir, "uploads", String(gone)), { recursive: true });
        writeFileSync(join(dir, "uploads", String(gone), "notes.txt"), "x".repeat(5000));
        await artifact(app, gone, "chart", 2);
        await app.keptPages.set(me, { conversation: gone, artifact: "chart", kept: true });
        await app.sessionGroups.change(me, { action: "create", name: "Old", sessions: [gone] });
        await app.commands.updateSession(gone, me, { archived: true });

        // An archived session a live fork reads.
        const parent = await newSession(app);

        await say(app, parent, "first");
        await say(app, parent, "second");
        const fork = (await app.commands.forkBefore(parent, me, 1)).id;

        await app.commands.updateSession(parent, me, { archived: true });

        // What a removal would do, before it: sizes, and why one cannot go.
        const plans = await app.sessionRemoval.plan(me);
        const goneplan = plans.find((plan) => plan.id === Number(gone))!;

        assert.equal(goneplan.blocked, undefined);
        assert.equal(goneplan.uploadBytes, 5000);
        assert.ok((goneplan.dbBytes ?? 0) > 0, "its rows' size");
        assert.match(plans.find((plan) => plan.id === Number(parent))!.blocked ?? "", /was forked from it and reads its history/);
        assert.deepEqual(
            [plans.find((plan) => plan.id === Number(parent))!.stays, plans.find((plan) => plan.id === Number(parent))!.forkTitles?.length],
            ["fork", 1],
            "the reason the app says in the person's language",
        );
        assert.equal(plans.some((plan) => plan.id === Number(kept)), false, "only archived sessions are listed");

        const guest = app.config.addUser("Gus", "guest").user;

        await assert.rejects(app.sessionRemoval.remove(guest, [gone]), { status: 403 });

        const outcomes = await app.sessionRemoval.remove(me, [kept, gone, parent]);

        assert.deepEqual(
            outcomes.map((each) => [each.id, each.done, each.why ?? ""]).sort(),
            [
                [Number(kept), false, "Archive it first."],
                [Number(gone), true, ""],
                [Number(parent), false, plans.find((plan) => plan.id === Number(parent))!.blocked],
            ].sort(),
        );
        assert.equal(outcomes.find((each) => each.id === Number(gone))!.freed, 5000);
        assert.equal(app.sessionMeta(gone), undefined, "out of the list");
        assert.equal(existsSync(join(dir, "uploads", String(gone))), false, "its uploads on the phone");
        assert.equal((await app.harness.snapshot(KeptPagesDoc, context))?.users[me.id]?.length ?? 0, 0, "off the rail");
        assert.equal((await app.sessionGroups.list(me)).members[String(gone)], undefined, "out of its group");
        assert.deepEqual((await app.harness.snapshot(ArtifactsDoc, gone, context))?.items, {}, "its artifacts retired");
        assert.equal(await app.harness.snapshot(ArtifactBodyDoc, gone, "chart@1", context), undefined);
        const record = (await app.harness.snapshot(DeletedDoc, context))?.items[String(gone)];

        assert.ok(record?.done !== undefined && record.purged === undefined, "removed, its rows not purged yet");
        assert.ok(rowsOf(dir, gone) > 0, "its rows wait for the cleanup");
        assert.ok(app.sessionMeta(fork) !== undefined && app.sessionMeta(parent) !== undefined);

        // The cleanup at the next start.
        const scheduled = await app.storageCleanup.schedule(me, { slim: true });

        assert.deepEqual(scheduled.scheduled && [scheduled.scheduled.sessions, scheduled.scheduled.slim], [1, true]);
        await assert.rejects(app.storageCleanup.schedule(guest, { slim: true }), { status: 403 });
        await app.close();
        app = await openApp(model, dir);

        const last = readLast(dir)!;

        assert.equal(last.state, "done", last.error ?? "");
        assert.deepEqual(last.purge?.purgedKeys, [String(gone)]);
        assert.ok((last.slim?.images ?? 0) >= 1, "the image slimmed");
        assert.ok(last.synced, "recorded in pocket.deleted");
        assert.ok((await app.harness.snapshot(DeletedDoc, context))?.items[String(gone)]?.purged !== undefined);
        assert.equal(rowsOf(dir, gone), 0, "its rows are gone");
        assert.ok(rowsOf(dir, parent) > 0, "the fork's parent keeps its rows");
        assert.ok(existsSync(join(dir, CLEANUP_COPY)), "the copy from before it");
        assert.deepEqual(await modelTexts(app, kept), seen, "what the model reads is as it was");
        assert.ok(
            (await app.transcripts.allEntries(kept, true)).some((entry) => JSON.stringify(entry).includes("Image removed to free space on the phone")),
            "the transcript says where the image was",
        );
        await say(app, kept, "still here");
        assert.match((await modelTexts(app, kept)).at(-1) ?? "", /said: .*still here/);

        // Going back to the copy, at the next start: the rows are there again.
        await app.storageCleanup.restoreCopy(me, true);
        await app.close();
        app = await openApp(model, dir);
        assert.ok(rowsOf(dir, gone) > 0, "the copy has its rows");
        assert.ok(existsSync(join(dir, RESTORE_ASIDE)), "the cleaned database set aside");
        assert.equal((await app.harness.snapshot(DeletedDoc, context))?.items[String(gone)]?.purged, undefined);
        assert.equal(app.sessionMeta(gone), undefined, "still removed from the app");
    } finally {
        await app.close();
    }
});

test("removed for good: session_search finds it and its subagents no more, at once; the build's pass after the cleanup takes out a purged one the removal missed; going back to the copy builds the index again", async () => {
    const dir = join(root, "search");
    const model = scriptedModel(route);
    // The build runs only when the test drains it: no batch comes between a step and what it checks.
    Object.assign(indexPace, { startMs: 600_000, idleGapMs: 600_000, busyGapMs: 600_000 });
    let app = await openApp(model, dir);
    const me = owner(app);
    const search = () => app.sessionSearch;
    const found = (query: string) => search().search(reader, { query });
    const reader = await newSession(app);

    try {
        await say(app, reader, "hello");
        const stays = await newSession(app);

        await say(app, stays, "The walrus inventory stays.");

        // An archived session with a subagent.
        const gone = await newSession(app);

        await say(app, gone, "The pangolin ledger.");
        await say(app, gone, `tool subagent ${JSON.stringify({ action: "spawn", name: "counter", message: "Count the okapi herd." })}`);
        await until(async () => {
            const agent = (await app.harness.snapshot(SubagentsDoc, gone, context))?.agents.counter;

            return agent?.answeredAt !== undefined && !app.isBusy(agent.conversationId) && !app.isBusy(gone);
        }, "the subagent's answer", 20_000);
        await app.harness.waitForIdle(context);
        const child = Number((await app.harness.snapshot(SubagentsDoc, gone, context))!.agents.counter!.conversationId);

        await app.commands.updateSession(gone, me, { archived: true });

        // One whose removal the index misses (it could not open, say).
        const missed = await newSession(app);

        await say(app, missed, "The tapir notes.");
        await app.commands.updateSession(missed, me, { archived: true });

        await search().indexer.drain();
        assert.match(await found("pangolin"), /The pangolin ledger/);
        assert.match(await found("okapi"), new RegExp(`subagent “counter” #${child}`));
        assert.match(await found("tapir"), /The tapir notes/);

        // Removed: out of the index in the same call, its subagent too, before any pass of the build.
        assert.deepEqual((await app.sessionRemoval.remove(me, [gone])).map((each) => each.done), [true]);
        assert.equal(search().indexer.index.rowsOf(Number(gone)).length, 0);
        assert.equal(search().indexer.index.rowsOf(child).length, 0, "its subagent's rows");
        assert.match(await found("pangolin"), /^Nothing found/);
        assert.match(await found("okapi"), /^Nothing found/);

        // Through Pi's tool too: it finds only the words of its own call, in the session that asks.
        await say(app, reader, `tool session_search ${JSON.stringify({ query: "pangolin ledger" })}`);
        const told = (await modelTexts(app, reader)).slice(-2, -1).join("\n");

        assert.match(told, /<session-transcript>/, told);
        assert.doesNotMatch(told, /The pangolin ledger/, told);
        assert.doesNotMatch(told, new RegExp(`#${String(gone)} `), told);

        // The index misses this one: its rows stay until a pass of the build.
        const forget = search().forgetSessions;

        search().forgetSessions = () => {
            throw new Error("The session index is not open.");
        };

        try {
            assert.deepEqual((await app.sessionRemoval.remove(me, [missed])).map((each) => each.done), [true], "a removal goes on without the index");
        } finally {
            search().forgetSessions = forget;
        }

        assert.ok(search().indexer.index.rowsOf(Number(missed)).length > 0, "its rows are still in the index");

        // The cleanup at the next start purges both; the build's first pass takes out what the index still had.
        await app.storageCleanup.schedule(me, { slim: true });
        await app.close();
        app = await openApp(model, dir);
        assert.equal(readLast(dir)?.state, "done", readLast(dir)?.error ?? "");
        assert.deepEqual(readLast(dir)?.purge?.purgedKeys.sort(), [String(gone), String(missed)].sort());
        assert.equal(rowsOf(dir, missed), 0, "its rows are purged from the database");
        assert.ok(search().indexer.index.rowsOf(Number(missed)).length > 0, "the index kept them across the start");
        await search().indexer.drain();
        assert.equal(search().indexer.index.rowsOf(Number(missed)).length, 0, "the build's pass took them out");
        assert.match(await found("tapir"), /^Nothing found/);
        assert.doesNotMatch(await found("pangolin"), /The pangolin ledger|subagent/, "only the search's own call above");
        assert.match(await found("okapi"), /^Nothing found/);
        assert.match(await found("walrus"), /The walrus inventory stays/, "the rest of the index is as it was");

        // Going back to the copy: the index is made again from it, since new entries would take ids it already read.
        await app.storageCleanup.restoreCopy(me, true);
        await app.close();
        app = await openApp(model, dir);
        assert.ok(existsSync(join(dir, SEARCH_FOLDER, SEARCH_FILE)));
        assert.equal(search().indexer.index.rowsOf(Number(stays)).length, 0, "a new index, not built yet");
        await search().indexer.drain();
        assert.match(await found("walrus"), /The walrus inventory stays/);
        assert.match(await found("tapir"), /^Nothing found/, "removed sessions stay out: the copy has them in pocket.deleted");
    } finally {
        await app.close();
    }
});

test("Pi removes a session only after the owner's card, which only the owner can allow; no keeps it; the Wiki capture session and Pi's own stay", async () => {
    const app = await openApp(scriptedModel(route), join(root, "remove-tool"));
    const me = owner(app);

    try {
        const here = await newSession(app);
        const old = await newSession(app);

        await say(app, old, "hello");
        await app.commands.updateSession(old, me, { archived: true });
        const tool = async (name: string, args: unknown) => {
            const { submissionId } = await app.commands.submit(here, me, { text: `tool ${name} ${JSON.stringify(args)}`, requestId: crypto.randomUUID() });

            return (await app.harness.submission(submissionId, context))!.wait(context);
        };
        const ask = () => tool("session_remove", { sessions: [Number(old)], reason: "tidy up" });
        const refused = ask();

        await until(() => app.approvals.forConversation(here).length > 0, "the card", 10_000);
        const card = app.approvals.forConversation(here)[0]!;

        assert.match(card.subject, /Remove for good, with their artifacts and the files uploaded to them on this phone .*#\d+ \u201cNew session\u201d|Remove for good/);
        const viewer = app.config.addUser("Vee", "viewer").user;
        const guest = app.config.addUser("Gil", "guest").user;

        assert.match(app.cannotAllow(guest, card) ?? "", /Only the owner removes sessions for good/);
        assert.match(app.cannotAllow(viewer, card) ?? "", /view/);
        await app.answerApproval(card.id, false, me);
        await refused;
        assert.ok(app.sessionMeta(old) !== undefined, "no: it stays");

        const allowed = ask();

        await until(() => app.approvals.forConversation(here).length > 0, "the second card", 10_000);
        await app.answerApproval(app.approvals.forConversation(here)[0]!.id, true, me);
        await allowed;
        assert.equal(app.sessionMeta(old), undefined, "yes: removed");

        // Pi's own session, one not archived, the Wiki capture session: refused before any card.
        const capture = await newSession(app);

        await app.harness.commit(async (tx) => {
            const meta = (await tx.doc(SessionsDoc)).items[String(capture)]!;

            meta.wikiCapture = true;
            meta.archived = true;
        }, context);
        const plans = await app.sessionRemoval.plan(me, [Number(capture)]);

        assert.match(plans[0]!.blocked ?? "", /Wiki capture session/);
        await tool("session_remove", { sessions: [Number(capture)], reason: "x" });
        assert.equal(app.approvals.forConversation(here).length, 0, "no card for what cannot go");
        assert.ok(app.sessionMeta(capture) !== undefined);
        await assert.rejects(app.sessionControl.removalPlan(here, [Number(here)]), /That is this session/);
    } finally {
        await app.close();
    }
});

test("deleting an artifact: all its versions and its place on the rail go, viewers cannot, and its id starts after its last version", async () => {
    const app = await openApp(scriptedModel(route), join(root, "artifact-delete"));
    const me = owner(app);

    try {
        const id = await newSession(app);

        await artifact(app, id, "plan", 3);
        await artifact(app, id, "other", 1);
        await app.keptPages.set(me, { conversation: id, artifact: "plan", kept: true });

        const viewer = app.config.addUser("Vee", "viewer").user;

        await assert.rejects(app.commands.deleteArtifact(id, viewer, "plan"), { status: 403 });
        await assert.rejects(app.commands.deleteArtifact(id, me, "nope"), { status: 404 });
        assert.deepEqual(await app.commands.deleteArtifact(id, me, "plan"), { versions: 3, title: "plan" });

        const index = await app.harness.snapshot(ArtifactsDoc, id, context);

        assert.deepEqual(Object.keys(index?.items ?? {}), ["other"]);
        assert.deepEqual(index?.ended, { plan: 3 });

        for (const version of [1, 2, 3]) {
            assert.equal(await app.harness.snapshot(ArtifactBodyDoc, id, `plan@${version}`, context), undefined, `version ${version}`);
        }

        assert.equal((await app.harness.snapshot(KeptPagesDoc, context))?.users[me.id]?.length ?? 0, 0, "off the rail");

        // Its revisions left the database with it (current-only documents).
        const database = new DatabaseSync(join(root, "artifact-delete", DATABASE), { readOnly: true });

        try {
            const left = (database.prepare("SELECT count(*) AS n FROM documents d JOIN document_revisions r ON r.document_id = d.id WHERE d.kind = 'pocket.artifact-body' AND d.key_value LIKE 'plan@%'").get() as { n: number }).n;

            assert.equal(left, 0);
        } finally {
            database.close();
        }

        // The artifact tool publishes the same id again as version 4: a number never names two pages.
        await say(app, id, `tool artifact ${JSON.stringify({ id: "plan", title: "Plan again", content: "<p>new</p>" })}`);
        assert.deepEqual((await app.harness.snapshot(ArtifactsDoc, id, context))?.items.plan?.versions.map((each) => each.version), [4]);
    } finally {
        await app.close();
    }
});
