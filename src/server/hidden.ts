/**
 * What extensions add to the commands Pi runs, and hide from what comes back (pi-pocket 0.22.0's extension points,
 * experimental; ported from its `src/server/hidden.ts`, commits 46d7353 and 8fe0121 with the review fixes cdef41e and
 * c5d649f):
 *
 * - `HiddenValues`: values an extension hides from what Pi and people read (`host.hide`). Each shows as `[label]`. They
 *   go through the same redaction as the owner's secrets (`secrets.ts`): command output as it streams
 *   (`Secrets.guard`), every tool's result (the secrets extension's `afterTool` hook), and people's messages to Pi
 *   (`Commands.submit`, `resend`). A `!` command that holds one is refused (`shell.ts`).
 * - `CommandEnvs`: environment variables an extension gives one command, by what it runs and where (`host.commandEnv`).
 *   A secrets extension puts a key into `$NAME` for the commands that name it, so the value never goes through Pi. They
 *   reach every command a session runs through its environment (`withCommandEnvs`): bash, `!` commands, goal checks.
 *
 * This keeps values out of transcripts by accident and by default: it is no boundary against a command that transforms
 * a value on purpose.
 */
import type { Context } from "@earendil-works/chord/context";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { ExecutionEnv, ShellExecOptions, ShellOutputInfo } from "@earendil-works/pi-durable/env";

/** The shortest value an extension hides: shorter ones would turn up by chance in ordinary output. */
export const MIN_HIDDEN = 4;
/** The longest. */
export const MAX_HIDDEN = 4096;
/** The most values hidden at once, across the app. */
export const MAX_HIDDEN_VALUES = 2000;
const LABEL = /^[A-Za-z0-9 _.:-]{1,60}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;

/** How long a `host.commandEnv` provider may take for one command. Tests shorten it. */
export const commandEnvLimits = { providerMs: 5000 };
/** The most bytes of variables extensions add to one command. */
const MAX_ENV_BYTES = 256 * 1024;

export interface HiddenValue {
    /** The text to hide. */
    value: string;
    /** What shows in its place, as `[label]`, such as `secret GITHUB_TOKEN`. */
    label: string;
    /** Only in this session; absent: in every session. */
    conversationId?: number;
}

/** A text that output must not show, and what shows instead. */
export type Replacement = { text: string; replacement: string };

type Hidden = { value: string; replacement: string; conversationId?: number };

export class HiddenValues {
    readonly #values = new Set<Hidden>();
    /** The session a conversation belongs to: a subagent's values are its session's. */
    readonly #rootOf: (conversationId: number) => number;

    constructor(rootOf: (conversationId: number) => number = (id) => id) {
        this.#rootOf = rootOf;
    }

    /** Hide a value until the returned function is called. A value out of bounds throws. */
    add(hidden: HiddenValue): () => void {
        const { value, label, conversationId } = hidden ?? ({} as HiddenValue);

        if (typeof value !== "string" || value.length < MIN_HIDDEN || value.length > MAX_HIDDEN) {
            throw new Error(`host.hide: a value is ${MIN_HIDDEN} to ${MAX_HIDDEN} characters of text`);
        }

        if (typeof label !== "string" || !LABEL.test(label)) {
            throw new Error("host.hide: a label is 1 to 60 letters, digits, spaces, and _ . : -");
        }

        if (conversationId !== undefined && (!Number.isSafeInteger(conversationId) || conversationId < 1)) {
            throw new Error("host.hide: conversationId is a session's id");
        }

        if (this.#values.size >= MAX_HIDDEN_VALUES) {
            throw new Error(`host.hide: ${MAX_HIDDEN_VALUES} values are hidden already`);
        }

        const entry: Hidden = {
            value,
            replacement: `[${label}]`,
            ...(conversationId === undefined ? {} : { conversationId }),
        };

        this.#values.add(entry);

        return () => {
            this.#values.delete(entry);
        };
    }

    /** The values hidden in a session, as replacements. */
    for(conversationId: ConversationId | number): Replacement[] {
        const id = Number(conversationId);
        const root = this.#rootOf(id);

        return [...this.#values]
            .filter((each) => each.conversationId === undefined || each.conversationId === id || each.conversationId === root)
            .map((each) => ({ text: each.value, replacement: each.replacement }));
    }

    /** `text` with each value hidden in the session replaced. */
    replace(text: string, conversationId: ConversationId | number): string {
        return replaceAll(text, longestFirst(this.for(conversationId)));
    }
}

/** Replacements longest first, so a value inside a longer one does not split it. */
export function longestFirst(replacements: readonly Replacement[]): Replacement[] {
    return [...replacements].sort((a, b) => b.text.length - a.text.length);
}

/** `text` with each replacement made, in the order given (longest first: `longestFirst`). */
export function replaceAll(text: string, replacements: readonly Replacement[]): string {
    let out = text;

    for (const each of replacements) {
        if (out.includes(each.text)) {
            out = out.split(each.text).join(each.replacement);
        }
    }

    return out;
}

/** Values by how they start, so a place in a text is checked only against the values that can start there. */
class Starts {
    /** Each value's first `MIN_HIDDEN` characters, and the values that start so. */
    readonly #byStart = new Map<string, string[]>();
    /** Each value's shorter starts; its first character, and its first two, by their codes. */
    readonly #short = new Set<string>();
    readonly #first = new Uint8Array(65536);
    readonly #pair = new Uint8Array(65536);
    readonly longest: number;

