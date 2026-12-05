/**
 * The database's maintenance at a start (PP-573, from pi-pocket #367 and #396): what the owner schedules from Menu ›
 * Storage, done before Pi Durable opens `pocket.sqlite`, since rows must never change behind an open `Harness` (it keeps
 * conversations and documents in memory).
 *
 * In order, each step told to the app's starting screen (`startup-step.ts`):
 * 1. a copy of the whole database, `pocket.sqlite.before-cleanup` (SQLite's `VACUUM INTO`, then its rows counted
 *    against the database's): no good copy, nothing changes. Kept 14 days, removed at a start after that.
 * 2. the purge: the rows of the sessions the owner removed (`session-remove.ts`, `pocket.deleted`), in one transaction.
 *    A group a surviving conversation still needs (a fork reads its parent's entries; a subagent belongs to its owner)
 *    or that holds unfinished work stays, and is said so.
 * 3. the row steps (`ROW_STEPS`), in order, on the same open database:
 *    - old images slimmed (the owner's decision, 2026-12-05): an image in a tool's result before the conversation's last
 *      compaction (the model's context starts at the newest head entry's `head`, so it reads those entries no more)
 *      becomes a line naming the tool, the file and the size. The owner's own images (user messages) stay, and so does
 *      every entry of a conversation a fork still reads.
 *    - the pictures left in the database moved out of it (PP-587, `media-move.ts`), on what the slimming left: a
 *      session on the phone's into `<data>/media`, a session on a machine's into the outbox for that machine (pushed
 *      once the app is open), each entry naming its file. It checks the room for its files before each batch, and
 *      stops there (what it moved moved) when the phone lacks it.
 * 4. the compaction: `VACUUM INTO pocket.sqlite.compact`, its rows counted and SQLite's check, then renamed over
 *    `pocket.sqlite` (the owner's decision: one write, room for one copy; a stop before the rename leaves the database
 *    whole, and the next start removes the partial file).
 *
 * The plan (`pending-maintenance.json`) is removed before the work starts, so a failure never makes a loop of restarts;
 * `last-maintenance.json` says how far it got (`running` until it ends: one found so at a start was stopped). A
 * database whose Pi Durable commit counter (`next_seq`) is behind the plan's was restored from an older copy, and is
 * left alone. Before the copy, the phone must have room for the copy and the compacted database together.
 *
 * Going back: Menu › Storage › "Go back to the copy" (`requestRestoreCopy`) puts the copy in at the next start and sets
 * what was there aside as `pocket.sqlite.before-restore`, also kept 14 days. "Remove this copy now" (PP-592,
 * `StorageCleanup.removeCopy`) removes the copy before its 14 days, refused while it is to go back in.
 *
 * Everything here is synchronous `node:sqlite`, run in a worker (`db-maintenance-worker.ts`): the server's thread goes
 * on answering the starting screen.
 */
