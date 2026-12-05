/**
 * The maintenance's step that moves the pictures still in the database out of it (PP-587, the owner's decision of
 * 2026-12-05): once, in the cleanup the owner schedules for a start (`db-maintenance.ts`, PP-573), after the old images
 * were slimmed to lines (T1c) and before the compaction, so one copy and one `VACUUM INTO` serve both.
 *
 * Each image part of an entry becomes a file and a text part that names it, as new pictures do (`media-store.ts`):
 * - a conversation on the phone: `<data>/media/<aa>/<sha256>.<ext>`;
 * - a conversation on a machine: the outbox, `<data>/media-outbox/<machine id>/…`, which `media-sync.ts` pushes to the
 *   machine once the app is open and the machine answers (none is reached from here: nothing else runs yet). A `read`
 *   names the file it read there, so the push can check it and send nothing;
 * - a machine gone from pi-phone: the phone's media folder, for good.
 *
 * Which place is whose: the plan carries each session's and subagent's folder (`cwdOf` when the owner scheduled it); a
 * conversation it does not name takes its owner's or its fork parent's, else the phone's.
 *
 * Nothing else has the database open (it runs before Pi Durable opens it), so the only cost of a transaction is the
 * time; they are still a few megabytes each, so the starting screen shows progress and a stop loses one batch at most.
 * Files are on the disk (flushed) before the transaction that names them commits: a stop leaves files no entry names,
 * never an entry naming a file that is not there, and the next run finds those files and uses them. A run again
 * changes nothing: the entries hold no image parts any more. Before each batch, the phone must have room for it and
 * 512 MB more; if not, it stops there, with what it moved moved and the rest as it was.
 *
 * Then the sweep: a file of the media folder or the outbox that no entry names any more (its session purged, its picture
 * slimmed to a line, a batch a stop left uncommitted) goes, once it is a day old (a file just written may wait for the
 * commit that names it). Files on machines stay: nothing reaches them from here.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { machinePaths } from "./machine-paths.ts";
import {
    candidateOnMachine,
    isImagePart,
    isMediaPart,
    lineFor,
    MEDIA_FOLDER,
    type MediaPart,
    type MediaRef,
    mediaRelative,
    OUTBOX_FOLDER,
    pictureSize,
    writeDurably,
} from "./media-store.ts";

/** What the plan says of places: each conversation's folder (`cwd`), and the machines pi-phone has. */
export type MediaMovePlan = {
    /** Conversation id → its `cwd` (`machine:<id>:<path>` on a machine); the phone's are left out. */
    places: Record<string, string>;
    machines: Record<string, { name: string; home: string; windows: boolean }>;
};

export type MediaMoveResult = {
    entries: number;
    images: number;
    /** The base64 the entries no longer hold. */
    base64Bytes: number;
    /** Files written in the phone's media folder. */
    phone: { files: number; bytes: number };
    /** Files written in the outbox, by machine id, to push. */
    machines: Record<string, { files: number; bytes: number }>;
    /** Pictures whose file was there already (the same picture again, or a run that stopped before). */
    reused: number;
    transactions: number;
    longestTransactionMs: number;
    /** Why it stopped before the end. */
    stopped?: string;
    /** Files no entry names any more, removed from the phone. */
    swept: { files: number; bytes: number };
};

type Row = Record<string, unknown>;
type Message = { role?: string; toolCallId?: string; toolName?: string; content?: unknown };
type Record_ = { kind?: string; model?: Message[] };

const BATCH_BYTES = 8 * 1024 * 1024;
/** A file no entry names waits this long before the sweep removes it. */
const SWEEP_AFTER_MS = 24 * 60 * 60 * 1000;
const SPARE_BYTES = 512 * 1024 * 1024;
const PREFIX = "machine:";

function placeOf(cwd: string): { machine: string; path: string } | undefined {
    if (!cwd.startsWith(PREFIX)) {
        return undefined;
    }

    const rest = cwd.slice(PREFIX.length);
    const colon = rest.indexOf(":");

    return colon <= 0 ? undefined : { machine: rest.slice(0, colon), path: rest.slice(colon + 1) };
}

/** Each conversation's place: its own, else its owner's (subagents, helpers) or its fork parent's, else the phone. */
function placesOf(database: DatabaseSync, plan: MediaMovePlan): (conversation: number) => { machine: string; path: string } | undefined {
    const up = new Map<number, number[]>();

    for (const row of database
        .prepare(
            "SELECT c.id AS id, coalesce(c.owner_conversation_id, t.conversation_id) AS owner, json_extract(c.record, '$.parent.conversationId') AS parent FROM conversations c LEFT JOIN tasks t ON t.id = c.owner_task_id",
        )
        .all() as Row[]) {
        up.set(Number(row.id), [row.owner, row.parent].filter((each) => each !== null && each !== undefined).map(Number));
    }

    const known = new Map<number, { machine: string; path: string } | undefined>();
    const find = (conversation: number, seen: Set<number>): { machine: string; path: string } | undefined => {
        if (known.has(conversation)) {
            return known.get(conversation);
        }

        const own = plan.places[String(conversation)];
        let place: { machine: string; path: string } | undefined;

        if (own !== undefined) {
            place = placeOf(own);
        } else {
            seen.add(conversation);

            for (const next of up.get(conversation) ?? []) {
                if (!seen.has(next)) {
                    place = find(next, seen);

                    if (place !== undefined || plan.places[String(next)] !== undefined) {
                        break;
                    }
                }
            }
        }

        known.set(conversation, place);

        return place;
    };

    return (conversation) => find(conversation, new Set());
}

