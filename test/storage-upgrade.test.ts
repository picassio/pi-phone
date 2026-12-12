// The safety copy before Pi Durable's one-way storage upgrades (PP-134 for Pi 1.4, PP-562 for Pi 1.8, PP-645 for Pi
// 1.10): made and checked before the storage opens, never made over a database that is already upgraded or has no Pi
// Durable tables, removed after 14 days (an earlier upgrade's copy too), and a start that cannot make a good one leaves
// the database as it was. A long copy tells each step (the server's "starting" answer shows it), and the app logs the
// upgrade and its time. Pi 1.10 keeps schema 3 and moves each `pi.live` to version 4 as it writes it: a database whose
// `pi.live` documents are all older gets the copy too.
import { cleanUp, newSession, openApp, root, say, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, type TestContext, test } from "node:test";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { SQLITE_MIGRATIONS, applySqliteMigrations } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteDatabase, openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import {
    DATABASE,
    EARLIER_COPIES,
    LIVE_VERSION,
    newestLiveVersion,
    pendingUpgrade,
    SAFETY_COPY,
    type SafetyCopyStep,
    safetyCopyBeforeUpgrade,
    UPGRADE_PI,
    UPGRADED_SCHEMA,
    upgradeDatabase,
    upgradePending,
} from "../src/server/storage-upgrade.ts";
import { startupNow, startupStep, startupText } from "../src/server/startup-step.ts";

after(cleanUp);

function folder(t: TestContext): string {
    const dir = mkdtempSync(join(tmpdir(), "pi-phone-upgrade-test-"));

    t.after(() => rmSync(dir, { recursive: true, force: true }));

    return dir;
}

/**
 * A database as Pi Durable 1.5 to 1.7 left it: schema 2, with a row of pi-phone's own to find in the copy, and a task
 * whose kind is stored as a JSON string literal, as those versions stored indexed strings.
 */
async function schemaTwo(dir: string): Promise<string> {
    const file = join(dir, DATABASE);
    const database = await openNodeSqliteDatabase(file);

    try {
        await applySqliteMigrations(database, SQLITE_MIGRATIONS.slice(0, 2));
    } finally {
        await database.close();
    }

    const raw = new DatabaseSync(file);

    // 12 MB of it: about 3,000 pages, so the copy takes several steps of 2,048.
    raw.exec("CREATE TABLE test_kept (name TEXT PRIMARY KEY, key TEXT, filler BLOB); INSERT INTO test_kept VALUES ('k1', 'kept', zeroblob(12000000))");
    raw.exec(`INSERT INTO tasks (id, conversation_id, kind, status, abort_requested, background, record) VALUES (999999, 1, '"pi.tool"', 'terminal', 0, 0, '{}')`);
    raw.close();

    return file;
}

function versionOf(file: string): number | undefined {
    const database = new DatabaseSync(file, { readOnly: true });

    try {
        return (database.prepare("SELECT version FROM durable_schema").get() as { version: number } | undefined)?.version;
    } finally {
        database.close();
    }
}

function kindOf(file: string): string {
    const database = new DatabaseSync(file, { readOnly: true });

    try {
        return (database.prepare("SELECT kind FROM tasks WHERE id = 999999").get() as { kind: string }).kind;
    } finally {
        database.close();
    }
}

test("Pi 1.10 keeps schema 3 and stores pi.live at version 4: the copy is named for it, and 1.8's copy is an earlier one", () => {
    assert.equal(UPGRADED_SCHEMA, 3);
    assert.equal(LIVE_VERSION, 4);
    assert.equal(UPGRADE_PI, "1.10");
    assert.equal(SAFETY_COPY, "pocket.sqlite.before-pi-1.10");
    assert.deepEqual(EARLIER_COPIES, ["pocket.sqlite.before-pi-1.8", "pocket.sqlite.before-pi-1.4"]);
});

/** Every `pi.live` revision of the database at `version`, as an older Pi Durable left them (or a newer one). */
function setLiveVersion(file: string, version: number): number {
    const raw = new DatabaseSync(file);

    try {
        return Number(
            raw.prepare("UPDATE document_revisions SET version = ? WHERE document_id IN (SELECT id FROM documents WHERE kind = 'pi.live')").run(version)
                .changes,
        );
    } finally {
        raw.close();
    }
}

