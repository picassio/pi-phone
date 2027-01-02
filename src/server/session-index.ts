/**
 * The full-text index of every session's messages (PP-588): `session_search` finds old sessions by what was said in
 * them, Pi's answers, the tools Pi called (names, commands, paths) and the start of what they gave back.
 *
 * It is SQLite FTS5 in a file of its own (`<data>/search/sessions.fts.sqlite`), apart from Pi Durable's `pocket.sqlite`,
 * and it holds text only: no images, no base64, no thinking. It is contentless (`content=''`): the words are indexed, the
 * text is not kept; a hit's snippet is made from the entry read again from the storage. Each row is one part of an
 * entry: (conversation, entry, part, time, kind, role, person, tool, folder).
 *
 * `SessionIndexer` builds and keeps it up to date in small batches, each one short read of the storage through Pi
 * Durable's API (`IndexSource`, never SQL on `pocket.sqlite`) and one short write here, paced to a small share of one
 * core (`indexPace`): less still while Pi works. Each conversation's high-water mark (the last entry read) is kept with
 * its rows, in the same transaction, so a build resumes where it stopped after a restart. A lost or corrupt index file
 * is made again from nothing; the storage is never touched.
 *
 * A conversation that gets entries is kept in `pending` until the build has read them (PP-594): a restart (an app update)
 * reads only those, and counts every other conversation with a mark read at once. Before, a start checked every
 * conversation again, one read of the storage each, paced: the count fell to what it had checked ("652 of 1197") and
 * rose a few a minute while Pi worked.
 */
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import type { EntryRecord } from "@earendil-works/pi-durable";
import { FILE_BLOCK, FROM_PREFIX, SHELL_ENTRY, type ShellData, VOICE_ENTRY, type VoiceData, WIKI_BLOCK } from "./entry-format.ts";
import { countWork } from "./work.ts";

/** The index's folder in the data folder, and its file there. */
export const SEARCH_FOLDER = "search";
export const SEARCH_FILE = "sessions.fts.sqlite";
/** Bumped when what a row holds changes: an index of another version is made again. */
const VERSION = "1";

/** What a row is: words (a person's, Pi's), a tool call, a tool's output, or a compaction's summary. */
export type RowKind = "text" | "tool_use" | "tool_result" | "summary";
export const ROW_KINDS: readonly RowKind[] = ["text", "tool_use", "tool_result", "summary"];
/** Who it comes from: a person (their messages, their `!` commands), Pi, or a tool. */
export type RowRole = "person" | "pi" | "tool";
export const ROW_ROLES: readonly RowRole[] = ["person", "pi", "tool"];

/** The most characters of a message indexed, and of a tool call's arguments and a tool's output ("short tool output"). */
export const TEXT_CHARS = 8000;
export const CALL_CHARS = 1000;
export const OUTPUT_CHARS = 1000;

/** One part of an entry, as indexed. */
export type IndexRow = {
    /** Its place among the entry's rows: the same entry gives the same rows in the same order. */
    part: number;
    kind: RowKind;
    role: RowRole;
    /** The person's id, for a person's row; "" otherwise. */
    who: string;
    /** The tool's name, for a call or its output; "" otherwise. */
    tool: string;
    /** When, in ms. */
    at: number;
    text: string;
};

type Part = { type: string; text?: string; name?: string; arguments?: unknown; data?: unknown; pocketMedia?: unknown };
type ModelMessage = { role?: string; content?: string | Part[]; toolName?: string; timestamp?: number };

const cut = (text: string, max: number) => (text.length > max ? text.slice(0, max) : text);

/**
 * The words of a message's content: its text parts, without files sent along (their names stay), wiki pages, and the
 * lines that name pictures kept as files (PP-587: a picture is no words).
 */
function wordsOf(content: string | Part[] | undefined): string {
    const parts =
        typeof content === "string" ? [content] : (content ?? []).flatMap((part) => (part.type === "text" && typeof part.text === "string" && part.pocketMedia === undefined ? [part.text] : []));

    return parts
        .filter((text) => !text.startsWith(WIKI_BLOCK))
        .map((text) => (text.startsWith(FILE_BLOCK) ? (/^<file name="([^"]*)"/.exec(text)?.[1] ?? "") : text))
        .join("\n")
        .trim();
}

/** A tool call's arguments as words: each string value and key, none of the JSON's punctuation that says nothing. */
function argumentWords(value: unknown): string {
    if (typeof value === "string") {
        return value;
    }

    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }

    if (Array.isArray(value)) {
        return value.map(argumentWords).join(" ");
    }

    if (value !== null && typeof value === "object") {
        return Object.entries(value as Record<string, unknown>)
            .map(([key, each]) => `${key} ${argumentWords(each)}`)
            .join(" ");
    }

    return "";
}

