/**
 * The safety copy before Pi Durable's one-way storage upgrades (PP-134 for Pi 1.4, owner's decision of 2026-10-24;
 * PP-562 for Pi 1.8, 2026-12-04; PP-645 for Pi 1.10, 2026-12-12). Pi Durable moves `pocket.sqlite` to its newest schema
 * as the storage opens (1.4: schema 1 to 2; 1.8: 2 to 3, indexed strings as plain text), and no older pi-phone can open
 * it after. Pi 1.10 keeps schema 3 but stores each conversation's `pi.live` at version 4 (a retry's `from`) the next time
 * it writes it, and Pi 1.8 refuses a version 4 document ("has newer version 4 than 3"). So before either, on the first
 * start of a pi-phone with the new Pi, the database is copied whole (SQLite's own backup, consistent while it is in use)
 * to `pocket.sqlite.before-pi-1.10`, checked, and only then opened. No good copy, no upgrade: the start stops with the
 * reason, and the data stays as it was. The copy is kept 14 days, then removed at a start; so are earlier upgrades'
 * copies.
 *
 * The copy of a large database takes minutes on a phone (9.66 GB in December 2026): each step is told to `progress`
 * (the server's "starting" answer carries it, and the app's screen shows it: `startup-step.ts`).
 */
import { existsSync, renameSync, rmSync, statfsSync, statSync } from "node:fs";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { LiveDoc } from "@earendil-works/pi-durable";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";

export const DATABASE = "pocket.sqlite";
/** The Pi whose upgrade the copy comes before: in its name and in what the owner reads. */
export const UPGRADE_PI = "1.10";
export const SAFETY_COPY = `${DATABASE}.before-pi-${UPGRADE_PI}`;
/** Copies of earlier upgrades: removed as this one is, once 14 days old. */
export const EARLIER_COPIES = [`${DATABASE}.before-pi-1.8`, `${DATABASE}.before-pi-1.4`];
/** The schema the Pi Durable of this pi-phone upgrades to; a database below it gets the copy first. */
export const UPGRADED_SCHEMA = CURRENT_SQLITE_SCHEMA_VERSION;
/**
 * The `pi.live` version the Pi Durable of this pi-phone writes (4 since Pi 1.9). A database whose `pi.live` documents are
 * all older gets the copy first: the first write of each moves it up, and an older Pi cannot read it after.
 */
export const LIVE_VERSION = LiveDoc.definition.version;
export const SAFETY_COPY_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Pages SQLite's backup copies a step: a step's progress is told, and other work runs between steps. */
const PAGES_A_STEP = 2048;

/** The database's Pi Durable schema version: undefined when it has none (a new database, or only pi-phone's own tables). */
function schemaVersion(file: string): number | undefined {
    const database = new DatabaseSync(file, { readOnly: true, timeout: 5000 });

    try {
        const table = database
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'durable_schema'")
            .get();

        if (table === undefined) {
            return undefined;
        }

        const row = database.prepare("SELECT version FROM durable_schema WHERE singleton = 1").get() as
            | { version: number }
            | undefined;

        return row?.version;
    } finally {
        database.close();
    }
}

/**
 * The newest version of the `pi.live` documents the database holds: undefined when it holds none (a new database, or one
 * no conversation has run in). Every revision is looked at, so one document a newer Pi wrote is enough.
 */
export function newestLiveVersion(file: string): number | undefined {
    const database = new DatabaseSync(file, { readOnly: true, timeout: 5000 });

    try {
        const tables = database
            .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name IN ('documents', 'document_revisions')")
            .get() as { n: number };

        if (tables.n < 2) {
            return undefined;
        }

        const row = database
            .prepare("SELECT max(version) AS newest FROM document_revisions WHERE document_id IN (SELECT id FROM documents WHERE kind = 'pi.live')")
            .get() as { newest: number | null };

        return row.newest ?? undefined;
    } finally {
        database.close();
    }
}