import { existsSync, readFileSync, renameSync, rmSync, statfsSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { SEARCH_FOLDER } from "./session-index.ts";
import { type MediaMovePlan, type MediaMoveResult, moveImagesToFiles } from "./media-move.ts";
import { isMediaPart } from "./media-store.ts";

export const DATABASE = "pocket.sqlite";
export const MAINTENANCE_PLAN = "pending-maintenance.json";
export const LAST_MAINTENANCE = "last-maintenance.json";
export const CLEANUP_COPY = `${DATABASE}.before-cleanup`;
export const COMPACT_FILE = `${DATABASE}.compact`;
export const RESTORE_ASIDE = `${DATABASE}.before-restore`;
export const RESTORE_REQUEST = "restore-cleanup-copy.json";
/** Every file this module makes beside the database: a backup leaves them out. */
export const MAINTENANCE_FILES = [CLEANUP_COPY, `${CLEANUP_COPY}.partial`, `${COMPACT_FILE}.partial`, RESTORE_ASIDE, `${RESTORE_ASIDE}-wal`];
export const COPY_DAYS = 14;
const DAY_MS = 24 * 60 * 60 * 1000;
/** Room kept free beyond the copy and the compacted database: the transactions' log, and the phone going on. */
export const SPARE_BYTES = 512 * 1024 * 1024;
/** Ids in one `json_each(?)`. */
const CHUNK = 5_000;
/** The Pi Durable schema these statements are written for (Pi 1.8: indexed strings as plain text). */
export const MAINTAINED_SCHEMA = 3;
/** The smallest record that may hold an image worth a line: a few kilobytes of base64. */
const SLIM_MIN_BYTES = 4096;

export type MaintenancePlan = {
    version: 1;
    requestedAt: number;
    requestedBy: string;
    /** Pi Durable's commit counter when it was planned: a database behind it is an older copy. */
    nextSeq: number;
    /** Removed sessions (`pocket.deleted` keys) and their conversations, to purge. */
    purge: Record<string, number[]>;
    /** Slim old images. */
    slim: boolean;
    /** Move the pictures left in the database to files (PP-587): each conversation's folder on a machine, the machines. */
    media?: MediaMovePlan;
};

/** The steps between the purge and the compaction that go through rows and say how far they got (`ROW_STEPS`). */
export type RowStage = "slim" | "media";
export type MaintenanceStage = "copy" | "purge" | RowStage | "compact" | "check";
export type MaintenanceStep = { stage: Exclude<MaintenanceStage, RowStage> } | { stage: RowStage; done: number; total: number };

export type PurgeResult = { purgedKeys: string[]; keptKeys: string[]; conversations: number[]; rows: number };
export type SlimResult = { entries: number; images: number; bytes: number };

export type LastMaintenance = {
    version: 1;
    state: "running" | "done" | "failed" | "skipped" | "stopped";
    requestedBy: string;
    startedAt: number;
    endedAt?: number;
    /** The step under way, or the last one begun. */
    step?: MaintenanceStage;
    beforeBytes: number;
    afterBytes?: number;
    copy?: { file: string; bytes: number };
    purge?: PurgeResult;
    slim?: SlimResult;
    media?: MediaMoveResult;
    /** Seconds each step took. */
    seconds: Partial<Record<MaintenanceStage, number>>;
    error?: string;
    /** `pocket.deleted` marked purged from this record (`session-remove.ts`). */
    synced: boolean;
};

type Row = Record<string, unknown>;

function writeJson(file: string, value: unknown): void {
    const temporary = `${file}.${process.pid}.tmp`;

    writeFileSync(temporary, `${JSON.stringify(value, null, "\t")}\n`, { mode: 0o600 });
    renameSync(temporary, file);
}

function readJson(file: string): unknown {
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as unknown) : undefined;
}

export function readPlan(dataDir: string): MaintenancePlan | undefined {
    const plan = readJson(join(dataDir, MAINTENANCE_PLAN)) as MaintenancePlan | undefined;

    if (plan === undefined) {
        return undefined;
    }

    if (plan.version !== 1 || typeof plan.nextSeq !== "number" || typeof plan.slim !== "boolean" || typeof plan.purge !== "object" || plan.purge === null) {
        throw new Error(`${MAINTENANCE_PLAN} is not a plan this pi-phone reads.`);
    }

    return plan;
}

export function writePlan(dataDir: string, plan: MaintenancePlan): void {
    writeJson(join(dataDir, MAINTENANCE_PLAN), plan);
}

export function clearPlan(dataDir: string): boolean {
    const file = join(dataDir, MAINTENANCE_PLAN);
    const there = existsSync(file);

    rmSync(file, { force: true });

    return there;
}

export function readLast(dataDir: string): LastMaintenance | undefined {
    return readJson(join(dataDir, LAST_MAINTENANCE)) as LastMaintenance | undefined;
}

export function writeLast(dataDir: string, record: LastMaintenance): void {
    writeJson(join(dataDir, LAST_MAINTENANCE), record);
}

/** The bytes free to this user on the folder's file system. */
export function freeBytesOf(dir: string): number {
    const { bavail, bsize } = statfsSync(dir);

    return Number(bavail) * Number(bsize);
}

const sizeOr0 = (file: string) => (existsSync(file) ? statSync(file).size : 0);

/** The database's bytes on disk, with its write-ahead log. */
export function databaseBytes(file: string): number {
    return sizeOr0(file) + sizeOr0(`${file}-wal`);
}

/** The pages in use, in bytes: what a copy or a compaction writes. */
export function liveBytes(database: DatabaseSync): number {
    const value = (pragma: string) => Number((database.prepare(`PRAGMA ${pragma}`).get() as Row)[pragma]);

    return (value("page_count") - value("freelist_count")) * value("page_size");
}

/** Pi Durable's commit counter: it only moves forward, so a database behind a plan is an older copy. */
export function nextSeq(database: DatabaseSync): number {
    const table = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'durable_metadata'").get();

    return table === undefined ? 0 : Number((database.prepare("SELECT next_seq AS seq FROM durable_metadata").get() as Row).seq);
}

function schemaOf(database: DatabaseSync): number | undefined {
    const table = database.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'durable_schema'").get();

    return table === undefined ? undefined : Number((database.prepare("SELECT version FROM durable_schema").get() as Row).version);
}

const TABLES = ["conversations", "entries", "tasks", "submissions", "documents", "document_revisions", "record_ids"] as const;