/** A schema 3 database (as Pi 1.8 leaves it) with one `pi.live` document at `version`. */
async function schemaThree(dir: string, version: number): Promise<string> {
    const file = await schemaTwo(dir);

    await openNodeSqliteStorage(file).then((storage) => storage.close(BACKGROUND_CONTEXT));
    const raw = new DatabaseSync(file);

    raw.exec(`INSERT INTO documents (id, kind, family, key_value, scope_kind, owner_id, created_at, record)
        VALUES (77, 'pi.live', 0, '', 'conversation', 1, 0, '{}')`);
    raw.prepare("INSERT INTO document_revisions (document_id, seq, kind, version, content) VALUES (77, 1, 'base', ?, '{}')").run(version);
    raw.close();

    return file;
}

test("a schema 3 database whose pi.live documents are all at version 3 gets the copy before Pi 1.10 writes them; one at 4 does not", async (t) => {
    const dir = folder(t);
    const file = await schemaThree(dir, 3);

    assert.equal(versionOf(file), 3);
    assert.equal(newestLiveVersion(file), 3);
    assert.deepEqual(pendingUpgrade(dir), { schema: false, live: true });
    // Not the schema's: the storage has nothing to do as it opens.
    assert.equal(upgradePending(dir), false);
    const made = await safetyCopyBeforeUpgrade(dir);

    assert.equal(made.made, true);
    assert.equal(versionOf(join(dir, SAFETY_COPY)), 3);
    assert.equal(newestLiveVersion(join(dir, SAFETY_COPY)), 3);
    // A start before any session wrote: the copy is still from before the upgrade, and is not made again (minutes on a
    // phone at every start). The pi.live documents are still at 3.
    const first = statSync(join(dir, SAFETY_COPY)).mtimeMs;

    assert.deepEqual(pendingUpgrade(dir), { schema: false, live: true });
    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false });
    assert.equal(statSync(join(dir, SAFETY_COPY)).mtimeMs, first);
    // Once 14 days old it goes, and a start with pi.live still behind makes a new one.
    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);

    utimesSync(join(dir, SAFETY_COPY), old, old);
    assert.equal((await safetyCopyBeforeUpgrade(dir)).made, true);
    assert.ok(statSync(join(dir, SAFETY_COPY)).mtimeMs > old.getTime());

    // A newer Pi wrote one of them: the data is on its way up, and a copy now would not be from before it.
    const raw = new DatabaseSync(file);

    raw.exec("INSERT INTO document_revisions (document_id, seq, kind, version, content) VALUES (77, 2, 'base', 4, '{}')");
    raw.close();
    assert.equal(pendingUpgrade(dir), undefined);
    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false });
});

test("a schema 3 database with no pi.live document, or with them at version 4 already, gets no copy", async (t) => {
    const none = folder(t);
    const file = await schemaTwo(none);

    await openNodeSqliteStorage(file).then((storage) => storage.close(BACKGROUND_CONTEXT));
    assert.equal(newestLiveVersion(file), undefined);
    assert.equal(pendingUpgrade(none), undefined);
    assert.deepEqual(await safetyCopyBeforeUpgrade(none), { made: false });

    const upgraded = folder(t);

    await schemaThree(upgraded, 4);
    assert.equal(pendingUpgrade(upgraded), undefined);
    assert.deepEqual(await safetyCopyBeforeUpgrade(upgraded), { made: false });
    assert.equal(existsSync(join(upgraded, SAFETY_COPY)), false);
});

test("the copy from before Pi 1.8's upgrade goes after 14 days, and not before", async (t) => {
    const dir = folder(t);
    const earlier = join(dir, "pocket.sqlite.before-pi-1.8");

    await schemaThree(dir, 4);
    writeFileSync(earlier, "Pi 1.8's copy");
    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false });
    assert.equal(existsSync(earlier), true);
    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);

    utimesSync(earlier, old, old);
    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false, removed: earlier });
    assert.equal(existsSync(earlier), false);
});