/** What a database's upgrade holds: its schema (in one transaction as the storage opens), and its `pi.live` documents. */
export type PendingUpgrade = { schema: boolean; live: boolean };

/** What the new Pi will upgrade in the data folder's database, or undefined when nothing (or no database). */
export function pendingUpgrade(dataDir: string): PendingUpgrade | undefined {
    const file = join(dataDir, DATABASE);

    if (!existsSync(file)) {
        return undefined;
    }

    const version = schemaVersion(file);

    if (version === undefined) {
        return undefined;
    }

    const live = newestLiveVersion(file);
    const pending = { schema: version < UPGRADED_SCHEMA, live: live !== undefined && live < LIVE_VERSION };

    return pending.schema || pending.live ? pending : undefined;
}

/** Whether the storage upgrades its database's schema as it opens: Pi Durable's tables at an older schema. */
export function upgradePending(dataDir: string): boolean {
    return pendingUpgrade(dataDir)?.schema === true;
}

/** Bytes the database takes, with its write-ahead log. */
function databaseBytes(file: string): number {
    const wal = `${file}-wal`;

    return statSync(file).size + (existsSync(wal) ? statSync(wal).size : 0);
}

/**
 * Why a copy is not good, or undefined when it is: SQLite's own check, and the same schema as the database's. The copy
 * comes in the database's write-ahead-log mode; it leaves it first, so the copy is one file, with no `-wal` or `-shm`
 * beside it to lose when it is renamed.
 */
export function copyFault(file: string, version: number): string | undefined {
    const database = new DatabaseSync(file);

    try {
        database.exec("PRAGMA journal_mode = DELETE");
        const check = database.prepare("PRAGMA quick_check").get() as { quick_check?: string } | undefined;

        if (check?.quick_check !== "ok") {
            return `SQLite's check of the copy says: ${check?.quick_check ?? "nothing"}`;
        }
    } finally {
        database.close();
    }

    const copied = schemaVersion(file);

    return copied === version ? undefined : `the copy has schema ${String(copied)}, the database ${version}`;
}

/** What `storage-upgrade-worker.ts` does: check a copy, or let Pi Durable upgrade the database. */
export type UpgradeJob = { job: "check"; file: string; version: number } | { job: "upgrade"; file: string };

/** A job in a worker, so the server's thread goes on answering (the app's starting screen polls it). */
function inWorker(job: UpgradeJob): Promise<{ fault?: string }> {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL("./storage-upgrade-worker.ts", import.meta.url), { workerData: job });
        let reply: { fault?: string; error?: string } | undefined;

        worker.once("message", (message: { fault?: string; error?: string }) => (reply = message));
        worker.once("error", (error: Error) => (reply = { error: error.message }));
        worker.once("exit", (code) => {
            if (reply === undefined) {
                reject(new Error(`its worker stopped (exit ${code})`));
            } else if (reply.error !== undefined) {
                reject(new Error(reply.error));
            } else {
                resolve(reply);
            }
        });
    });
}

/**
 * Pi Durable's one-way upgrade of the database (schema 3 for Pi 1.8), in a worker, before the server opens it: minutes
 * with a large database, while the server answers the app's starting screen. Nothing to do when it is upgraded.
 */
export async function upgradeDatabase(dataDir: string): Promise<void> {
    await inWorker({ job: "upgrade", file: join(dataDir, DATABASE) });
}

export type SafetyCopyResult =
    | { made: false; removed?: string }
    | { made: true; file: string; bytes: number };

/** A step of the copy, for the owner's screen: pages copied of all, then the check. */
export type SafetyCopyStep = { stage: "copy"; done: number; total: number } | { stage: "check" };

/** Remove the copies older than 14 days: this upgrade's and earlier ones'. Answers the last one removed. */
function removeOld(dataDir: string, now: number): string | undefined {
    let removed: string | undefined;

    for (const name of [SAFETY_COPY, ...EARLIER_COPIES]) {
        const copy = join(dataDir, name);

        if (existsSync(copy) && now - statSync(copy).mtimeMs > SAFETY_COPY_DAYS * DAY_MS) {
            rmSync(copy, { force: true });
            removed = copy;
        }
    }

    return removed;
}

