/**
 * Saved system prompts (PP-661): each person's library of system prompts, kept in the app (Settings › System prompts),
 * each with a name, a mode (`base` or `full`, as a session's own prompt has, `system-prompt.ts`) and a text, and its
 * versions. A session never runs on one directly: choosing one copies it into the session (`SystemPromptDoc`), so a
 * later edit here changes no session; the session remembers which one, and which version, its copy came from.
 *
 * In the app's database (`app.sqlite`, as the skill library's records): a row per prompt (its id, which stays when it is
 * renamed, its person, name and current version) and a row per version (its mode and text). Every change of mode or text
 * keeps a new version; a rename keeps none. `SAVED_PROMPT_KEEP_VERSIONS` are kept, never the current one. No length limit,
 * as a session's own prompt has none. Synchronous (node:sqlite): one change ends before another starts.
 */
import type { DatabaseSync } from "node:sqlite";
import { APP_DATABASE, openAppDatabase } from "./app-database.ts";
import { HttpError } from "./errors.ts";
import type { SystemPromptMode } from "./system-prompt.ts";

export const SAVED_PROMPT_NAME_MAX = 80;
export const SAVED_PROMPT_KEEP_VERSIONS = 50;
const NOTE_MAX = 200;

/** A saved prompt as the list has it: without its text, which may be long. */
export type SavedPromptItem = { id: number; name: string; mode: SystemPromptMode; version: number; versions: number; chars: number; createdAt: number; updatedAt: number };
/** A saved prompt with its current text. */
export type SavedPrompt = SavedPromptItem & { text: string };
export type SavedPromptVersion = { n: number; at: number; note: string; mode: SystemPromptMode; chars: number };

const bad = (message: string) => new HttpError(400, message);

/** A name as given, checked: one line, 1 to 80 characters, its spaces at the ends left out. */
export function savedPromptName(value: unknown): string {
    const name = typeof value === "string" ? value.trim() : "";

    if (name === "") {
        throw bad("A saved prompt needs a name.");
    }

    if (name.length > SAVED_PROMPT_NAME_MAX || /[\r\n]/.test(name)) {
        throw bad(`A saved prompt's name is one line of ${SAVED_PROMPT_NAME_MAX} characters at most.`);
    }

    return name;
}

/** A mode and a text as given, checked: the text is not empty, and has no limit of its own. */
export function savedPromptBody(mode: unknown, text: unknown): { mode: SystemPromptMode; text: string } {
    if (mode !== "base" && mode !== "full") {
        throw bad("The mode is base or full.");
    }

    if (typeof text !== "string" || text.trim() === "") {
        throw bad("Give the prompt's text.");
    }

    return { mode, text };
}

type PromptRow = { id: number; person: string; name: string; current: number; created_at: number; updated_at: number; mode: string; text: string };

export class SavedPrompts {
    readonly #db: DatabaseSync;
    readonly #now: () => number;