/** Each Pi Durable table's rows: a copy must have as many. */
function rowCounts(database: DatabaseSync): Record<string, number> {
    return Object.fromEntries(TABLES.map((table) => [table, Number((database.prepare(`SELECT count(*) AS n FROM ${table}`).get() as Row).n)]));
}

/** A database file and SQLite's files beside it. */
export function sidecars(file: string): string[] {
    return [file, `${file}-wal`, `${file}-shm`, `${file}-journal`];
}

function removeAll(file: string): void {
    for (const each of sidecars(file)) {
        rmSync(each, { force: true });
    }
}

function chunks<T>(values: readonly T[]): T[][] {
    const out: T[][] = [];

    for (let offset = 0; offset < values.length; offset += CHUNK) {
        out.push(values.slice(offset, offset + CHUNK));
    }

    return out;
}

/**
 * The conversation that owns one: its owner conversation, or the conversation of its owner task (pi-phone's subagents
 * and helpers belong to a task of the session's, `subagents.ts` and `better.ts`).
 */
const OWNER = "coalesce(c.owner_conversation_id, t.conversation_id)";

function idsWhere(database: DatabaseSync, sql: string, ids: readonly number[]): number[] {
    return chunks(ids).flatMap((part) => (database.prepare(sql).all(JSON.stringify(part)) as Row[]).map((row) => Number(row.id)));
}

function deleteWhere(database: DatabaseSync, sql: string, ids: readonly number[]): number {
    return chunks(ids).reduce((rows, part) => rows + Number(database.prepare(sql).run(JSON.stringify(part)).changes), 0);
}

/**
 * Delete removed sessions' rows, in one transaction (pi-pocket's `purgeConversationsFromSqlite`). Each group grows by
 * the subagents its conversations own. A group stays when one of its conversations holds unfinished work (a task not
 * terminal, a submission queued or placed), or when a conversation that stays needs it, through a fork's parent or an
 * owner, worked out to a fixed point. Session-scoped documents and `durable_metadata` are never touched: ids are never
 * used again.
 */