/**
 * The rows of an entry: a person's message, Pi's words and each of its tool calls, a tool's output, a compaction's
 * summary, a `!` command and its output, what was said in a voice call. Other entries (the system prompt, resets,
 * bookkeeping) give none. `who`: the person who wrote it, from the conversation's authors document. `at`: the time to
 * give a row whose message has none.
 */
export function rowsOfEntry(entry: EntryRecord, who: string | undefined, at: number): IndexRow[] {
    const rows: Omit<IndexRow, "part">[] = [];
    const message = entry.model?.[0] as ModelMessage | undefined;
    const time = typeof message?.timestamp === "number" ? message.timestamp : at;

    switch (entry.kind) {
        case "pi.user": {
            // The speaker's prefix when several people share the app: who wrote it is in `who`.
            const text = wordsOf(message?.content).replace(FROM_PREFIX, "");

            if (text !== "") {
                rows.push({ kind: "text", role: "person", who: who ?? "", tool: "", at: time, text: cut(text, TEXT_CHARS) });
            }

            break;
        }
        case "pi.assistant": {
            const content = typeof message?.content === "string" ? [{ type: "text", text: message.content }] : (message?.content ?? []);
            const text = wordsOf(content);

            if (text !== "") {
                rows.push({ kind: "text", role: "pi", who: "", tool: "", at: time, text: cut(text, TEXT_CHARS) });
            }

            for (const part of content) {
                if (part.type === "toolCall" && typeof part.name === "string") {
                    rows.push({ kind: "tool_use", role: "pi", who: "", tool: part.name, at: time, text: cut(`${part.name} ${argumentWords(part.arguments)}`, CALL_CHARS) });
                }
            }

            break;
        }
        case "pi.tool-result": {
            const text = wordsOf(message?.content);

            if (text !== "") {
                rows.push({ kind: "tool_result", role: "tool", who: "", tool: message?.toolName ?? "", at: time, text: cut(text, OUTPUT_CHARS) });
            }

            break;
        }
        case "pi.compaction": {
            const text = wordsOf(message?.content);

            if (text !== "") {
                rows.push({ kind: "summary", role: "pi", who: "", tool: "", at: time, text: cut(text, TEXT_CHARS) });
            }

            break;
        }
        case SHELL_ENTRY: {
            const data = entry.data as ShellData | undefined;

            if (typeof data?.command === "string") {
                rows.push({ kind: "tool_use", role: "person", who: data.by ?? who ?? "", tool: "shell", at, text: cut(data.command, CALL_CHARS) });

                if (typeof data.output === "string" && data.output.trim() !== "") {
                    rows.push({ kind: "tool_result", role: "tool", who: "", tool: "shell", at, text: cut(data.output.trim(), OUTPUT_CHARS) });
                }
            }

            break;
        }
        case VOICE_ENTRY: {
            const data = entry.data as VoiceData | undefined;

            for (const turn of data?.turns ?? []) {
                if (typeof turn.text === "string" && turn.text.trim() !== "") {
                    rows.push({
                        kind: "text",
                        role: turn.speaker === "you" ? "person" : "pi",
                        who: turn.speaker === "you" ? (data?.by ?? who ?? "") : "",
                        tool: "",
                        at,
                        text: cut(turn.text.trim(), TEXT_CHARS),
                    });
                }
            }

            break;
        }
        default:
            break;
    }

    return rows.map((row, part) => ({ ...row, part }));
}

// ─── Queries ───

/** A query's terms: words and "quoted phrases", each lowercased without diacritics; a word ending in * is a prefix. */
export type Terms = { terms: { text: string; prefix: boolean }[]; any: boolean };

/** The terms of what Pi searches for. A lone OR between words makes any of them match; otherwise all must. */
export function termsOf(query: string): Terms {
    const terms: { text: string; prefix: boolean }[] = [];
    let any = false;

    for (const match of query.matchAll(/"([^"]*)"|(\S+)/g)) {
        if (match[2] === "OR") {
            any = true;
            continue;
        }

        const raw = match[1] ?? match[2] ?? "";
        const prefix = match[1] === undefined && raw.endsWith("*") && raw.length > 1;
        const text = fold(prefix ? raw.slice(0, -1) : raw)
            .replace(/[^\p{L}\p{N}]+/gu, " ")
            .trim();

        if (text !== "") {
            terms.push({ text, prefix });
        }
    }

    return { terms, any };
}

/**
 * The FTS5 query for `terms`: each term a quoted string (a phrase of its words, as FTS5 reads it), so nothing Pi writes
 * is FTS5's syntax; a prefix gets `*`. Undefined when there is nothing to find.
 */