    constructor(dataDir: string, { file = APP_DATABASE, now = Date.now }: { file?: string; now?: () => number } = {}) {
        this.#now = now;
        this.#db = openAppDatabase(dataDir, file);
        this.#db.exec(`
            CREATE TABLE IF NOT EXISTS pocket_saved_prompts (
                id INTEGER PRIMARY KEY AUTOINCREMENT, person TEXT NOT NULL, name TEXT NOT NULL, current INTEGER NOT NULL,
                created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
            ) STRICT;
            CREATE UNIQUE INDEX IF NOT EXISTS pocket_saved_prompts_name ON pocket_saved_prompts (person, name COLLATE NOCASE);
            CREATE TABLE IF NOT EXISTS pocket_saved_prompt_versions (
                prompt INTEGER NOT NULL, n INTEGER NOT NULL, at INTEGER NOT NULL, note TEXT NOT NULL, mode TEXT NOT NULL,
                text TEXT NOT NULL, PRIMARY KEY (prompt, n)
            ) STRICT;
        `);
    }

    close(): void {
        this.#db.close();
    }

    #rows(person: string, where = "", ...args: (string | number)[]): PromptRow[] {
        return this.#db
            .prepare(
                `SELECT p.id, p.person, p.name, p.current, p.created_at, p.updated_at, v.mode, v.text FROM pocket_saved_prompts p
                 JOIN pocket_saved_prompt_versions v ON v.prompt = p.id AND v.n = p.current WHERE p.person = ? ${where} ORDER BY p.name COLLATE NOCASE`,
            )
            .all(person, ...args) as PromptRow[];
    }

    #count(id: number): number {
        return Number((this.#db.prepare("SELECT COUNT(*) AS n FROM pocket_saved_prompt_versions WHERE prompt = ?").get(id) as { n: number }).n);
    }

    #full(row: PromptRow): SavedPrompt {
        return {
            id: Number(row.id),
            name: row.name,
            mode: row.mode as SystemPromptMode,
            version: Number(row.current),
            versions: this.#count(Number(row.id)),
            chars: row.text.length,
            createdAt: Number(row.created_at),
            updatedAt: Number(row.updated_at),
            text: row.text,
        };
    }

    /** A person's saved prompts, by name, without their texts. */
    list(person: string): SavedPromptItem[] {
        return this.#rows(person).map((row) => {
            const { text: _text, ...item } = this.#full(row);

            return item;
        });
    }

    /** One of a person's saved prompts, by id or by name (any case), or undefined. */
    find(person: string, key: number | string): SavedPrompt | undefined {
        const row = typeof key === "number" ? this.#rows(person, "AND p.id = ?", key)[0] : this.#rows(person, "AND p.name = ? COLLATE NOCASE", key.trim())[0];

        return row === undefined ? undefined : this.#full(row);
    }

    /** One of a person's saved prompts, or a 404. */
    get(person: string, key: number | string): SavedPrompt {
        const found = this.find(person, key);

        if (found === undefined) {
            throw new HttpError(404, typeof key === "number" ? "There is no such saved prompt." : `There is no saved prompt named ${key}.`);
        }

        return found;
    }

    #taken(person: string, name: string, except?: number): void {
        const other = this.find(person, name);

        if (other !== undefined && other.id !== except) {
            throw new HttpError(409, `A saved prompt is already named ${other.name}.`);
        }
    }

    /** A new saved prompt, at version 1. */
    create(person: string, given: { name: unknown; mode: unknown; text: unknown; note?: unknown }): SavedPrompt {
        const name = savedPromptName(given.name);
        const { mode, text } = savedPromptBody(given.mode, given.text);
        const at = this.#now();

        this.#taken(person, name);

        let id = 0;

        this.#write(() => {
            id = Number(
                this.#db.prepare("INSERT INTO pocket_saved_prompts (person, name, current, created_at, updated_at) VALUES (?, ?, 1, ?, ?)").run(person, name, at, at).lastInsertRowid,
            );
            this.#db.prepare("INSERT INTO pocket_saved_prompt_versions (prompt, n, at, note, mode, text) VALUES (?, 1, ?, ?, ?, ?)").run(id, at, noteOf(given.note), mode, text);
        });

        return this.get(person, id);
    }

    /**
     * Change a saved prompt: its name (no new version), and its mode and text (a new version, made current, when either
     * changed). `expect`, when given, is the version the change was made from: a newer one there is a 409, not overwritten.
     */
    update(person: string, id: number, given: { name?: unknown; mode?: unknown; text?: unknown; note?: unknown; expect?: unknown }): SavedPrompt {
        const now = this.get(person, id);

        if (given.expect !== undefined && given.expect !== null && Number(given.expect) !== now.version) {
            throw new HttpError(409, `${now.name} changed since (now version ${now.version}): read it again.`);
        }

        const name = given.name === undefined ? now.name : savedPromptName(given.name);
        const body = given.mode === undefined && given.text === undefined ? now : savedPromptBody(given.mode ?? now.mode, given.text ?? now.text);
        const changed = body.mode !== now.mode || body.text !== now.text;
        const at = this.#now();

        this.#taken(person, name, id);

        if (!changed && name === now.name) {
            return now;
        }

        this.#write(() => {
            if (changed) {
                const n = Number((this.#db.prepare("SELECT MAX(n) AS n FROM pocket_saved_prompt_versions WHERE prompt = ?").get(id) as { n: number }).n) + 1;

                this.#db.prepare("INSERT INTO pocket_saved_prompt_versions (prompt, n, at, note, mode, text) VALUES (?, ?, ?, ?, ?, ?)").run(id, n, at, noteOf(given.note), body.mode, body.text);
                this.#db.prepare("UPDATE pocket_saved_prompts SET current = ? WHERE id = ?").run(n, id);
            }

            this.#db.prepare("UPDATE pocket_saved_prompts SET name = ?, updated_at = ? WHERE id = ?").run(name, at, id);
        });
        this.#prune(id);

        return this.get(person, id);
    }

    /** A copy of a saved prompt under a new name (default "<name> (copy)", then "(copy 2)"…), at version 1. */
    duplicate(person: string, id: number, name?: unknown): SavedPrompt {
        const source = this.get(person, id);
        let next = name === undefined || name === null || name === "" ? `${source.name} (copy)` : savedPromptName(name);

        for (let n = 2; (name === undefined || name === null || name === "") && this.find(person, next) !== undefined; n++) {
            next = `${source.name} (copy ${n})`;
        }

        return this.create(person, { name: next.slice(0, SAVED_PROMPT_NAME_MAX), mode: source.mode, text: source.text, note: `Copied from ${source.name}, version ${source.version}` });
    }

    /** Delete a saved prompt and its versions. Sessions keep their copies. */
    remove(person: string, id: number): void {
        this.get(person, id);
        this.#write(() => {
            this.#db.prepare("DELETE FROM pocket_saved_prompt_versions WHERE prompt = ?").run(id);
            this.#db.prepare("DELETE FROM pocket_saved_prompts WHERE id = ?").run(id);
        });
    }

    /** The kept versions, newest first. */
    versions(person: string, id: number): SavedPromptVersion[] {
        this.get(person, id);

        return (this.#db.prepare("SELECT n, at, note, mode, length(text) AS chars FROM pocket_saved_prompt_versions WHERE prompt = ? ORDER BY n DESC").all(id) as SavedPromptVersion[]).map(
            ({ n, at, note, mode, chars }) => ({ n: Number(n), at: Number(at), note, mode, chars: Number(chars) }),
        );
    }

    /** A kept version's mode and text. */
    version(person: string, id: number, n: number): { mode: SystemPromptMode; text: string } {
        const prompt = this.get(person, id);
        const row = this.#db.prepare("SELECT mode, text FROM pocket_saved_prompt_versions WHERE prompt = ? AND n = ?").get(id, n) as { mode: SystemPromptMode; text: string } | undefined;

        if (row === undefined) {
            throw new HttpError(404, `${prompt.name} has no version ${n}.`);
        }

        return { mode: row.mode, text: row.text };
    }

    /** Bring a kept version back, as a new version: the history stays in order, and the version it replaces is kept. */
    restore(person: string, id: number, n: number): SavedPrompt {
        const kept = this.version(person, id, n);

        return this.update(person, id, { ...kept, note: `Restored version ${n}` });
    }

    /** Past `SAVED_PROMPT_KEEP_VERSIONS`, the oldest go (never the current one). */
    #prune(id: number): void {
        const current = Number((this.#db.prepare("SELECT current FROM pocket_saved_prompts WHERE id = ?").get(id) as { current: number }).current);
        const old = (this.#db.prepare("SELECT n FROM pocket_saved_prompt_versions WHERE prompt = ? ORDER BY n DESC").all(id) as { n: number }[])
            .slice(SAVED_PROMPT_KEEP_VERSIONS)
            .map(({ n }) => Number(n))
            .filter((n) => n !== current);

        for (const n of old) {
            this.#db.prepare("DELETE FROM pocket_saved_prompt_versions WHERE prompt = ? AND n = ?").run(id, n);
        }
    }

    #write(change: () => void): void {
        this.#db.exec("BEGIN IMMEDIATE");

        try {
            change();
            this.#db.exec("COMMIT");
        } catch (error) {
            this.#db.exec("ROLLBACK");

            throw error;
        }
    }
}

function noteOf(note: unknown): string {
    return typeof note === "string" ? note.trim().slice(0, NOTE_MAX) : "";
}