/** The tool call a result answers: in the entries just before it. */
function callArguments(database: DatabaseSync, conversation: number, before: number, callId: string): Record<string, unknown> | undefined {
    const row = database.prepare("SELECT record FROM entries WHERE conversation_id = ? AND id < ? AND instr(record, ?) > 0 ORDER BY id DESC LIMIT 1").get(conversation, before, `"id":${JSON.stringify(callId)}`) as Row | undefined;

    if (row === undefined) {
        return undefined;
    }

    for (const message of (JSON.parse(String(row.record)) as Record_).model ?? []) {
        for (const block of Array.isArray(message.content) ? (message.content as { type?: string; id?: string; arguments?: Record<string, unknown> }[]) : []) {
            if (block?.type === "toolCall" && block.id === callId) {
                return block.arguments;
            }
        }
    }

    return undefined;
}

export function moveImagesToFiles(
    database: DatabaseSync,
    {
        dataDir,
        plan,
        progress = () => {},
        freeBytes,
        batchBytes = BATCH_BYTES,
        now = Date.now(),
    }: {
        dataDir: string;
        plan: MediaMovePlan;
        progress?: (done: number, total: number) => void;
        /** The bytes free on the data folder's file system. */
        freeBytes: () => number;
        batchBytes?: number;
        /** The clock for the sweep's day. */
        now?: number;
    },
): MediaMoveResult {
    const result: MediaMoveResult = {
        entries: 0,
        images: 0,
        base64Bytes: 0,
        phone: { files: 0, bytes: 0 },
        machines: {},
        reused: 0,
        transactions: 0,
        longestTransactionMs: 0,
        swept: { files: 0, bytes: 0 },
    };
    const placeOfConversation = placesOf(database, plan);
    const last = Number((database.prepare("SELECT coalesce(max(id), 0) AS id FROM entries").get() as Row).id);
    // One row at a time, found by SQLite: only rows with an image part come to JavaScript, and one is in memory at once.
    const next = database.prepare(`SELECT id, conversation_id AS conversation, record FROM entries WHERE id > ? AND instr(record, '"type":"image"') > 0 ORDER BY id LIMIT 1`);
    const update = database.prepare("UPDATE entries SET record = ? WHERE id = ?");
    let batch: { id: number; record: string }[] = [];
    let held = 0;
    let cursor = 0;
    let shown = -1;

    const flush = () => {
        if (batch.length === 0) {
            return;
        }

        const started = performance.now();

        database.exec("BEGIN IMMEDIATE");

        try {
            for (const { id, record } of batch) {
                update.run(record, id);
            }

            database.exec("COMMIT");
        } catch (error) {
            database.exec("ROLLBACK");
            throw error;
        }

        result.transactions++;
        result.longestTransactionMs = Math.max(result.longestTransactionMs, Math.round(performance.now() - started));
        batch = [];
        held = 0;
    };

    progress(0, last);

    for (;;) {
        const row = next.get(cursor) as Row | undefined;

        if (row === undefined) {
            break;
        }

        cursor = Number(row.id);
        const text = String(row.record);

        if (Math.floor((cursor / Math.max(1, last)) * 200) !== shown) {
            shown = Math.floor((cursor / Math.max(1, last)) * 200);
            progress(cursor, last);
        }

        if (!text.includes('"type":"image"')) {
            continue;
        }

        if (held === 0) {
            const free = freeBytes();

            if (free < batchBytes + SPARE_BYTES) {
                result.stopped = `The phone has ${Math.floor(free / 1_000_000)} MB free; moving pictures out of the database needs ${Math.ceil((batchBytes + SPARE_BYTES) / 1_000_000)} MB for its next files. It stopped there: what it moved is moved, the rest stays in the database.`;
                break;
            }
        }

        const record = JSON.parse(text) as Record_;
        const conversation = Number(row.conversation);
        const place = placeOfConversation(conversation);
        const machine = place === undefined ? undefined : plan.machines[place.machine];
        let changed = false;

        for (const message of Array.isArray(record.model) ? record.model : []) {
            if (!Array.isArray(message?.content) || !(message.content as unknown[]).some(isImagePart)) {
                continue;
            }

            let candidate: string | undefined;

            if (machine !== undefined && place !== undefined && message.role === "toolResult" && message.toolName !== undefined && message.toolCallId !== undefined) {
                const args = callArguments(database, conversation, cursor, message.toolCallId);
                const paths = machinePaths(machine.windows ? { platform: "windows" } : { platform: "linux" });

                candidate =
                    args === undefined
                        ? undefined
                        : candidateOnMachine(message.toolName, args, (path) => {
                              const expanded = paths.expandHome(path, machine.home);

                              return paths.isAbsolute(expanded) ? paths.normal(expanded) : paths.resolve(place.path, expanded);
                          });
            }

            message.content = (message.content as unknown[]).map((part) => {
                if (!isImagePart(part)) {
                    return part;
                }

                const bytes = Buffer.from(part.data, "base64");
                const sha256 = createHash("sha256").update(bytes).digest("hex");
                const size = pictureSize(bytes, part.mimeType);
                const base = { v: 1 as const, sha256, mimeType: part.mimeType, bytes: bytes.length, ...(size === undefined ? {} : size) };
                let ref: MediaRef;
                let file: string;

                if (machine !== undefined && place !== undefined) {
                    file = join(dataDir, OUTBOX_FOLDER, place.machine, mediaRelative(sha256, part.mimeType));
                    ref = { ...base, store: "machine", machine: place.machine, machineName: machine.name, ...(candidate === undefined ? {} : { path: candidate }) };
                } else {
                    file = join(dataDir, MEDIA_FOLDER, mediaRelative(sha256, part.mimeType));
                    ref = { ...base, store: "media" };
                }

                if (existsSync(file)) {
                    result.reused++;
                } else {
                    writeDurably(file, bytes);

                    if (candidate !== undefined) {
                        writeDurably(`${file}.path`, Buffer.from(candidate));
                    }

                    if (ref.store === "machine") {
                        const each = (result.machines[ref.machine] ??= { files: 0, bytes: 0 });

                        each.files++;
                        each.bytes += bytes.length;
                    } else {
                        result.phone.files++;
                        result.phone.bytes += bytes.length;
                    }
                }

                changed = true;
                result.images++;
                result.base64Bytes += part.data.length;

                return { type: "text", text: lineFor(ref), pocketMedia: ref } satisfies MediaPart;
            });
        }

        if (!changed) {
            continue;
        }

        result.entries++;
        batch.push({ id: cursor, record: JSON.stringify(record) });
        held += text.length;

        if (held >= batchBytes) {
            flush();
        }
    }

    flush();
    result.swept = sweepMedia(database, dataDir, now);
    progress(last, last);

    return result;
}