export function purgeConversations(database: DatabaseSync, groups: Readonly<Record<string, readonly number[]>>): PurgeResult {
    const keys = Object.keys(groups);

    if (keys.length === 0) {
        return { purgedKeys: [], keptKeys: [], conversations: [], rows: 0 };
    }

    database.exec("BEGIN IMMEDIATE");

    try {
        const info = new Map<number, { owner: number | null; parent: number | null }>();
        const owned = new Map<number, number[]>();

        for (const row of database.prepare(`SELECT c.id AS id, ${OWNER} AS owner, json_extract(c.record, '$.parent.conversationId') AS parent FROM conversations c LEFT JOIN tasks t ON t.id = c.owner_task_id`).all() as Row[]) {
            const id = Number(row.id);
            const owner = row.owner === null ? null : Number(row.owner);

            info.set(id, { owner, parent: row.parent === null ? null : Number(row.parent) });

            if (owner !== null) {
                owned.set(owner, [...(owned.get(owner) ?? []), id]);
            }
        }

        const expanded = new Map<string, Set<number>>();
        const absent: string[] = [];

        for (const key of keys) {
            const set = new Set<number>();
            const queue = (groups[key] ?? []).filter((id) => info.has(id));

            while (queue.length > 0) {
                const id = queue.pop()!;

                if (!set.has(id)) {
                    set.add(id);
                    queue.push(...(owned.get(id) ?? []));
                }
            }

            if (set.size === 0) {
                absent.push(key);
            } else {
                expanded.set(key, set);
            }
        }

        const candidates = [...new Set([...expanded.values()].flatMap((set) => [...set]))];
        const busy = new Set([
            ...idsWhere(database, "SELECT DISTINCT conversation_id AS id FROM tasks WHERE status != 'terminal' AND conversation_id IN (SELECT value FROM json_each(?))", candidates),
            ...idsWhere(database, "SELECT DISTINCT conversation_id AS id FROM submissions WHERE status IN ('queued', 'placed') AND conversation_id IN (SELECT value FROM json_each(?))", candidates),
        ]);
        const going = new Set<string>();
        const kept = new Set<string>();

        for (const [key, set] of expanded) {
            ([...set].some((id) => busy.has(id)) ? kept : going).add(key);
        }

        for (let changed = true; changed; ) {
            changed = false;
            const leaving = new Set([...going].flatMap((key) => [...expanded.get(key)!]));
            const needed = new Set<number>();
            const walk = [...info.keys()].filter((id) => !leaving.has(id));

            for (const id of walk) {
                needed.add(id);
            }

            while (walk.length > 0) {
                const each = info.get(walk.pop()!);

                for (const up of [each?.parent ?? null, each?.owner ?? null]) {
                    if (up !== null && !needed.has(up)) {
                        needed.add(up);
                        walk.push(up);
                    }
                }
            }

            for (const key of [...going]) {
                if ([...expanded.get(key)!].some((id) => needed.has(id))) {
                    going.delete(key);
                    kept.add(key);
                    changed = true;
                }
            }
        }

        const purge = [...new Set([...going].flatMap((key) => [...expanded.get(key)!]))];
        let rows = 0;

        if (purge.length > 0) {
            const tasks = idsWhere(database, "SELECT id FROM tasks WHERE conversation_id IN (SELECT value FROM json_each(?))", purge);
            const entries = idsWhere(database, "SELECT id FROM entries WHERE conversation_id IN (SELECT value FROM json_each(?))", purge);
            const submissions = idsWhere(database, "SELECT id FROM submissions WHERE conversation_id IN (SELECT value FROM json_each(?))", purge);
            const documents = [
                ...new Set([
                    ...idsWhere(database, "SELECT id FROM documents WHERE scope_kind = 'conversation' AND owner_id IN (SELECT value FROM json_each(?))", purge),
                    ...idsWhere(database, "SELECT id FROM documents WHERE scope_kind = 'task' AND owner_id IN (SELECT value FROM json_each(?))", tasks),
                ]),
            ];

            rows += deleteWhere(database, "DELETE FROM document_revisions WHERE document_id IN (SELECT value FROM json_each(?))", documents);
            rows += deleteWhere(database, "DELETE FROM documents WHERE id IN (SELECT value FROM json_each(?))", documents);
            rows += deleteWhere(database, "DELETE FROM entries WHERE conversation_id IN (SELECT value FROM json_each(?))", purge);
            rows += deleteWhere(database, "DELETE FROM submissions WHERE conversation_id IN (SELECT value FROM json_each(?))", purge);
            rows += deleteWhere(database, "DELETE FROM tasks WHERE conversation_id IN (SELECT value FROM json_each(?))", purge);
            rows += deleteWhere(database, "DELETE FROM conversations WHERE id IN (SELECT value FROM json_each(?))", purge);
            rows += deleteWhere(database, "DELETE FROM record_ids WHERE id IN (SELECT value FROM json_each(?))", [
                ...new Set([...purge, ...tasks, ...entries, ...submissions, ...documents]),
            ]);
        }

        database.exec("COMMIT");

        return { purgedKeys: [...absent, ...going], keptKeys: [...kept], conversations: purge, rows };
    } catch (error) {
        database.exec("ROLLBACK");
        throw error;
    }
}

/**
 * About how many bytes each conversation's rows hold (entries, tasks, and its documents' revisions), for the removal
 * list's sizes. Conversations a purge would add (owned subagents) are counted with their owner when listed.
 */
export function conversationBytes(database: DatabaseSync, ids: readonly number[]): Record<number, number> {
    const out: Record<number, number> = {};
    const add = (rows: Row[]) => {
        for (const row of rows) {
            out[Number(row.id)] = (out[Number(row.id)] ?? 0) + Number(row.bytes ?? 0);
        }
    };

    for (const part of chunks([...new Set(ids)])) {
        const json = JSON.stringify(part);

        add(database.prepare("SELECT conversation_id AS id, sum(octet_length(record)) AS bytes FROM entries WHERE conversation_id IN (SELECT value FROM json_each(?)) GROUP BY conversation_id").all(json) as Row[]);
        add(database.prepare("SELECT conversation_id AS id, sum(octet_length(record)) AS bytes FROM tasks WHERE conversation_id IN (SELECT value FROM json_each(?)) GROUP BY conversation_id").all(json) as Row[]);
        add(
            database
                .prepare("SELECT d.owner_id AS id, sum(octet_length(r.content)) AS bytes FROM documents d JOIN document_revisions r ON r.document_id = d.id WHERE d.scope_kind = 'conversation' AND d.owner_id IN (SELECT value FROM json_each(?)) GROUP BY d.owner_id")
                .all(json) as Row[],
        );
    }

    return out;
}

/** The conversations each one owns (its subagents), all the way down. */
export function ownedConversations(database: DatabaseSync, ids: readonly number[]): Record<number, number[]> {
    const owned = new Map<number, number[]>();

    for (const row of database.prepare(`SELECT c.id AS id, ${OWNER} AS owner FROM conversations c LEFT JOIN tasks t ON t.id = c.owner_task_id WHERE ${OWNER} IS NOT NULL`).all() as Row[]) {
        owned.set(Number(row.owner), [...(owned.get(Number(row.owner)) ?? []), Number(row.id)]);
    }

    return Object.fromEntries(
        ids.map((id) => {
            const all = new Set<number>();
            const queue = [...(owned.get(id) ?? [])];

            while (queue.length > 0) {
                const each = queue.pop()!;

                if (!all.has(each)) {
                    all.add(each);
                    queue.push(...(owned.get(each) ?? []));
                }
            }

            return [id, [...all]];
        }),
    );
}