export function ftsQuery({ terms, any }: Terms): string | undefined {
    if (terms.length === 0) {
        return undefined;
    }

    return terms.map((term) => `"${term.text.replace(/"/g, '""')}"${term.prefix ? "*" : ""}`).join(any ? " OR " : " ");
}

/** Text lowercased without diacritics, one character for each (so places in it are places in the text): as FTS5 reads it. */
export function fold(text: string): string {
    let out = "";

    for (const char of text) {
        const base = char === "đ" || char === "Đ" ? "d" : (char.normalize("NFD")[0] ?? char).toLowerCase();

        out += base.length === char.length ? base : char;
    }

    return out;
}

/** Whether `text` holds the terms (all, or any): the scan where the index has not reached yet. */
export function matches(text: string, { terms, any }: Terms): boolean {
    if (terms.length === 0) {
        return false;
    }

    const folded = fold(text).replace(/[^\p{L}\p{N}]+/gu, " ");
    const has = (term: { text: string; prefix: boolean }) =>
        term.prefix ? new RegExp(`(^| )${escapeRegExp(term.text)}`).test(folded) : ` ${folded} `.includes(` ${term.text} `);

    return any ? terms.some(has) : terms.every(has);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** A line of `text` around the first place a term is, at most `max` characters, `…` where it is cut. */
export function snippetOf(text: string, { terms }: Terms, max = 240): string {
    const flat = text.replace(/\s+/g, " ").trim();
    const folded = fold(flat);
    const at = terms.map((term) => folded.indexOf(term.text.split(" ")[0] ?? term.text)).filter((place) => place >= 0);
    const first = at.length === 0 ? 0 : Math.min(...at);
    const start = Math.max(0, Math.min(first - Math.floor(max / 3), flat.length - max));
    const piece = flat.slice(start, start + max);

    return `${start > 0 ? "…" : ""}${piece}${start + max < flat.length ? "…" : ""}`;
}

// ─── The index file ───

/** What a search asks of the index, every part optional but the query. */
export type IndexQuery = {
    fts: string;
    /** Only these conversations; absent: any. */
    conversations?: readonly number[];
    since?: number;
    until?: number;
    kind?: RowKind;
    role?: RowRole;
    who?: string;
    /** A folder and what is under it. */
    folder?: string;
    /** Only entries from this id on, and up to this one (Total Recall, PP-651: one conversation's range). */
    minEntry?: number;
    maxEntry?: number;
    /** Leave out rows of this kind, and of these tools. */
    notKind?: RowKind;
    notTools?: readonly string[];
    /** Newest entry first, instead of best first. */
    newest?: boolean;
    limit: number;
};

/** A row found, without its text (the index keeps none). */
export type IndexHit = { conversation: number; entry: number; part: number; at: number; kind: RowKind; role: RowRole; who: string; tool: string; folder: string };
/** A row of one conversation, for its facts and its sketch. */
export type IndexedRow = Omit<IndexHit, "conversation" | "folder"> & { size: number };

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS marks (conversation INTEGER PRIMARY KEY, entry INTEGER NOT NULL) STRICT;
CREATE TABLE IF NOT EXISTS pending (conversation INTEGER PRIMARY KEY) STRICT;
CREATE TABLE IF NOT EXISTS rows (
    id INTEGER PRIMARY KEY,
    conversation INTEGER NOT NULL,
    entry INTEGER NOT NULL,
    part INTEGER NOT NULL,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    role TEXT NOT NULL,
    who TEXT NOT NULL,
    tool TEXT NOT NULL,
    folder TEXT NOT NULL,
    size INTEGER NOT NULL
) STRICT;
CREATE INDEX IF NOT EXISTS rows_by_conversation ON rows (conversation, entry);
CREATE VIRTUAL TABLE IF NOT EXISTS words USING fts5(body, content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 2');
`;

/**
 * A write statement whose result counts come as BigInt: after a DELETE on the contentless FTS table, SQLite's last rowid
 * is past what a JavaScript number holds, and a statement reading it as a number throws.
 */
function writer(db: DatabaseSync, sql: string): StatementSync {
    const statement = db.prepare(sql);

    statement.setReadBigInts(true);

    return statement;
}

/** An error SQLite gives for a file that is not a sound database. */
export function isCorrupt(error: unknown): boolean {
    const code = (error as { errcode?: unknown } | undefined)?.errcode;

    return code === 11 || code === 26 || /malformed|not a database|file is not a database/i.test(String((error as Error | undefined)?.message ?? error));
}

/** The index file: rows and their words, and each conversation's high-water mark. Synchronous, one connection. */
export class SessionIndex {
    readonly file: string;
    readonly #log: (line: string) => void;
    #db: DatabaseSync | undefined;
    /** How many times it was made again (lost, corrupt, another version). */
    rebuilt = 0;

    constructor(file: string, log: (line: string) => void) {
        this.file = file;
        this.#log = log;
    }

    /** Open it, made again from nothing when it is corrupt or of another version. */
    open(): void {
        mkdirSync(dirname(this.file), { recursive: true });

        try {
            this.#db = this.#connect();
        } catch (error) {
            if (!isCorrupt(error) && !(error instanceof VersionError)) {
                throw error;
            }

            this.reset(error instanceof VersionError ? error.message : "it was corrupt");
        }
    }

    #connect(): DatabaseSync {
        const db = new DatabaseSync(this.file, { timeout: 5000 });

        try {
            // No fsync: the index can be made again, and a file a power cut left corrupt is (`isCorrupt`). With it, the
            // write-ahead log's checkpoints waited on the disk in the middle of a batch.
            db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = OFF;");
            db.exec(SCHEMA);
            const version = (db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value: string } | undefined)?.value;

            if (version === undefined) {
                db.prepare("INSERT INTO meta (key, value) VALUES ('version', ?)").run(VERSION);
            } else if (version !== VERSION) {
                throw new VersionError(`it is of version ${version}, not ${VERSION}`);
            }

            // An index from before `pending` (PP-594) kept no record of what changed: each conversation it has is checked
            // once, as the start before it did, in the same transaction that says it keeps the record from now on.
            if (db.prepare("SELECT value FROM meta WHERE key = 'pending'").get() === undefined) {
                db.exec("BEGIN IMMEDIATE");

                try {
                    db.exec("INSERT OR IGNORE INTO pending (conversation) SELECT conversation FROM marks");
                    db.exec("INSERT INTO meta (key, value) VALUES ('pending', '1')");
                    db.exec("COMMIT");
                } catch (error) {
                    db.exec("ROLLBACK");

                    throw error;
                }
            }

            return db;
        } catch (error) {
            db.close();

            throw error;
        }
    }

    /** Remove the file and make it again, empty: every conversation is read again. */
    reset(why: string): void {
        this.close();

        for (const suffix of ["", "-wal", "-shm"]) {
            rmSync(`${this.file}${suffix}`, { force: true });
        }

        this.rebuilt++;
        this.#log(`session search: the index is made again from nothing (${why})`);
        this.#db = this.#connect();
    }

    get #open(): DatabaseSync {
        if (this.#db === undefined) {
            throw new Error("The session index is not open.");
        }

        return this.#db;
    }

    /** Whether its file is gone (removed while open): it is made again. */
    lost(): boolean {
        return !existsSync(this.file);
    }

    /** Each conversation's high-water mark: the last entry read. */
    marks(): Map<number, number> {
        const rows = this.#open.prepare("SELECT conversation, entry FROM marks").all() as { conversation: number; entry: number }[];

        return new Map(rows.map((row) => [row.conversation, row.entry]));
    }

    /** The conversations with entries the build has not read yet, as the index last knew them. */
    pending(): Set<number> {
        const rows = this.#open.prepare("SELECT conversation FROM pending").all() as { conversation: number }[];

        return new Set(rows.map((row) => row.conversation));
    }

    /** A conversation got entries the build has not read: it stays to read after a restart until it is read. */
    markPending(conversation: number): void {
        writer(this.#open, "INSERT OR IGNORE INTO pending (conversation) VALUES (?)").run(conversation);
    }

    /** A conversation's entries are all read. */
    settle(conversation: number): void {
        writer(this.#open, "DELETE FROM pending WHERE conversation = ?").run(conversation);
    }

    /**
     * Add a batch of one conversation's rows and move its mark, in one transaction, with whether it is `pending`: not
     * `settled` (more entries after the mark, or a commit came meanwhile), a restart reads on from the mark.
     */
    write(conversation: number, folder: string, rows: readonly (IndexRow & { entry: number })[], mark: number, settled: boolean): void {
        const db = this.#open;
        const addRow = writer(db, "INSERT INTO rows (conversation, entry, part, at, kind, role, who, tool, folder, size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
        const addWords = writer(db, "INSERT INTO words (rowid, body) VALUES (?, ?)");

        db.exec("BEGIN IMMEDIATE");

        try {
            for (const row of rows) {
                const { lastInsertRowid } = addRow.run(conversation, row.entry, row.part, Math.round(row.at), row.kind, row.role, row.who, row.tool, folder, row.text.length);

                addWords.run(lastInsertRowid, row.text);
            }

            writer(db, "INSERT INTO marks (conversation, entry) VALUES (?, ?) ON CONFLICT (conversation) DO UPDATE SET entry = excluded.entry").run(conversation, mark);
            writer(db, settled ? "DELETE FROM pending WHERE conversation = ?" : "INSERT OR IGNORE INTO pending (conversation) VALUES (?)").run(conversation);
            db.exec("COMMIT");
        } catch (error) {
            db.exec("ROLLBACK");

            throw error;
        }
    }

    /** Take conversations out: their rows, their words and their marks. How many rows went. */
    forget(conversations: readonly number[]): number {
        const db = this.#open;
        let removed = 0;

        db.exec("BEGIN IMMEDIATE");

        try {
            for (const conversation of conversations) {
                writer(db, "DELETE FROM words WHERE rowid IN (SELECT id FROM rows WHERE conversation = ?)").run(conversation);
                removed += Number(writer(db, "DELETE FROM rows WHERE conversation = ?").run(conversation).changes);
                writer(db, "DELETE FROM marks WHERE conversation = ?").run(conversation);
                writer(db, "DELETE FROM pending WHERE conversation = ?").run(conversation);
            }

            db.exec("COMMIT");
        } catch (error) {
            db.exec("ROLLBACK");

            throw error;
        }

        return removed;
    }

    /** The best rows for a query, best first (FTS5's bm25). Only fixed SQL; every value Pi gives is a parameter. */
    search(query: IndexQuery): IndexHit[] {
        countWork("index.search");
        const where = ["words MATCH ?"];
        const values: SQLInputValue[] = [query.fts];

        if (query.conversations !== undefined) {
            where.push("r.conversation IN (SELECT value FROM json_each(?))");
            values.push(JSON.stringify(query.conversations));
        }

        if (query.since !== undefined) {
            where.push("r.at >= ?");
            values.push(query.since);
        }

        if (query.until !== undefined) {
            where.push("r.at < ?");
            values.push(query.until);
        }

        if (query.kind !== undefined) {
            where.push("r.kind = ?");
            values.push(query.kind);
        }

        if (query.role !== undefined) {
            where.push("r.role = ?");
            values.push(query.role);
        }

        if (query.who !== undefined) {
            where.push("r.who = ?");
            values.push(query.who);
        }

        if (query.folder !== undefined) {
            const folder = query.folder.replace(/\/+$/, "");

            where.push("(r.folder = ? OR substr(r.folder, 1, ?) = ?)");
            values.push(folder, folder.length + 1, `${folder}/`);
        }

        if (query.minEntry !== undefined) {
            where.push("r.entry >= ?");
            values.push(query.minEntry);
        }

        if (query.maxEntry !== undefined) {
            where.push("r.entry <= ?");
            values.push(query.maxEntry);
        }

        if (query.notKind !== undefined) {
            where.push("r.kind <> ?");
            values.push(query.notKind);
        }

        if (query.notTools !== undefined && query.notTools.length > 0) {
            where.push("r.tool NOT IN (SELECT value FROM json_each(?))");
            values.push(JSON.stringify(query.notTools));
        }

        values.push(query.limit);

        return this.#open
            .prepare(
                `SELECT r.conversation, r.entry, r.part, r.at, r.kind, r.role, r.who, r.tool, r.folder FROM words JOIN rows r ON r.id = words.rowid WHERE ${where.join(" AND ")} ORDER BY ${query.newest === true ? "r.entry DESC, r.part" : "bm25(words)"} LIMIT ?`,
            )
            .all(...values) as IndexHit[];
    }

    /** Every row of a conversation, oldest first: for its facts and its sketch. */
    rowsOf(conversation: number): IndexedRow[] {
        return this.#open.prepare("SELECT entry, part, at, kind, role, who, tool, size FROM rows WHERE conversation = ? ORDER BY entry, part").all(conversation) as IndexedRow[];
    }

    /** How many rows it holds. */
    count(): number {
        return Number((this.#open.prepare("SELECT count(*) AS n FROM rows").get() as { n: number }).n);
    }

    /** Its size on disk, with its write-ahead log. */
    bytes(): number {
        return ["", "-wal"].reduce((sum, suffix) => sum + (existsSync(`${this.file}${suffix}`) ? statSync(`${this.file}${suffix}`).size : 0), 0);
    }

    /** Fold its write-ahead log into the file and make the FTS index's segments fewer: after a build. */
    tidy(): void {
        this.#open.exec("INSERT INTO words (words) VALUES ('optimize'); PRAGMA wal_checkpoint(TRUNCATE);");
    }

    close(): void {
        this.#db?.close();
        this.#db = undefined;
    }
}

class VersionError extends Error {}

// ─── Building it ───

/** A turn of the event loop: timers and requests run. */
const turn = () => new Promise<void>((resolve) => setImmediate(resolve));

/** A conversation to index: its folder, where its own entries start (a fork's after the entry it forked at), and how soon. */
export type IndexTarget = { id: number; folder: string; start: number; order: number };

/** What the indexer reads, through Pi Durable's API: never SQL on its file. */
export interface IndexSource {
    /** The conversations to index: every session (archived too), every subagent (retired too). */
    conversations(): IndexTarget[];
    /**
     * Up to `limit` entries after `after`, oldest first, one read: those of this conversation (a fork's history before it
     * forked is its origin's), the last one read, whosever it is, and whether more come after it.
     */
    entries(id: number, after: number, limit: number): Promise<{ items: readonly EntryRecord[]; last: number | undefined; more: boolean }>;
    /** Who wrote each person's message, by entry id. */
    authors(id: number): Promise<Readonly<Record<string, string>>>;
    /** Whether Pi works anywhere now: the build goes slower. */
    busy(): boolean;
}

/** How the build is paced: a small share of one core, less while Pi works. Tests change it. */
export const indexPace = {
    /** After the app opens, before the first batch. */
    startMs: 60_000,
    /**
     * Entries in one read, at most. A read that took longer than `readMs` halves the next (to one entry): tool results
     * with pictures are megabytes each, and they come together; one that took a quarter of it doubles the next again.
     */
    batch: 48,
    readMs: 40,
    /** The share of the time the build works, when nothing else runs and while Pi works. */
    idleDuty: 0.2,
    busyDuty: 0.05,
    /** The shortest pause between batches, idle and busy. */
    idleGapMs: 100,
    busyGapMs: 2000,
    /** After an error. */
    retryMs: 60_000,
};

/** What the build measured: for its tests and the bench. */
export type IndexStats = {
    batches: number;
    entries: number;
    rows: number;
    textChars: number;
    readMs: number;
    writeMs: number;
    longestReadMs: number;
    longestWriteMs: number;
    /** Reads and writes that took longer than `indexPace.readMs`. */
    slowReads: number;
    slowWrites: number;
    /** Time spent in batches, and since the first one began. */
    workMs: number;
    startedAt: number | undefined;
};

/** Builds the index and keeps it up to date (`indexPace`), and catches one conversation up when Pi asks about it. */
export class SessionIndexer {
    readonly index: SessionIndex;
    readonly #source: IndexSource;
    readonly #log: (line: string) => void;
    /** Conversations with entries the index may not have, and how soon each (higher first). */
    readonly #queue = new Map<number, number>();
    /** Bumped when a conversation gets entries while a batch of it runs: it stays queued. */
    readonly #changed = new Map<number, number>();
    #marks = new Map<number, number>();
    /** What the index file keeps as `pending`: conversations with a mark and entries after it not read yet. */
    #pending = new Set<number>();
    #targets = new Map<number, IndexTarget>();
    #timer: NodeJS.Timeout | undefined;
    /** A batch of the build runs: a commit meanwhile arms no other. */
    #ticking = false;
    /** Entries in the next read: `indexPace.batch`, less after slow reads. */
    #batch = 0;
    #running: Promise<unknown> = Promise.resolve();
    #closed = false;
    #started = false;
    /** Every queued conversation was read, and what is no longer known taken out, since the last change. */
    #passed = false;
    readonly stats: IndexStats = { batches: 0, entries: 0, rows: 0, textChars: 0, readMs: 0, writeMs: 0, longestReadMs: 0, longestWriteMs: 0, slowReads: 0, slowWrites: 0, workMs: 0, startedAt: undefined };

    constructor(index: SessionIndex, source: IndexSource, log: (line: string) => void) {
        this.index = index;
        this.#source = source;
        this.#log = log;
    }

    /** Open the index and start the build after `indexPace.startMs`. */
    start(): void {
        this.index.open();
        this.#reload();
        this.#started = true;
        this.#schedule(indexPace.startMs);
    }

    /**
     * The marks the index holds, and the queue: every conversation without a mark, and those `pending` (PP-594); the
     * others are up to date at once. What was queued before (a commit before the index opened) stays, kept as pending.
     */
    #reload(): void {
        this.#marks = this.index.marks();
        this.#pending = this.index.pending();
        this.#targets = new Map(this.#targetsNow().map((target) => [target.id, target]));
        this.#passed = false;

        for (const id of this.#queue.keys()) {
            this.#keepPending(id);
        }

        for (const target of this.#targets.values()) {
            if (!this.#marks.has(target.id) || this.#pending.has(target.id)) {
                this.#queue.set(target.id, target.order);
            }
        }
    }

    /** Every conversation to index, read again: as many as there are sessions and subagents, so counted (PP-727). */
    #targetsNow(): IndexTarget[] {
        countWork("index.targets");

        return this.#source.conversations();
    }

    /** Keep in the index file that a conversation with a mark has entries to read: a restart reads them. */
    #keepPending(id: number): void {
        if (this.#marks.has(id) && !this.#pending.has(id)) {
            this.index.markPending(id);
            this.#pending.add(id);
        }
    }

    /** A conversation got entries (a commit): it is read again soon. */
    changed(id: number): void {
        if (this.#closed) {
            return;
        }

        this.#changed.set(id, (this.#changed.get(id) ?? 0) + 1);
        this.#queue.set(id, this.#targets.get(id)?.order ?? Date.now());

        // Kept at once, before the build reads it: an update may stop the app before then. Before the index opens, the
        // start keeps it (`#reload`). A commit's listener must not throw: a corrupt index is made again by the build.
        if (this.#started) {
            try {
                this.#keepPending(id);
            } catch (error) {
                this.#log(`session search: a change not kept: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        // The pass this ends takes out what is no longer known, as the first did.
        this.#passed = false;

        if (this.#started && this.#timer === undefined && !this.#ticking) {
            this.#schedule(this.#source.busy() ? indexPace.busyGapMs : indexPace.idleGapMs);
        }
    }

    #schedule(ms: number): void {
        if (this.#closed) {
            return;
        }

        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => {
            this.#timer = undefined;
            void this.#tick();
        }, ms);
        this.#timer.unref();
    }

    /** One batch, then the pause that keeps the build to its share of the time. */
    async #tick(): Promise<void> {
        const started = performance.now();
        let more: boolean;

        this.#ticking = true;

        try {
            more = await this.#exclusive(() => this.#step(undefined));
        } catch (error) {
            if (isCorrupt(error)) {
                this.index.reset("it was corrupt");
                this.#reload();
                this.#schedule(indexPace.idleGapMs);

                return;
            }

            this.#log(`session search: the index's build stopped a while: ${error instanceof Error ? error.message : String(error)}`);
            this.#schedule(indexPace.retryMs);

            return;
        } finally {
            this.#ticking = false;
        }

        if (!more) {
            return;
        }

        const busy = this.#source.busy();
        const duty = busy ? indexPace.busyDuty : indexPace.idleDuty;
        const spent = performance.now() - started;

        this.#schedule(Math.max(busy ? indexPace.busyGapMs : indexPace.idleGapMs, (spent * (1 - duty)) / duty));
    }

    /** Batches of the index, one at a time: the build's, and the catch-up Pi asks for. */
    #exclusive<T>(work: () => Promise<T>): Promise<T> {
        const next = this.#running.then(work, work);

        this.#running = next.catch(() => {});

        return next;
    }

    /**
     * One batch: of `only`, or of the queued conversation to go first. True while there is more to do. A lost index is
     * made again first, and every conversation queued again.
     */
    async #step(only: number | undefined): Promise<boolean> {
        if (this.#closed) {
            return false;
        }

        if (this.index.lost()) {
            this.index.reset("its file was gone");
            this.#reload();
        }

        const id = only ?? this.#next();

        if (id === undefined) {
            if (!this.#passed) {
                this.#passed = true;
                this.#sweep();
            }

            return false;
        }

        const target = this.#targets.get(id) ?? this.#targetsNow().find((each) => each.id === id);

        if (target === undefined) {
            this.#queue.delete(id);

            return this.#queue.size > 0;
        }

        this.#targets.set(id, target);

        const began = performance.now();
        const version = this.#changed.get(id) ?? 0;
        const after = this.#marks.get(id) ?? target.start;
        const readStart = performance.now();
        const batch = Math.max(1, Math.min(indexPace.batch, this.#batch || indexPace.batch));
        const { items, last, more } = await this.#source.entries(id, after, batch);
        const readMs = performance.now() - readStart;

        countWork("index.read");
        countWork("index.entries", items.length);

        this.#batch = readMs > indexPace.readMs ? Math.max(1, Math.floor(batch / 2)) : readMs < indexPace.readMs / 4 ? Math.min(indexPace.batch, batch * 2) : batch;
        const authors = items.some((entry) => entry.kind === "pi.user") ? await this.#source.authors(id) : {};

        if (this.#closed) {
            return false;
        }

        const rows: (IndexRow & { entry: number })[] = [];
        let at = 0;

        for (const entry of items) {
            for (const row of rowsOfEntry(entry, authors[String(entry.id)], at)) {
                rows.push({ ...row, entry: Number(entry.id) });
                at = row.at;
            }
        }

        const writeStart = performance.now();
        const done = !more;
        // Read to its end, and no commit came meanwhile: it leaves the queue and `pending`.
        const settled = done && (this.#changed.get(id) ?? 0) === version;
        const wrote = (last !== undefined && this.#marks.get(id) !== last) || !this.#marks.has(id);

        if (last !== undefined && this.#marks.get(id) !== last) {
            countWork("index.write");
            countWork("index.rows", rows.length);
            this.index.write(id, target.folder, rows, last, settled);
            this.#marks.set(id, last);
        } else if (!this.#marks.has(id)) {
            // Nothing in it yet: marked where its own entries start, so it counts as read.
            countWork("index.write");
            this.index.write(id, target.folder, [], after, settled);
            this.#marks.set(id, after);
        } else if (settled && this.#pending.has(id)) {
            this.index.settle(id);
        }

        const writeMs = performance.now() - writeStart;

        if (settled) {
            this.#queue.delete(id);
            this.#pending.delete(id);
        } else if (wrote) {
            // The write above kept it as pending, in its transaction.
            this.#pending.add(id);
        } else {
            // Kept by `changed` already: written again only if it was not.
            this.#keepPending(id);
        }

        const stats = this.stats;

        stats.startedAt ??= Date.now();
        stats.batches++;
        stats.entries += items.length;
        stats.rows += rows.length;
        stats.textChars += rows.reduce((sum, row) => sum + row.text.length, 0);
        stats.readMs += readMs;
        stats.writeMs += writeMs;
        stats.longestReadMs = Math.max(stats.longestReadMs, readMs);
        stats.longestWriteMs = Math.max(stats.longestWriteMs, writeMs);
        stats.slowReads += readMs > indexPace.readMs ? 1 : 0;
        stats.slowWrites += writeMs > indexPace.readMs ? 1 : 0;
        stats.workMs += performance.now() - began;

        if (this.#queue.size === 0 && !this.#passed) {
            this.#passed = true;
            this.#sweep();
        }

        return only === undefined ? this.#queue.size > 0 : !done;
    }

    /** The queued conversation to go first: the most recent. */
    #next(): number | undefined {
        let best: number | undefined;
        let order = -Infinity;

        for (const [id, each] of this.#queue) {
            if (each > order) {
                best = id;
                order = each;
            }
        }

        return best;
    }

    /** Rows of conversations no longer known (removed for good), taken out: once each pass. */
    #sweep(): void {
        const known = new Set(this.#targetsNow().map((target) => target.id));
        const gone = [...this.#marks.keys()].filter((id) => !known.has(id));

        if (gone.length > 0) {
            this.forget(gone);
        }
    }

    /** Take conversations out of the index (PP-573's removal for good calls it through `SessionSearch.forgetSessions`). */
    forget(ids: readonly number[]): number {
        for (const id of ids) {
            this.#queue.delete(id);
            this.#marks.delete(id);
            this.#pending.delete(id);
            this.#targets.delete(id);
        }

        return this.index.forget(ids);
    }

    /**
     * Catch conversations up now (Pi asks about them), up to `maxEntries` entries in all, in batches as the build reads
     * them. True when each is up to date.
     */
    async catchUp(ids: readonly number[], maxEntries: number): Promise<boolean> {
        let read = 0;
        let complete = true;

        for (const id of ids) {
            if (!this.#queue.has(id) && this.#marks.has(id)) {
                continue;
            }

            let more = true;

            while (more && read < maxEntries) {
                const before = this.stats.entries;

                more = await this.#exclusive(() => this.#step(id));
                read += this.stats.entries - before + 1;
                // The storage's reads resolve at once: between batches the server answers others.
                await turn();
            }

            complete &&= !more;
        }

        return complete;
    }

    /** Whether a conversation is up to date in the index. */
    upToDate(id: number): boolean {
        return this.#marks.has(id) && !this.#queue.has(id);
    }

    /** How far the build has got: conversations up to date of those known. */
    progress(): { done: number; total: number } {
        const total = this.#targets.size;
        let done = 0;

        for (const id of this.#targets.keys()) {
            if (this.upToDate(id)) {
                done++;
            }
        }

        return { done, total };
    }

    /** Build until nothing is queued, unpaced: for tests and the bench. */
    async drain(): Promise<void> {
        while (await this.#exclusive(() => this.#step(undefined))) {
            await turn();
        }
    }

    /** Stop the build, wait for the batch that runs, and close the index. */
    async close(): Promise<void> {
        this.#closed = true;
        clearTimeout(this.#timer);
        await this.#running;
        this.index.close();
    }
}