/**
 * Make the safety copy when the database is about to be upgraded, else remove one older than 14 days. Throws, with
 * what to do, when it cannot make a good copy: the caller must then not open the storage.
 */
export async function safetyCopyBeforeUpgrade(
    dataDir: string,
    {
        now = Date.now(),
        freeBytes = freeBytesOf,
        progress = () => {},
    }: { now?: number; freeBytes?: (dir: string) => number; progress?: (step: SafetyCopyStep) => void } = {},
): Promise<SafetyCopyResult> {
    const file = join(dataDir, DATABASE);
    const copy = join(dataDir, SAFETY_COPY);

    if (!existsSync(file)) {
        return { made: false };
    }

    const version = schemaVersion(file);
    const pending = version === undefined ? undefined : pendingUpgrade(dataDir);

    if (version === undefined || pending === undefined) {
        const removed = removeOld(dataDir, now);

        return removed === undefined ? { made: false } : { made: false, removed };
    }

    // Only `pi.live` is behind, and this upgrade's copy is here: no session has written since a start made it (none is at
    // the new version yet), so it is still the way back, and the older Pi still reads the database itself. Without this,
    // each start until a session runs would copy the whole database again (73 s for 9.6 GB on the devbox, PP-645).
    if (!pending.schema) {
        const removed = removeOld(dataDir, now);

        if (existsSync(copy)) {
            return removed === undefined ? { made: false } : { made: false, removed };
        }
    }

    const bytes = databaseBytes(file);
    const free = freeBytes(dataDir);

    // The copy, and as much again for the upgrade: it rewrites rows in one transaction, through the write-ahead log.
    if (free < bytes * 2) {
        throw new Error(
            `pi-phone did not upgrade its database for Pi ${UPGRADE_PI}: its safety copy needs ${megabytes(bytes * 2)} free, and the phone has ${megabytes(free)}. Your data is unchanged. Free some space, then open pi-phone again.`,
        );
    }

    const partial = `${copy}.partial`;

    const sidecars = (path: string) => [path, `${path}-wal`, `${path}-shm`, `${path}-journal`];

    try {
        for (const each of sidecars(partial)) {
            rmSync(each, { force: true });
        }

        const database = new DatabaseSync(file, { readOnly: true, timeout: 5000 });

        try {
            const pages = (database.prepare("PRAGMA page_count").get() as { page_count: number }).page_count;

            progress({ stage: "copy", done: 0, total: pages });
            // SQLite tells the steps between its first and its last: a small database is copied in one, and says nothing.
            await backup(database, partial, {
                rate: PAGES_A_STEP,
                progress: ({ totalPages, remainingPages }) => progress({ stage: "copy", done: totalPages - remainingPages, total: totalPages }),
            });
            progress({ stage: "copy", done: pages, total: pages });
        } finally {
            database.close();
        }

        progress({ stage: "check" });
        const { fault } = await inWorker({ job: "check", file: partial, version });

        if (fault !== undefined) {
            throw new Error(fault);
        }

        renameSync(partial, copy);
    } catch (error) {
        for (const each of sidecars(partial)) {
            rmSync(each, { force: true });
        }

        throw new Error(
            `pi-phone did not upgrade its database for Pi ${UPGRADE_PI}: its safety copy failed (${error instanceof Error ? error.message : String(error)}). Your data is unchanged.`,
        );
    }

    return { made: true, file: copy, bytes: statSync(copy).size };
}

/** The bytes free to this user on the folder's file system. */
export function freeBytesOf(dir: string): number {
    const { bavail, bsize } = statfsSync(dir);

    return Number(bavail) * Number(bsize);
}

function megabytes(bytes: number): string {
    return `${Math.ceil(bytes / 1_000_000)} MB`;
}