type ImageBlock = { type: "image"; data: string; mimeType?: string };
type ToolCall = { type: "toolCall"; id: string; name?: string; arguments?: Record<string, unknown> };

/** What a slimmed image says in its place: the tool, the file it was of, its type and size. */
export function slimmedText(tool: string, file: string | undefined, image: { mimeType?: string; bytes: number }): string {
    const size = image.bytes >= 1_000_000 ? `${(image.bytes / 1_000_000).toFixed(1)} MB` : `${Math.max(1, Math.round(image.bytes / 1000))} KB`;

    return `[Image removed to free space on the phone (the owner's storage cleanup): ${tool}${file === undefined ? "" : ` of ${file}`}, ${image.mimeType ?? "image"}, ${size}]`;
}

/** The file or address a tool call was about: the first of its arguments that names one. */
function fileOf(call: ToolCall | undefined): string | undefined {
    for (const name of ["path", "file", "url", "artifact"]) {
        const value = call?.arguments?.[name];

        if (typeof value === "string" && value !== "") {
            return value;
        }
    }

    return undefined;
}

/**
 * Where each conversation's model context starts (the newest head entry's `head`), for the conversations whose entries
 * no fork reads: only entries before it are slimmed.
 */
function slimCuts(database: DatabaseSync): Map<number, number> {
    const parents = new Set(
        (database.prepare("SELECT DISTINCT json_extract(record, '$.parent.conversationId') AS parent FROM conversations WHERE json_extract(record, '$.parent.conversationId') IS NOT NULL").all() as Row[]).map((row) => Number(row.parent)),
    );
    const cuts = new Map<number, number>();

    for (const row of database.prepare("SELECT e.conversation_id AS conversation, e.head AS head FROM entries e WHERE e.head IS NOT NULL AND e.id = (SELECT max(id) FROM entries x WHERE x.conversation_id = e.conversation_id AND x.head IS NOT NULL)").all() as Row[]) {
        const conversation = Number(row.conversation);

        if (!parents.has(conversation)) {
            cuts.set(conversation, Number(row.head));
        }
    }

    return cuts;
}

/**
 * Replace the images in tools' results the model no longer reads with a line each (see the top). `write: false` only
 * counts what it would free (Menu › Storage's estimate). Writes in one transaction.
 */
export function slimImages(database: DatabaseSync, { write, progress = () => {} }: { write: boolean; progress?: (done: number, total: number) => void }): SlimResult {
    const cuts = slimCuts(database);
    const candidates: { id: number; conversation: number }[] = [];
    // A picture kept as a file (PP-587) is a small row: found by its reference.
    const select = database.prepare(
        `SELECT id FROM entries WHERE conversation_id = ? AND id < ? AND (octet_length(record) >= ${SLIM_MIN_BYTES} OR instr(record, '"pocketMedia"') > 0) ORDER BY id`,
    );

    for (const [conversation, cut] of cuts) {
        for (const row of select.all(conversation, cut) as Row[]) {
            candidates.push({ id: Number(row.id), conversation });
        }
    }

    const read = database.prepare("SELECT record FROM entries WHERE id = ?");
    const before = database.prepare("SELECT record FROM entries WHERE conversation_id = ? AND id < ? ORDER BY id DESC LIMIT 40");
    const update = database.prepare("UPDATE entries SET record = ? WHERE id = ?");
    const result: SlimResult = { entries: 0, images: 0, bytes: 0 };

    if (write) {
        database.exec("BEGIN IMMEDIATE");
    }

    try {
        for (const [index, { id, conversation }] of candidates.entries()) {
            if (index % 64 === 0) {
                progress(index, candidates.length);
            }

            const record = JSON.parse(String((read.get(id) as Row).record)) as { kind?: string; model?: { role?: string; toolCallId?: string; toolName?: string; content?: unknown }[] };

            if (record.kind !== "pi.tool-result" || !Array.isArray(record.model)) {
                continue;
            }

            let calls: Map<string, ToolCall> | undefined;
            const callOf = (callId: string | undefined) => {
                calls ??= new Map(
                    (before.all(conversation, id) as Row[]).flatMap((row) => {
                        const content = (JSON.parse(String(row.record)) as { model?: { content?: unknown }[] }).model?.flatMap((message) => (Array.isArray(message.content) ? (message.content as ToolCall[]) : [])) ?? [];

                        return content.filter((block) => block?.type === "toolCall" && typeof block.id === "string").map((block) => [block.id, block] as const);
                    }),
                );

                return callId === undefined ? undefined : calls.get(callId);
            };
            let changed = false;

            for (const message of record.model) {
                if (message.role !== "toolResult" || !Array.isArray(message.content)) {
                    continue;
                }

                message.content = (message.content as unknown[]).map((block) => {
                    const image = block as ImageBlock;

                    // A picture kept as a file (PP-587) becomes the same line; its file goes with the media step's sweep
                    // when no entry names it any more. What it frees is the file's room on the phone.
                    if (isMediaPart(block)) {
                        const ref = block.pocketMedia;

                        changed = true;
                        result.images += 1;
                        result.bytes += ref.store === "media" ? ref.bytes : 0;

                        return { type: "text", text: slimmedText(message.toolName ?? "a tool", fileOf(callOf(message.toolCallId)), { mimeType: ref.mimeType, bytes: ref.bytes }) };
                    }

                    if (image?.type !== "image" || typeof image.data !== "string") {
                        return block;
                    }

                    const bytes = Math.floor((image.data.length * 3) / 4);

                    changed = true;
                    result.images += 1;
                    result.bytes += image.data.length;

                    return { type: "text", text: slimmedText(message.toolName ?? "a tool", fileOf(callOf(message.toolCallId)), { mimeType: image.mimeType, bytes }) };
                });
            }

            if (changed) {
                result.entries += 1;

                if (write) {
                    update.run(JSON.stringify(record), id);
                }
            }
        }

        progress(candidates.length, candidates.length);

        if (write) {
            database.exec("COMMIT");
        }

        return result;
    } catch (error) {
        if (write) {
            database.exec("ROLLBACK");
        }

        throw error;
    }
}

