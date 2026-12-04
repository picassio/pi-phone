// The safety copy before Pi Durable's one-way storage upgrades (PP-134 for Pi 1.4, PP-562 for Pi 1.8): made and checked
// before the storage opens, never made over a database that is already upgraded or has no Pi Durable tables, removed
// after 14 days (an earlier upgrade's copy too), and a start that cannot make a good one leaves the database as it was.
// A long copy tells each step (the server's "starting" answer shows it), and the app logs the upgrade and its time.
import { cleanUp, openApp, root, scriptedModel } from "./helpers.ts";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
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

test("Pi 1.8's schema is 3: the copy is named for it", () => {
    assert.equal(UPGRADED_SCHEMA, 3);
    assert.equal(UPGRADE_PI, "1.8");
    assert.equal(SAFETY_COPY, "pocket.sqlite.before-pi-1.8");
});

test("a schema 2 database is copied and checked before Pi 1.8 upgrades it, each step told, and the copy stays as it was", async (t) => {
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

    // Pi Durable 1.8 opens and upgrades it: indexed strings become plain text. The copy keeps schema 2 as it was.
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
    const earlier = join(dir, EARLIER_COPIES[0]!);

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
        /did not upgrade its database for Pi 1\.8: its safety copy needs \d+ MB free, and the phone has 1 MB\. Your data is unchanged/,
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
        assert.ok(lines.some((line) => /^Kept a copy of the database before Pi 1\.8's upgrade: .*pocket\.sqlite\.before-pi-1\.8 \(\d+ bytes, \d+ s, removed after 14 days\)\.$/.test(line)), lines.join("\n"));
        assert.ok(lines.some((line) => /^Upgrading the database to schema 3 for Pi 1\.8: once, it can take minutes\.$/.test(line)));
        assert.ok(lines.some((line) => /^Upgraded the database to schema 3 in \d+ s\.$/.test(line)));
        // The start is over: the server's answers say nothing of it any more.
        assert.equal(startupNow(), undefined);
    } finally {
        await app.close();
    }
});
