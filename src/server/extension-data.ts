/**
 * Each drop-in's own data, kept for each person (PP-706, `host.data`): values by key, as JSON, in the drop-in's data
 * folder (`extension-data/<name>/people/<person>.json`), where its other files go, so removing the drop-in with its data
 * takes these too. Written whole and renamed into place, one write at a time for each file; read once, then kept. The
 * Grid (PP-701) keeps where each person put the cards of each grid here.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** What a drop-in may keep for each person: keys of letters, digits and `. _ : -`; each value small; not too many. */
const KEY = /^[A-Za-z0-9._:-]{1,128}$/;
const MAX_VALUE_BYTES = 256 * 1024;
const MAX_PERSON_BYTES = 2 * 1024 * 1024;
const MAX_KEYS = 1000;

/** A drop-in's data, as `host.data` gives it: for one person at a time, by key. */
export type DropInData = {
    get(person: string, key: string): unknown;
    set(person: string, key: string, value: unknown): void;
    remove(person: string, key: string): void;
    keys(person: string): string[];
};

export class ExtensionData {
    readonly #dataDir: string;
    readonly #people = new Map<string, Record<string, unknown>>();

    constructor(dataDir: string) {
        this.#dataDir = dataDir;
    }

    /** The data of drop-in `module` (its file's name without `.ts`). */
    of(module: string): DropInData {
        if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(module)) {
            throw new Error(`${module} is no drop-in's name.`);
        }

        const folder = join(this.#dataDir, "extension-data", module, "people");
        const fileOf = (person: string) => {
            if (!/^[A-Za-z0-9_-]{1,128}$/.test(person)) {
                throw new Error(`host.data: ${JSON.stringify(person)} is no person's id.`);
            }

            return join(folder, `${person}.json`);
        };
        const read = (person: string): Record<string, unknown> => {
            const file = fileOf(person);
            const kept = this.#people.get(file);

            if (kept !== undefined) {
                return kept;
            }

            const value = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>) : {};

            this.#people.set(file, value);

            return value;
        };
        const write = (person: string, value: Record<string, unknown>) => {
            const file = fileOf(person);
            const text = JSON.stringify(value);

            if (Buffer.byteLength(text) > MAX_PERSON_BYTES) {
                throw new Error(`host.data: ${module} keeps at most ${MAX_PERSON_BYTES / 1024 / 1024} MB for each person.`);
            }

            mkdirSync(folder, { recursive: true });
            writeFileSync(`${file}.next`, text);
            renameSync(`${file}.next`, file);
            this.#people.set(file, value);
        };
        const checkKey = (key: string) => {
            if (typeof key !== "string" || !KEY.test(key)) {
                throw new Error("host.data: a key is 1 to 128 letters, digits, . _ : or -.");
            }
        };

        return Object.freeze({
            get: (person: string, key: string) => {
                checkKey(key);

                const value = read(person)[key];

                return value === undefined ? undefined : structuredClone(value);
            },
            set: (person: string, key: string, value: unknown) => {
                checkKey(key);

                const text = JSON.stringify(value);

                if (text === undefined) {
                    throw new Error("host.data: a value is JSON (an object, a list, a string, a number, true, false or null).");
                }

                if (Buffer.byteLength(text) > MAX_VALUE_BYTES) {
                    throw new Error(`host.data: a value is at most ${MAX_VALUE_BYTES / 1024} KB.`);
                }

                const was = read(person);

                if (!(key in was) && Object.keys(was).length >= MAX_KEYS) {
                    throw new Error(`host.data: ${module} keeps at most ${MAX_KEYS} keys for each person.`);
                }

                write(person, { ...was, [key]: JSON.parse(text) as unknown });
            },
            remove: (person: string, key: string) => {
                checkKey(key);

                const was = read(person);

                if (key in was) {
                    const { [key]: _gone, ...rest } = was;

                    write(person, rest);
                }
            },
            keys: (person: string) => Object.keys(read(person)),
        });
    }

    /** Forget what is kept of `module` in memory (its data folder went with it). */
    forget(module: string): void {
        const folder = join(this.#dataDir, "extension-data", module, "people");

        for (const file of [...this.#people.keys()]) {
            if (file.startsWith(`${folder}/`) || file.startsWith(`${folder}\\`)) {
                this.#people.delete(file);
            }
        }
    }
}