/**
 * Copy the database to `target` with `VACUUM INTO` (its pages in use only, in order), and check the copy: the same
 * schema and as many rows in each table. Through `target.partial`, which only a good copy leaves.
 */
function copyChecked(database: DatabaseSync, target: string): void {
    const partial = `${target}.partial`;

    removeAll(partial);

    try {
        database.prepare("VACUUM INTO ?").run(partial);
        const copy = new DatabaseSync(partial, { readOnly: true });

        try {
            const [want, got] = [rowCounts(database), rowCounts(copy)];

            if (schemaOf(copy) !== schemaOf(database) || JSON.stringify(want) !== JSON.stringify(got)) {
                throw new Error(`the copy's rows are not the database's (${JSON.stringify(got)}, not ${JSON.stringify(want)})`);
            }
        } finally {
            copy.close();
        }

        renameSync(partial, target);
    } catch (error) {
        removeAll(partial);
        throw error;
    }
}

function megabytes(bytes: number): string {
    return `${Math.ceil(bytes / 1_000_000).toLocaleString("en-US")} MB`;
}

/**
 * A step between the purge and the compaction: it works on the open database (in the worker, before Pi Durable opens
 * it), says how far it got with `progress`, and puts what it did in the record, which is saved after it. A step that
 * throws ends the cleanup as failed: the database stays as the steps before left it, the copy is there.
 */
export type RowStep = {
    stage: RowStage;
    /** Whether this plan asks for it. */
    wanted: (plan: MaintenancePlan) => boolean;
    run: (database: DatabaseSync, context: { dataDir: string; plan: MaintenancePlan; record: LastMaintenance; progress: (done: number, total: number) => void }) => void;
};

/**
 * The row steps, in this order, after the purge and before the compaction (so what they free is compacted away too).
 *
 * `media` (PP-587, moving the pictures left to files) comes after `slim`, so it moves only what the model still reads:
 * its stage in `RowStage`, its plan in `MaintenancePlan.media`, its result in `LastMaintenance.media`, its words on the
 * starting screen (`startup-step.ts`, `MainActivity`'s `cleanup_media` in three languages) and in Storage's last result
 * (`storage-cleanup.ts`, `storage.js`). It checks the room its files need before each batch itself (`media-move.ts`).
 */
export const ROW_STEPS: readonly RowStep[] = [
    {
        stage: "slim",
        wanted: (plan) => plan.slim,
        run: (database, { record, progress }) => {
            record.slim = slimImages(database, { write: true, progress });
        },
    },
    {
        stage: "media",
        wanted: (plan) => plan.media !== undefined,
        run: (database, { dataDir, plan, record, progress }) => {
            record.media = moveImagesToFiles(database, { dataDir, plan: plan.media!, freeBytes: () => freeBytesOf(dataDir), progress });
        },
    },
];