/** Remove the files of the media folder and the outbox no entry names, a day old or more (see the top). */
export function sweepMedia(database: DatabaseSync, dataDir: string, now = Date.now()): { files: number; bytes: number } {
    const named = new Set<string>();

    for (const row of database.prepare(`SELECT record FROM entries WHERE instr(record, '"pocketMedia"') > 0`).iterate() as Iterable<Row>) {
        for (const message of (JSON.parse(String(row.record)) as Record_).model ?? []) {
            for (const part of Array.isArray(message?.content) ? (message.content as unknown[]) : []) {
                if (!isMediaPart(part)) {
                    continue;
                }

                const ref = part.pocketMedia;
                const relative = mediaRelative(ref.sha256, ref.mimeType);

                // The media folder holds a machine's pictures too once that machine is gone from pi-phone.
                named.add(join(MEDIA_FOLDER, relative));

                if (ref.store === "machine") {
                    named.add(join(OUTBOX_FOLDER, ref.machine, relative));
                }
            }
        }
    }

    const swept = { files: 0, bytes: 0 };
    const sweep = (folder: string) => {
        let shards: string[];

        try {
            shards = readdirSync(join(dataDir, folder));
        } catch {
            return;
        }

        for (const shard of shards) {
            let names: string[];

            try {
                names = readdirSync(join(dataDir, folder, shard));
            } catch {
                continue;
            }

            for (const name of names) {
                const file = join(folder, shard, name);
                const picture = name.endsWith(".path") ? file.slice(0, -".path".length) : name.endsWith(".part") ? undefined : file;

                if (picture !== undefined && named.has(picture)) {
                    continue;
                }

                try {
                    const stat = statSync(join(dataDir, file));

                    if (stat.isFile() && now - stat.mtimeMs >= SWEEP_AFTER_MS) {
                        rmSync(join(dataDir, file), { force: true });

                        if (!name.endsWith(".path")) {
                            swept.files++;
                            swept.bytes += stat.size;
                        }
                    }
                } catch {}
            }
        }
    };

    sweep(MEDIA_FOLDER);

    let machines: string[] = [];

    try {
        machines = readdirSync(join(dataDir, OUTBOX_FOLDER));
    } catch {}

    for (const machine of machines) {
        sweep(join(OUTBOX_FOLDER, machine));
    }

    return swept;
}
