/**
 * The app's own secrets, hidden from what Pi and people read in every session, subagents too (PP-563; pi-pocket #308
 * by @0xSamman, e79a61f4, with Tanner Middleton's follow-ups): the owner token (`config.json`), the push private key
 * (`web-push.json`), and the keys and tokens in Pi's sign-ins (`auth.json` in Pi's folder). Each goes to `HiddenValues`
 * as `host.hide` does, with no session: tool results, command output as it streams, and people's messages show
 * `[owner token]`, `[push private key]` or `[auth <provider>]` instead.
 *
 * `sync` runs as the app opens, when the owner token changes, and before and after each tool: it parses a file again
 * only when its text changed. A value that changes (a sign-in's token refreshed, the owner token rotated) stays
 * hidden as the old one too, the last `MAX_RETIRED` of them: the old one may still be in use somewhere.
 *
 * The key-store guard (`extensions/secrets.ts`, `keyStoreRefusal`) keeps Pi's tools from these files. Hiding is by
 * value: a command that transforms a value on purpose shows it. Neither is a boundary against a model that tries.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { HiddenValues } from "./hidden.ts";

/** One secret found: its value, and what shows in its place. */
export interface FoundSecret {
    value: string;
    label: string;
}

/** A file that holds secrets: where it is, and what of its text they are. */
interface SecretFile {
    path: string;
    read: (text: string) => FoundSecret[];
}

export interface CoreSecretsOptions {
    hidden: HiddenValues;
    /** The owner token now (`ConfigStore.ownerToken`). */
    ownerToken: () => string;
    dataDir: string;
    /** Pi's folder (`getAgentDir()`), where `auth.json` is. */
    agentDir: string;
    log: (line: string) => void;
}

/** The most old values kept hidden after they changed, so a sign-in that keeps refreshing does not fill the list. */
export const MAX_RETIRED = 200;
/** Fields of `auth.json` that hold keys and tokens (pi-pocket's `AUTH_FIELD`). */
const AUTH_FIELD = /key|token|secret|access|refresh|password|credential|cookie|session/i;
/** The fewest characters hidden: a shorter one (a type such as `oauth`) would hide ordinary output. */
const MIN_OWN = 8;

/** The file names the app keeps its own secrets in: the key-store guard keeps Pi's tools from them. */
export function coreSecretFiles(dataDir: string, agentDir: string): string[] {
    return [join(dataDir, "config.json"), join(dataDir, "web-push.json"), join(agentDir, "auth.json")];
}

function label(text: string): string {
    const clean = text.replace(/[^A-Za-z0-9 _.:-]+/g, "-").slice(0, 60);

    return clean === "" ? "secret" : clean;
}

/** The keys and tokens in Pi's `auth.json`: every string under a field that names one, by provider. */
export function authSecrets(parsed: unknown): FoundSecret[] {
    const found: FoundSecret[] = [];

    if (typeof parsed !== "object" || parsed === null) {
        return found;
    }

    const walk = (value: unknown, provider: string, field: string) => {
        if (typeof value === "string") {
            if (AUTH_FIELD.test(field)) {
                found.push({ value, label: label(`auth ${provider}`) });
            }
        } else if (Array.isArray(value)) {
            for (const each of value) {
                walk(each, provider, field);
            }
        } else if (typeof value === "object" && value !== null) {
            for (const [key, each] of Object.entries(value)) {
                walk(each, provider, key);
            }
        }
    };

    for (const [provider, entry] of Object.entries(parsed)) {
        walk(entry, provider, "");
    }

    return found;
}

export class CoreSecrets {
    readonly #options: CoreSecretsOptions;
    readonly #files: SecretFile[];
    /** What is hidden now, by value: how to stop hiding it. */
    readonly #hidden = new Map<string, () => void>();
    /** Values that were secrets and changed: still hidden, oldest first. */
    readonly #retired: string[] = [];
    /** What each file held when last read, by path: its text, so an unchanged one is not parsed again. */
    readonly #read = new Map<string, { text: string; found: FoundSecret[] }>();
    /** Values that could not be hidden (too long, or the list full), so the log says so once. */
    readonly #refused = new Set<string>();

    constructor(options: CoreSecretsOptions) {
        this.#options = options;
        this.#files = [
            {
                path: join(options.dataDir, "web-push.json"),
                read: (text) => {
                    const key = (JSON.parse(text) as { privateKey?: unknown }).privateKey;

                    return typeof key === "string" ? [{ value: key, label: "push private key" }] : [];
                },
            },
            { path: join(options.agentDir, "auth.json"), read: (text) => authSecrets(JSON.parse(text)) },
        ];
    }

    /** What is hidden now, as labels: for tests and the log, never the values. */
    labels(): string[] {
        return [...new Set(this.#current().map((each) => each.label))].sort();
    }

    /** Hide each secret found now, in every session. A value no longer found stays hidden, as an old value. */
    sync(): void {
        const found = this.#current();
        const now = new Set(found.map((each) => each.value));

        for (const { value, label: name } of found) {
            if (this.#hidden.has(value)) {
                const at = this.#retired.indexOf(value);

                if (at !== -1) {
                    this.#retired.splice(at, 1);
                }

                continue;
            }

            try {
                this.#hidden.set(value, this.#options.hidden.add({ value, label: name }));
            } catch (error) {
                // Full, or out of bounds: the log says which secret, never its value.
                if (!this.#refused.has(value)) {
                    this.#refused.add(value);
                    this.#options.log(`Could not hide ${name}: ${error instanceof Error ? error.message : String(error)}`);
                }
            }
        }

        for (const value of this.#hidden.keys()) {
            if (!now.has(value) && !this.#retired.includes(value)) {
                this.#retired.push(value);
            }
        }

        while (this.#retired.length > MAX_RETIRED) {
            const oldest = this.#retired.shift()!;

            this.#hidden.get(oldest)?.();
            this.#hidden.delete(oldest);
        }
    }

    /** Every secret found now: the owner token, and each file's, read again only when it changed. */
    #current(): FoundSecret[] {
        const found: FoundSecret[] = [{ value: this.#options.ownerToken(), label: "owner token" }];

        for (const file of this.#files) {
            found.push(...this.#readFile(file));
        }

        // One too long to hide (over `MAX_HIDDEN`) is refused by `HiddenValues.add`, and the log says so.
        return found.filter((each) => each.value.length >= MIN_OWN);
    }

    #readFile(file: SecretFile): FoundSecret[] {
        let text: string;

        try {
            // Small files, read whole each time: a token refreshed within the same tick of the file's time, at the same
            // length (a JWT's), would pass a check of its size and time.
            text = readFileSync(file.path, "utf8");
        } catch {
            // Not there (yet): nothing in it, and what it held stays hidden as old values.
            this.#read.delete(file.path);

            return [];
        }

        const known = this.#read.get(file.path);

        if (known?.text === text) {
            return known.found;
        }

        let found: FoundSecret[] = [];

        try {
            found = file.read(text);
        } catch {
            // Half written, or not JSON: the log names the file only, never what it holds. Read again when it changes.
            this.#options.log(`Could not read ${file.path} to hide its keys.`);
        }

        this.#read.set(file.path, { text, found });

        return found;
    }
}