/**
 * Do a plan (see the top). Writes `last-maintenance.json` as it goes and answers it. Throws only when it cannot write
 * that record; every other failure is in the record, with the database as the last finished step left it.
 */
export function runMaintenance(
    dataDir: string,
    plan: MaintenancePlan,
    { progress = () => {}, freeBytes = freeBytesOf, now = Date.now }: { progress?: (step: MaintenanceStep) => void; freeBytes?: (dir: string) => number; now?: () => number } = {},
): LastMaintenance {
    const file = join(dataDir, DATABASE);
    const record: LastMaintenance = {
        version: 1,
        state: "running",
        requestedBy: plan.requestedBy,
        startedAt: now(),
        beforeBytes: databaseBytes(file),
        seconds: {},
        synced: false,
    };
    const save = () => writeLast(dataDir, record);
    const step = <T>(stage: MaintenanceStage, run: () => T): T => {
        const started = now();

        record.step = stage;
        save();

        if (!ROW_STEPS.some((each) => each.stage === stage)) {
            progress({ stage: stage as Exclude<MaintenanceStage, RowStage> });
        }

        const value = run();

        record.seconds[stage] = Math.round((now() - started) / 100) / 10;

        return value;
    };
    const end = (state: LastMaintenance["state"], error?: string) => {
        record.state = state;
        record.endedAt = now();
        record.afterBytes = databaseBytes(file);

        if (error !== undefined) {
            record.error = error;
        }

        save();

        return record;
    };

    save();

    if (!existsSync(file)) {
        return end("skipped", "There is no database to clean up.");
    }

    const database = new DatabaseSync(file, { timeout: 5000 });

    try {
        if (schemaOf(database) !== MAINTAINED_SCHEMA) {
            return end("skipped", `The database has schema ${String(schemaOf(database))}; this maintenance is for schema ${MAINTAINED_SCHEMA}. Nothing changed.`);
        }

        if (nextSeq(database) < plan.nextSeq) {
            return end("skipped", "The database is older than the plan (it was restored from a copy?): nothing changed. Schedule the cleanup again.");
        }

        const live = liveBytes(database);
        const free = freeBytes(dataDir);
        // The copy, then the compacted database (at most as large), with room to spare.
        const needed = live * 2 + SPARE_BYTES;

        if (free < needed) {
            return end(
                "skipped",
                `The cleanup needs ${megabytes(needed)} free for its copy and the compacted database, and the phone has ${megabytes(free)}. Nothing changed. Free some space, then schedule it again.`,
            );
        }

        step("copy", () => copyChecked(database, join(dataDir, CLEANUP_COPY)));
        record.copy = { file: join(dataDir, CLEANUP_COPY), bytes: statSync(join(dataDir, CLEANUP_COPY)).size };

        record.purge = step("purge", () => purgeConversations(database, plan.purge));
        save();

        for (const row of ROW_STEPS.filter((each) => each.wanted(plan))) {
            const report = (done: number, total: number) => progress({ stage: row.stage, done, total });

            record.step = row.stage;
            report(0, 0);
            step(row.stage, () => row.run(database, { dataDir, plan, record, progress: report }));
            save();
        }

        step("compact", () => {
            database.exec("PRAGMA wal_checkpoint(TRUNCATE)");
            const remaining = liveBytes(database);
            const room = freeBytes(dataDir);

            if (room < remaining + SPARE_BYTES / 4) {
                throw new Error(`compacting needs ${megabytes(remaining + SPARE_BYTES / 4)} free, and the phone has ${megabytes(room)}; the database stays as it is, cleaned but not smaller on disk`);
            }

            copyChecked(database, join(dataDir, COMPACT_FILE));
        });
        step("check", () => {
            // `VACUUM INTO` writes a database in rollback-journal mode: one file, which the storage turns to WAL as it opens.
            const compact = new DatabaseSync(join(dataDir, COMPACT_FILE), { readOnly: true });

            try {
                const check = (compact.prepare("PRAGMA quick_check").get() as Row).quick_check;

                if (check !== "ok") {
                    throw new Error(`SQLite's check of the compacted database says: ${String(check)}`);
                }
            } finally {
                compact.close();
            }

            database.close();
            // The last connection's close moves the log into the database and removes it: one left with frames in it
            // would be read into the new file, so the swap stops there.
            if (sizeOr0(`${file}-wal`) > 0) {
                throw new Error("the database's write-ahead log is still there after it closed; it stays as it is");
            }

            rmSync(`${file}-wal`, { force: true });
            rmSync(`${file}-shm`, { force: true });
            renameSync(join(dataDir, COMPACT_FILE), file);
        });

        return end("done");
    } catch (error) {
        return end("failed", error instanceof Error ? error.message : String(error));
    } finally {
        if (database.isOpen) {
            database.close();
        }

        removeAll(join(dataDir, COMPACT_FILE));
        removeAll(join(dataDir, `${COMPACT_FILE}.partial`));
        removeAll(join(dataDir, `${CLEANUP_COPY}.partial`));
    }
}