    constructor(values: readonly string[]) {
        let longest = 0;

        for (const value of values) {
            const key = value.slice(0, MIN_HIDDEN);
            const same = this.#byStart.get(key) ?? [];

            same.push(value);
            this.#byStart.set(key, same);
            this.#first[value.charCodeAt(0)] = 1;
            this.#pair[pair(value, 0)] = 1;
            longest = Math.max(longest, value.length);

            for (let length = 1; length < MIN_HIDDEN; length++) {
                this.#short.add(value.slice(0, length));
            }
        }

        this.longest = longest;
    }

    /** Whether a value may start at `at`, by its first two characters: most places in a text are told at once. */
    #may(text: string, at: number): boolean {
        return this.#first[text.charCodeAt(at)] === 1 && (at + 1 === text.length || this.#pair[pair(text, at)] === 1);
    }

    /** Whether the end of `text` from `at` is the start of a value, not all of it. */
    starts(text: string, at: number): boolean {
        if (!this.#may(text, at)) {
            return false;
        }

        if (text.length - at < MIN_HIDDEN) {
            return this.#short.has(text.slice(at));
        }

        const values = this.#byStart.get(text.slice(at, at + MIN_HIDDEN));
        const rest = values === undefined ? "" : text.slice(at);

        return (values ?? []).some((value) => value.length > rest.length && value.startsWith(rest));
    }

    /** Whether a whole value starts at `at` in `text` and goes past `cut`. */
    spans(text: string, at: number, cut: number): boolean {
        return this.#may(text, at) && (this.#byStart.get(text.slice(at, at + MIN_HIDDEN)) ?? []).some((value) => at + value.length > cut && text.startsWith(value, at));
    }
}

/** The first two characters of `text` at `at`, as one number. */
function pair(text: string, at: number): number {
    return ((text.charCodeAt(at) << 8) ^ text.charCodeAt(at + 1)) & 0xffff;
}

/**
 * How much of `text` can be shown before more comes: only an end that could still start a value is held back, or a
 * whole value the cut would fall inside. Only the last characters, fewer than the longest value, can be either.
 */
function safeCut(text: string, starts: Starts): number {
    let cut = text.length;

    for (let at = Math.max(0, text.length - starts.longest + 1); at < text.length; at++) {
        if (starts.starts(text, at)) {
            cut = at;
            break;
        }
    }

    // A whole value in the text ends in it: one can go past the cut only when something is held back.
    for (let moved = cut < text.length; moved; ) {
        moved = false;

        for (let at = Math.max(0, cut - starts.longest + 1); at < cut; at++) {
            if (starts.spans(text, at, cut)) {
                cut = at;
                moved = true;
                break;
            }
        }
    }

    return cut;
}

/**
 * An output callback that replaces values as they stream. It holds back only an end of each stream that could still be
 * the start of one of `values` (pi-pocket ecc77ef8 by @0xSamman, 944f5e2c: the app's own secrets are hidden in every
 * session, so every command's output comes through here, and a long one such as a sign-in's token held back that much
 * of ordinary output), and `flush` sends it once the command ends.
 */
export function redactStream(
    replace: (text: string) => string,
    values: readonly string[],
    onOutput: NonNullable<ShellExecOptions["onOutput"]>,
): { onOutput: NonNullable<ShellExecOptions["onOutput"]>; flush: () => void } {
    const starts = new Starts(values);
    const pending = new Map<string, { text: string; context: Context; info: ShellOutputInfo }>();

    const emit = (text: string, context: Context, info: ShellOutputInfo) => {
        if (text !== "" || info.skipped !== undefined) {
            onOutput(text, context, info);
        }
    };

    const flushOne = (stream: string) => {
        const held = pending.get(stream);

        pending.delete(stream);

        if (held !== undefined && held.text !== "") {
            emit(replace(held.text), held.context, { stream: held.info.stream });
        }
    };

    return {
        onOutput: (text, context, info) => {
            // Output keeps its order: what the other stream holds back goes out before this chunk. A value one stream
            // writes in two pieces, with the other stream's output between them, is then not joined.
            flushOne(info.stream === "stdout" ? "stderr" : "stdout");

            // What came before an omission is not joined to what comes after it.
            if (info.skipped !== undefined) {
                flushOne(info.stream);
            }

            const before = pending.get(info.stream)?.text ?? "";
            const joined = replace(before + text);
            const cut = safeCut(joined, starts);

            pending.set(info.stream, { text: joined.slice(cut), context, info });
            emit(joined.slice(0, cut), context, info);
        },
        flush: () => {
            flushOne("stdout");
            flushOne("stderr");
        },
    };
}