test("the app copies a database its sessions ran in on Pi 1.8 before Pi 1.10 writes them, logs it, and a session's next turn stores pi.live at 4", async () => {
    const data = join(root, "upgrade-live");

    mkdirSync(data, { recursive: true });
    // A session that ran: its pi.live as Pi 1.8 stored it (version 3; a value without a pending retry reads the same).
    const first = await openApp(scriptedModel(), data);
    let id: Awaited<ReturnType<typeof newSession>>;

    try {
        id = await newSession(first);
        await say(first, id, "hello");
    } finally {
        await first.close();
    }

    assert.ok(setLiveVersion(join(data, DATABASE), 3) > 0);
    assert.equal(newestLiveVersion(join(data, DATABASE)), 3);
    const lines: string[] = [];
    const app = await openApp(scriptedModel(), data, undefined, { log: (line: string) => void lines.push(line) });

    try {
        assert.equal(newestLiveVersion(join(data, SAFETY_COPY)), 3);
        assert.ok(lines.some((line) => /^Kept a copy of the database before Pi 1\.10's upgrade: .*pocket\.sqlite\.before-pi-1\.10 \(\d+ bytes, \d+ s, removed after 14 days\)\.$/.test(line)), lines.join("\n"));
        assert.ok(lines.includes("Pi 1.10 stores each session's state at version 4 as it next writes it: an older pi-phone cannot read it after."), lines.join("\n"));
        // No schema upgrade: schema 3 stays.
        assert.ok(!lines.some((line) => line.startsWith("Upgrading the database")), lines.join("\n"));
        await say(app, id, "again");
        assert.equal(newestLiveVersion(join(data, DATABASE)), 4);
        // The copy keeps what was there before.
        assert.equal(newestLiveVersion(join(data, SAFETY_COPY)), 3);
    } finally {
        await app.close();
    }
});

test("a schema 2 database is copied and checked before Pi upgrades it, each step told, and the copy stays as it was", async (t) => {
    const dir = folder(t);
    const file = await schemaTwo(dir);
    const steps: SafetyCopyStep[] = [];

    assert.equal(upgradePending(dir), true);
    const made = await safetyCopyBeforeUpgrade(dir, { progress: (step) => steps.push(step) });

    assert.equal(made.made, true);
    // The copy's pages, rising to all of them, then the check.
    const copying = steps.filter((step) => step.stage === "copy");

    assert.ok(copying.length >= 3, JSON.stringify(copying));
    assert.deepEqual(copying[0], { stage: "copy", done: 0, total: copying[0]!.total });
    assert.ok(copying.every((step, at) => at === 0 || step.done >= copying[at - 1]!.done));
    assert.equal(copying.at(-1)!.done, copying.at(-1)!.total);
    assert.deepEqual(steps.at(-1), { stage: "check" });
    // One file: nothing of it in a write-ahead log beside it, and nothing left of the partial copy.
    assert.deepEqual(
        readdirSync(dir).filter((name) => name.startsWith(SAFETY_COPY)),
        [SAFETY_COPY],
    );
    assert.equal(versionOf(join(dir, SAFETY_COPY)), 2);

    // Pi Durable opens and upgrades it: indexed strings become plain text. The copy keeps schema 2 as it was.
    const storage = await openNodeSqliteStorage(file);

    await storage.close(BACKGROUND_CONTEXT);
    assert.equal(versionOf(file), 3);
    assert.equal(kindOf(file), "pi.tool");
    assert.equal(versionOf(join(dir, SAFETY_COPY)), 2);
    assert.equal(kindOf(join(dir, SAFETY_COPY)), '"pi.tool"');
    assert.equal(upgradePending(dir), false);
    const copy = new DatabaseSync(join(dir, SAFETY_COPY), { readOnly: true });

    assert.deepEqual({ ...(copy.prepare("SELECT key FROM test_kept").get() as object) }, { key: "kept" });
    copy.close();

    // Upgraded: no new copy, and this one stays until it is 14 days old.
    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false });
    assert.equal(existsSync(join(dir, SAFETY_COPY)), true);
    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);

    utimesSync(join(dir, SAFETY_COPY), old, old);
    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false, removed: join(dir, SAFETY_COPY) });
    assert.equal(existsSync(join(dir, SAFETY_COPY)), false);
});

test("the copy from before Pi 1.4's upgrade goes after 14 days too, and not before", async (t) => {
    const dir = folder(t);
    const file = await schemaTwo(dir);
    const earlier = join(dir, EARLIER_COPIES.at(-1)!);

    await openNodeSqliteStorage(file).then((storage) => storage.close(BACKGROUND_CONTEXT));
    writeFileSync(earlier, "an old copy");
    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false });
    assert.equal(existsSync(earlier), true);
    const old = new Date(Date.now() - 15 * 24 * 60 * 60 * 1000);

    utimesSync(earlier, old, old);
    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false, removed: earlier });
    assert.equal(existsSync(earlier), false);
});

test("no database, or one without Pi Durable's tables, gets no copy", async (t) => {
    const dir = folder(t);

    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false });
    assert.equal(upgradePending(dir), false);
    const raw = new DatabaseSync(join(dir, DATABASE));

    raw.exec("CREATE TABLE test_kept (name TEXT PRIMARY KEY, key TEXT)");
    raw.close();
    assert.deepEqual(await safetyCopyBeforeUpgrade(dir), { made: false });
    assert.equal(upgradePending(dir), false);
    assert.equal(existsSync(join(dir, SAFETY_COPY)), false);
});