/**
 * What a start does before the maintenance: a record left `running` was stopped (the phone or the app went away), and
 * says so; partial files go; copies older than 14 days go. Answers what to log.
 */
export function tidyAtStart(dataDir: string, now = Date.now()): string[] {
    const said: string[] = [];
    const last = readLast(dataDir);

    if (last?.state === "running") {
        writeLast(dataDir, {
            ...last,
            state: "stopped",
            endedAt: now,
            afterBytes: databaseBytes(join(dataDir, DATABASE)),
            error: `pi-phone stopped during the cleanup's ${last.step ?? "start"}. The database is as its last finished step left it${last.copy === undefined ? "" : `; the copy from before it is ${CLEANUP_COPY}`}.`,
        });
        said.push(`The database cleanup begun ${new Date(last.startedAt).toISOString()} was stopped during its ${last.step ?? "start"}.`);
    }

    for (const partial of [`${CLEANUP_COPY}.partial`, `${COMPACT_FILE}.partial`, COMPACT_FILE]) {
        if (existsSync(join(dataDir, partial))) {
            removeAll(join(dataDir, partial));
            said.push(`Removed ${partial}, left by a cleanup that did not finish.`);
        }
    }

    for (const copy of [CLEANUP_COPY, RESTORE_ASIDE]) {
        const path = join(dataDir, copy);

        if (existsSync(path) && now - statSync(path).mtimeMs > COPY_DAYS * DAY_MS) {
            rmSync(path, { force: true });
            rmSync(`${path}-wal`, { force: true });
            said.push(`Removed ${copy} (${COPY_DAYS} days old).`);
        }
    }

    return said;
}

/** Ask the next start to put the copy from before the cleanup back (Menu › Storage). */
export function requestRestoreCopy(dataDir: string, by: string, now = Date.now()): void {
    if (!existsSync(join(dataDir, CLEANUP_COPY))) {
        throw new Error("There is no copy from before a cleanup to go back to.");
    }

    writeJson(join(dataDir, RESTORE_REQUEST), { by, at: now });
}

export function restoreRequested(dataDir: string): boolean {
    return existsSync(join(dataDir, RESTORE_REQUEST));
}

export function cancelRestoreCopy(dataDir: string): boolean {
    const there = restoreRequested(dataDir);

    rmSync(join(dataDir, RESTORE_REQUEST), { force: true });

    return there;
}

/**
 * At a start, before anything opens the database: put the copy from before the cleanup in its place, the database there
 * now (with its log) set aside as `pocket.sqlite.before-restore`. The last cleanup's record no longer marks sessions
 * purged: the copy has their rows. Answers what to log, or undefined when nothing was asked.
 */
export function restoreCopyIfRequested(dataDir: string): string | undefined {
    if (!restoreRequested(dataDir)) {
        return undefined;
    }

    rmSync(join(dataDir, RESTORE_REQUEST), { force: true });
    const file = join(dataDir, DATABASE);
    const copy = join(dataDir, CLEANUP_COPY);

    if (!existsSync(copy) || !existsSync(file)) {
        return `Did not go back to the copy from before the cleanup: ${existsSync(copy) ? DATABASE : CLEANUP_COPY} is not there.`;
    }

    removeAll(join(dataDir, RESTORE_ASIDE));
    renameSync(file, join(dataDir, RESTORE_ASIDE));

    if (existsSync(`${file}-wal`)) {
        renameSync(`${file}-wal`, join(dataDir, `${RESTORE_ASIDE}-wal`));
    }

    rmSync(`${file}-shm`, { force: true });
    renameSync(copy, file);
    // The session search's index (PP-588) read entries the copy does not have, and new ones will take their ids: it is
    // made again from the copy, in the build's paced batches.
    rmSync(join(dataDir, SEARCH_FOLDER), { recursive: true, force: true });
    const last = readLast(dataDir);

    if (last !== undefined) {
        writeLast(dataDir, { ...last, synced: true, purge: undefined, error: `${last.error === undefined ? "" : `${last.error} `}Went back to the copy from before this cleanup.` });
    }

    return `Went back to the copy from before the cleanup; the database that was there is ${RESTORE_ASIDE} (removed after ${COPY_DAYS} days).`;
}