/** What a command-environment provider gets: the command, where it runs, and for which session. */
export interface CommandRun {
    readonly conversationId: number;
    /** The command as the shell gets it, or the program and its arguments. */
    readonly command: string | readonly string[];
    readonly cwd: string;
}

export type CommandEnvProvider = (
    run: CommandRun,
) => Record<string, string> | undefined | Promise<Record<string, string> | undefined>;

export class CommandEnvs {
    readonly #providers = new Set<CommandEnvProvider>();
    readonly #log: (line: string) => void;
    readonly #wrapped = new WeakMap<ExecutionEnv, ExecutionEnv>();

    constructor(log: (line: string) => void) {
        this.#log = log;
    }

    get any(): boolean {
        return this.#providers.size > 0;
    }

    /** Add a provider until the returned function is called. */
    add(provider: CommandEnvProvider): () => void {
        if (typeof provider !== "function") {
            throw new Error("host.commandEnv: give it a function");
        }

        this.#providers.add(provider);

        return () => {
            this.#providers.delete(provider);
        };
    }

    /**
     * The variables every provider gives a command, later ones over earlier ones. A provider that throws, takes too
     * long, or gives something that is not a set of variables, adds nothing, and the log says why: the command runs as
     * it would.
     */
    async for(run: CommandRun, signal?: AbortSignal): Promise<Record<string, string>> {
        const env: Record<string, string> = {};
        let bytes = 0;

        for (const provider of [...this.#providers]) {
            let given: unknown;
            let timer: NodeJS.Timeout | undefined;
            let stopped: (() => void) | undefined;

            try {
                signal?.throwIfAborted();
                // A provider has a few seconds, and stops with the command: one that hangs must not hold every command.
                given = await Promise.race([
                    Promise.resolve().then(() => provider(Object.freeze({ ...run }))),
                    new Promise<never>((_, reject) => {
                        timer = setTimeout(
                            () => reject(new Error(`took more than ${commandEnvLimits.providerMs} ms`)),
                            commandEnvLimits.providerMs,
                        );
                        stopped = () => reject(new Error("the command was stopped"));
                        signal?.addEventListener("abort", stopped, { once: true });
                    }),
                ]);
            } catch (error) {
                // The command was stopped: it runs no more, and the environment says so as it always does.
                if (signal?.aborted) {
                    return env;
                }

                this.#log(`host.commandEnv: a provider failed: ${error instanceof Error ? error.message : String(error)}`);
                continue;
            } finally {
                clearTimeout(timer);

                if (stopped !== undefined) {
                    signal?.removeEventListener("abort", stopped);
                }
            }

            if (given === undefined || given === null) {
                continue;
            }

            if (typeof given !== "object" || Array.isArray(given)) {
                this.#log("host.commandEnv: a provider gave something that is not variables");
                continue;
            }

            for (const [name, value] of Object.entries(given)) {
                if (!ENV_NAME.test(name) || typeof value !== "string" || value.includes("\0")) {
                    this.#log(`host.commandEnv: skipped a variable that is not NAME=text: ${name.slice(0, 64)}`);
                    continue;
                }

                bytes += name.length + value.length;

                if (bytes > MAX_ENV_BYTES) {
                    this.#log("host.commandEnv: the variables for one command are too large");

                    return env;
                }

                env[name] = value;
            }
        }

        return env;
    }

    /**
     * A session's environment whose commands get what providers add (`base` is one per session: `Secrets.guard`'s).
     * What the caller sets itself (bash's PATH, the owner's secrets a command names) stays as the caller set it.
     */
    wrap(base: ExecutionEnv, conversationId: number, cwd: string): ExecutionEnv {
        const known = this.#wrapped.get(base);

        if (known !== undefined) {
            return known;
        }

        const exec: ExecutionEnv["exec"] = async (command, options, context) => {
            if (!this.any) {
                return base.exec(command, options, context);
            }

            const added = await this.for({ conversationId, command, cwd: options?.cwd ?? cwd }, context.abortSignal);

            return base.exec(
                command,
                Object.keys(added).length === 0 ? options : { ...options, env: { ...added, ...options?.env } },
                context,
            );
        };
        const wrapped = new Proxy(base, {
            get(target, property) {
                if (property === "exec") {
                    return exec;
                }

                // Methods run on the environment itself: its private fields are not the proxy's.
                const value: unknown = Reflect.get(target, property, target);

                return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(target) : value;
            },
        });

        this.#wrapped.set(base, wrapped);

        return wrapped;
    }
}