test("without room for the copy, or when it cannot be written, nothing is upgraded and the reason is given", async (t) => {
    const dir = folder(t);
    const file = await schemaTwo(dir);

    await assert.rejects(
        safetyCopyBeforeUpgrade(dir, { freeBytes: () => 1000 }),
        /did not upgrade its database for Pi 1\.10: its safety copy needs \d+ MB free, and the phone has 1 MB\. Your data is unchanged/,
    );
    assert.equal(existsSync(join(dir, SAFETY_COPY)), false);

    // A folder, not empty, where the copy goes: the checked copy cannot take its place.
    mkdirSync(join(dir, SAFETY_COPY, "x"), { recursive: true });
    await assert.rejects(safetyCopyBeforeUpgrade(dir), /its safety copy failed .*Your data is unchanged/);
    assert.equal(existsSync(join(dir, `${SAFETY_COPY}.partial`)), false);
    assert.equal(versionOf(file), 2);
});

test("the copy's check and the upgrade run beside the server's thread, which goes on answering the starting screen", async (t) => {
    const dir = folder(t);
    const file = await schemaTwo(dir);
    const raw = new DatabaseSync(file);

    // Many tasks, their kinds as JSON strings, as on the phone (614,297 there): the check reads every page, and the
    // upgrade rewrites every kind and its index. On the server's thread each held it for seconds here, minutes there.
    raw.exec(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 300000)
        INSERT INTO tasks (id, conversation_id, kind, status, abort_requested, background, record)
        SELECT 1000000 + i, 1, '"pi.tool"', 'terminal', 0, 0, '{"filler":"' || hex(randomblob(200)) || '"}' FROM n`);
    raw.close();

    let most = 0;
    let last = performance.now();
    const ticks = setInterval(() => {
        const now = performance.now();

        most = Math.max(most, now - last);
        last = now;
    }, 10);
    const started = performance.now();

    try {
        assert.equal((await safetyCopyBeforeUpgrade(dir)).made, true);
        await upgradeDatabase(dir);
    } finally {
        clearInterval(ticks);
    }

    assert.equal(versionOf(file), 3);
    assert.equal(kindOf(file), "pi.tool");
    assert.equal(versionOf(join(dir, SAFETY_COPY)), 2);
    // The longest the thread was held, against the whole: never more than a moment.
    assert.ok(most < 300, `the server's thread was held ${Math.round(most)} ms of ${Math.round(performance.now() - started)} ms`);
    // Upgraded already: nothing to do, and no error.
    await upgradeDatabase(dir);
    assert.equal(versionOf(file), 3);
});

test("the server's starting answer says the step under way, with the copy's share and the time of each stage", () => {
    const at = 1_000_000;

    assert.equal(startupNow(at), undefined);
    assert.equal(startupText(at), "pi-phone is starting…");
    startupStep({ stage: "copy", done: 0, total: 400 }, at);
    startupStep({ stage: "copy", done: 100, total: 400 }, at + 5000);
    assert.deepEqual(startupNow(at + 6000), { stage: "copy", done: 100, total: 400, seconds: 6 });
    assert.match(startupText(at + 6000), /keeping a copy of its data before the upgrade \(25%\)\. This happens once and can take a few minutes/);
    // A new stage counts its own time.
    startupStep({ stage: "upgrade" }, at + 60_000);
    assert.deepEqual(startupNow(at + 75_000), { stage: "upgrade", seconds: 15 });
    assert.match(startupText(at + 75_000), /upgrading its data \(15 s so far\)/);
    startupStep(undefined);
    assert.equal(startupNow(), undefined);
});

test("the app copies a schema 2 database, upgrades it to schema 3 at its start, and logs both with their times", async () => {
    const data = join(root, "upgrade-app");

    mkdirSync(data, { recursive: true });
    await schemaTwo(data);
    const lines: string[] = [];
    const app = await openApp(scriptedModel(), data, undefined, { log: (line: string) => void lines.push(line) });

    try {
        assert.equal(versionOf(join(data, DATABASE)), 3);
        assert.equal(versionOf(join(data, SAFETY_COPY)), 2);
        assert.ok(lines.some((line) => /^Kept a copy of the database before Pi 1\.10's upgrade: .*pocket\.sqlite\.before-pi-1\.10 \(\d+ bytes, \d+ s, removed after 14 days\)\.$/.test(line)), lines.join("\n"));
        assert.ok(lines.some((line) => /^Upgrading the database to schema 3 for Pi 1\.10: once, it can take minutes\.$/.test(line)));
        assert.ok(lines.some((line) => /^Upgraded the database to schema 3 in \d+ s\.$/.test(line)));
        // The start is over: the server's answers say nothing of it any more.
        assert.equal(startupNow(), undefined);
    } finally {
        await app.close();
    }
});
