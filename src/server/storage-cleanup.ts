/**
 * Menu › Storage (PP-573): how much room pi-phone's database takes and what a cleanup would free, the cleanup the owner
 * schedules for the next start (`db-maintenance.ts` does it there, before the storage opens), its result, and going
 * back to the copy it kept. The sessions it purges are those removed for good (`session-remove.ts`). The copies, the
 * cleanup's and the one from before a Pi upgrade (`storage-upgrade.ts`), can be removed before their 14 days (PP-592).
 */
import { existsSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { PocketApp } from "./app.ts";
import type { User } from "./config.ts";
import type { MaintenanceJob } from "./db-maintenance-worker.ts";
import {
    cancelRestoreCopy,
    CLEANUP_COPY,
    clearPlan,
    COPY_DAYS,
    DATABASE,
    databaseBytes,
    freeBytesOf,
    type LastMaintenance,
    type MaintenanceStep,
    nextSeq,
    readLast,
    readPlan,
    requestRestoreCopy,
    restoreCopyIfRequested,
    restoreRequested,
    sidecars,
    type SlimResult,
    SPARE_BYTES,
    tidyAtStart,
    writeLast,
    writePlan,
} from "./db-maintenance.ts";
import { DeletedDoc } from "./docs.ts";
import { describe, HttpError } from "./errors.ts";
import { EARLIER_COPIES, SAFETY_COPY, SAFETY_COPY_DAYS } from "./storage-upgrade.ts";

const context = BACKGROUND_CONTEXT;
const DAY_MS = 24 * 60 * 60 * 1000;
/** The copies from before a Pi upgrade, newest first. */
const UPGRADE_COPIES = [SAFETY_COPY, ...EARLIER_COPIES];
/** The copies the owner may remove before their 14 days (PP-592): the cleanup's, and the upgrades'. */
export const REMOVABLE_COPIES = [CLEANUP_COPY, ...UPGRADE_COPIES];

/** A job in the maintenance worker (`db-maintenance-worker.ts`), off the server's thread; `onStep` hears its steps. */
export function maintenanceJob<T>(job: MaintenanceJob, onStep?: (step: MaintenanceStep) => void): Promise<T> {
    return new Promise((resolve, reject) => {
        const worker = new Worker(new URL("./db-maintenance-worker.ts", import.meta.url), { workerData: job });
        let reply: { result?: T; error?: string } | undefined;

        worker.on("message", (message: { step?: MaintenanceStep; result?: T; error?: string }) => {
            if (message.step !== undefined) {
                onStep?.(message.step);
            } else {
                reply = message;
            }
        });
        worker.once("error", (error: Error) => (reply = { error: error.message }));
        worker.once("exit", (code) => {
            if (reply === undefined) {
                reject(new Error(`its worker stopped (exit ${code})`));
            } else if (reply.error !== undefined) {
                reject(new Error(reply.error));
            } else {
                resolve(reply.result as T);
            }
        });
    });
}

/** A copy's bytes with SQLite's files beside it: what removing it frees. */
export function copyBytes(file: string): number {
    return sidecars(file).reduce((sum, each) => sum + (existsSync(each) ? statSync(each).size : 0), 0);
}

/** Bytes as Menu › Storage writes them: MB under a gigabyte, GB from there. */
export function sizeWords(bytes: number): string {
    return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(2)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;
}

function summary(record: LastMaintenance): string {
    const gb = (bytes: number | undefined) => `${((bytes ?? 0) / 1e9).toFixed(2)} GB`;
    const parts = [
        `${record.state}`,
        `${gb(record.beforeBytes)} to ${gb(record.afterBytes)}`,
        record.purge === undefined ? undefined : `${record.purge.purgedKeys.length} sessions purged (${record.purge.rows} rows), ${record.purge.keptKeys.length} kept`,
        record.slim === undefined ? undefined : `${record.slim.images} images in ${record.slim.entries} entries slimmed (${gb(record.slim.bytes)})`,
        record.media === undefined
            ? undefined
            : `${record.media.images} pictures moved to files (${gb(record.media.base64Bytes)} of base64; ${record.media.phone.files} files on the phone, ${Object.values(record.media.machines).reduce((sum, each) => sum + each.files, 0)} to push to machines, ${record.media.reused} already there; longest transaction ${record.media.longestTransactionMs} ms)${record.media.stopped === undefined ? "" : `: ${record.media.stopped}`}`,
        `seconds ${JSON.stringify(record.seconds)}`,
        record.error,
    ];

    return parts.filter((part) => part !== undefined).join("; ").replace(/\.$/, "");
}

/**
 * What a start does before the storage opens (`app.ts`): tidy what a stopped cleanup left, go back to the copy when the
 * owner asked, then do a scheduled cleanup. Each step is told to `progress` (the starting screen), and logged.
 */
export async function maintainAtStart(dataDir: string, log: (line: string) => void, progress: (step: MaintenanceStep) => void): Promise<LastMaintenance | undefined> {
    for (const line of tidyAtStart(dataDir)) {
        log(line);
    }

    const restored = restoreCopyIfRequested(dataDir);

    if (restored !== undefined) {
        log(restored);
    }

    let plan;

    try {
        plan = readPlan(dataDir);
    } catch (error) {
        clearPlan(dataDir);
        const record: LastMaintenance = { version: 1, state: "skipped", requestedBy: "", startedAt: Date.now(), endedAt: Date.now(), beforeBytes: databaseBytes(join(dataDir, DATABASE)), seconds: {}, error: describe(error), synced: true };

        writeLast(dataDir, record);
        log(`Did not clean up the database: ${describe(error)}`);

        return record;
    }

    if (plan === undefined) {
        return undefined;
    }

    // Removed first: a cleanup that fails, or stops the server, is not tried again at every start.
    clearPlan(dataDir);
    log(`Cleaning up the database before it opens (scheduled ${new Date(plan.requestedAt).toISOString()}): ${Object.keys(plan.purge).length} removed sessions to purge, ${plan.slim ? "old images slimmed" : "images kept"}${plan.media === undefined ? "" : ", the other pictures moved to files"}, then compacted.`);

    try {
        const record = await maintenanceJob<LastMaintenance>({ job: "run", dataDir, plan }, progress);

        log(`Database cleanup: ${summary(record)}.`);

        return record;
    } catch (error) {
        const last = readLast(dataDir);
        const record: LastMaintenance = {
            ...(last ?? { version: 1, requestedBy: plan.requestedBy, startedAt: Date.now(), beforeBytes: 0, seconds: {}, synced: false }),
            state: "failed",
            endedAt: Date.now(),
            afterBytes: databaseBytes(join(dataDir, DATABASE)),
            error: `The cleanup stopped: ${describe(error)}`,
        };

        writeLast(dataDir, record);
        log(`Database cleanup: ${summary(record)}.`);

        return record;
    }
}

export type Estimate = { running: boolean; at?: number; live?: number; free?: number; slim?: SlimResult; error?: string };

export type StorageStatus = {
    databaseBytes: number;
    phoneFreeBytes: number;
    copy?: { bytes: number; at: number; removedAt: number; restoring: boolean };
    /** The copies from before a Pi upgrade (`storage-upgrade.ts`), removed at a start after 14 days. */
    upgradeCopies: { name: string; bytes: number; at: number; removedAt: number }[];
    removed: { waiting: number; kept: number };
    scheduled?: { requestedAt: number; slim: boolean; sessions: number };
    last?: LastMaintenance;
    estimate?: Estimate;
    /** About what the next cleanup needs free: its copy and the compacted database. */
    neededBytes?: number;
    supervised: boolean;
};

export class StorageCleanup {
    readonly #app: PocketApp;
    #estimate: Estimate | undefined;

    constructor(app: PocketApp) {
        this.#app = app;
    }

    #requireOwner(user: User): void {
        if (user.role !== "owner") {
            throw new HttpError(403, "Only the owner can clean up the database.");
        }
    }

    get #file(): string {
        return join(this.#app.dataDir, DATABASE);
    }

    async #removed(): Promise<{ waiting: string[]; kept: number; groups: Record<string, number[]> }> {
        const items = (await this.#app.harness.snapshot(DeletedDoc, context))?.items ?? {};
        const waiting = Object.entries(items).filter(([, item]) => item.done !== undefined && item.purged === undefined);

        return {
            waiting: waiting.map(([key]) => key),
            kept: waiting.filter(([, item]) => item.kept !== undefined).length,
            groups: Object.fromEntries(waiting.map(([key, item]) => [key, item.conversations])),
        };
    }

    async status(user: User): Promise<StorageStatus> {
        this.#requireOwner(user);
        const dataDir = this.#app.dataDir;
        const removed = await this.#removed();
        const plan = readPlan(dataDir);
        const copy = join(dataDir, CLEANUP_COPY);
        const last = readLast(dataDir);
        const live = this.#estimate?.live;

        return {
            databaseBytes: databaseBytes(this.#file),
            phoneFreeBytes: freeBytesOf(dataDir),
            ...(existsSync(copy)
                ? { copy: { bytes: copyBytes(copy), at: statSync(copy).mtimeMs, removedAt: statSync(copy).mtimeMs + COPY_DAYS * DAY_MS, restoring: restoreRequested(dataDir) } }
                : {}),
            upgradeCopies: UPGRADE_COPIES.filter((name) => existsSync(join(dataDir, name))).map((name) => {
                const at = statSync(join(dataDir, name)).mtimeMs;

                return { name, bytes: copyBytes(join(dataDir, name)), at, removedAt: at + SAFETY_COPY_DAYS * DAY_MS };
            }),
            removed: { waiting: removed.waiting.length, kept: removed.kept },
            ...(plan === undefined ? {} : { scheduled: { requestedAt: plan.requestedAt, slim: plan.slim, sessions: Object.keys(plan.purge).length } }),
            ...(last === undefined ? {} : { last }),
            ...(this.#estimate === undefined ? {} : { estimate: this.#estimate }),
            ...(live === undefined ? {} : { neededBytes: live * 2 + SPARE_BYTES }),
            supervised: this.#app.supervised,
        };
    }

    /** Measure what slimming would free, in a worker (a minute or more with a large database): `status` has it after. */
    async estimate(user: User): Promise<StorageStatus> {
        this.#requireOwner(user);

        if (this.#estimate?.running !== true) {
            this.#estimate = { running: true };
            void maintenanceJob<{ live: number; free: number; slim: SlimResult }>({ job: "estimate", file: this.#file }).then(
                (result) => (this.#estimate = { running: false, at: Date.now(), ...result }),
                (error: unknown) => (this.#estimate = { running: false, at: Date.now(), error: describe(error) }),
            );
        }

        return this.status(user);
    }

    /** The cleanup at the next start: the removed sessions' rows, old images when `slim`, then the compaction. */
    async schedule(user: User, options: { slim?: unknown }): Promise<StorageStatus> {
        this.#requireOwner(user);

        if (typeof options.slim !== "boolean") {
            throw new HttpError(400, "slim is true or false.");
        }

        const database = new DatabaseSync(this.#file, { readOnly: true, timeout: 5000 });
        let seq: number;

        try {
            seq = nextSeq(database);
        } finally {
            database.close();
        }

        const removed = await this.#removed();

        // The pictures left in the database go to files in the same cleanup (PP-587, the owner's decision): where each
        // conversation works is the app's to say now; the worker at the start has no app to ask.
        writePlan(this.#app.dataDir, { version: 1, requestedAt: Date.now(), requestedBy: user.id, nextSeq: seq, purge: removed.groups, slim: options.slim, media: this.#app.mediaMovePlan() });
        this.#app.log(`The owner scheduled a database cleanup for the next start (${removed.waiting.length} removed sessions, slim ${String(options.slim)}).`);

        return this.status(user);
    }

    async cancel(user: User): Promise<StorageStatus> {
        this.#requireOwner(user);

        if (!clearPlan(this.#app.dataDir)) {
            throw new HttpError(404, "No cleanup is scheduled.");
        }

        return this.status(user);
    }

    /** At the next start, the copy from before the last cleanup takes the database's place. */
    async restoreCopy(user: User, on: unknown): Promise<StorageStatus> {
        this.#requireOwner(user);

        if (on === false) {
            cancelRestoreCopy(this.#app.dataDir);
        } else if (on === true) {
            try {
                requestRestoreCopy(this.#app.dataDir, user.id);
            } catch (error) {
                throw new HttpError(404, describe(error));
            }
        } else {
            throw new HttpError(400, "on is true or false.");
        }

        return this.status(user);
    }

    /**
     * Remove a copy now, before its 14 days (PP-592): the cleanup's or an upgrade's, with SQLite's files beside it. There
     * is no going back to it after. Refused while the cleanup's copy is to go back in at the next start, and while a
     * cleanup runs.
     */
    async removeCopy(user: User, copy: unknown): Promise<StorageStatus & { freed: { name: string; bytes: number } }> {
        this.#requireOwner(user);
        const dataDir = this.#app.dataDir;

        if (typeof copy !== "string" || !REMOVABLE_COPIES.includes(copy)) {
            throw new HttpError(400, `copy is one of ${REMOVABLE_COPIES.join(", ")}.`);
        }

        const file = join(dataDir, copy);

        if (!existsSync(file)) {
            throw new HttpError(404, `There is no ${copy} to remove.`);
        }

        if (copy === CLEANUP_COPY && restoreRequested(dataDir)) {
            throw new HttpError(409, "This copy goes back in at the next start. Cancel that first, then remove it.");
        }

        if (readLast(dataDir)?.state === "running") {
            throw new HttpError(409, "A cleanup is running. Remove the copy after it ends.");
        }

        const bytes = copyBytes(file);

        for (const each of sidecars(file)) {
            rmSync(each, { force: true });
        }

        this.#app.log(`The owner removed ${copy} before its 14 days (${bytes} bytes).`);

        return { ...(await this.status(user)), freed: { name: copy, bytes } };
    }

    /** After the storage opened: the sessions the last cleanup purged, or kept, say so in `pocket.deleted`. */
    async syncLast(): Promise<void> {
        const dataDir = this.#app.dataDir;
        const last = readLast(dataDir);

        if (last === undefined || last.synced || last.purge === undefined) {
            return;
        }

        const { purgedKeys, keptKeys } = last.purge;
        const at = last.endedAt ?? last.startedAt;

        await this.#app.harness.commit(async (tx) => {
            const doc = await tx.doc(DeletedDoc);

            for (const key of purgedKeys) {
                if (doc.items[key] !== undefined) {
                    doc.items[key].purged = at;
                }
            }

            for (const key of keptKeys) {
                if (doc.items[key] !== undefined) {
                    doc.items[key].kept = at;
                }
            }
        }, context);
        writeLast(dataDir, { ...last, synced: true });
    }
}
