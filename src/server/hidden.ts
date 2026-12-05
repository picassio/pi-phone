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
import { hideSecrets, secretTail } from "./secret-scan.ts";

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
    /**
     * Each session's replacements, longest first, until a value is added or taken away: the same list each time, so
     * what is built from it to find parts of values (`Fragments`) is built once.
     */
    readonly #lists = new Map<string, Replacement[]>();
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
        this.#lists.clear();

        return () => {
            if (this.#values.delete(entry)) {
                this.#lists.clear();
            }
        };
    }

    /** The values hidden in a session, as replacements, longest first: the same list while none is added or taken away. */
    for(conversationId: ConversationId | number): readonly Replacement[] {
        const id = Number(conversationId);
        // By the session too: a subagent's is known only once it is linked.
        const root = this.#rootOf(id);
        const key = `${id}:${root}`;
        const known = this.#lists.get(key);

        if (known !== undefined) {
            return known;
        }

        const list = longestFirst(
            [...this.#values]
                .filter((each) => each.conversationId === undefined || each.conversationId === id || each.conversationId === root)
                .map((each) => ({ text: each.value, replacement: each.replacement })),
        );

        if (this.#lists.size >= 1000) {
            this.#lists.clear();
        }

        this.#lists.set(key, list);

        return list;
    }

    /** `text` with each value hidden in the session replaced, and each part of one (`replaceAll`). */
    replace(text: string, conversationId: ConversationId | number): string {
        return replaceAll(text, this.for(conversationId));
    }
}

/** Replacements longest first, so a value inside a longer one does not split it. */
export function longestFirst(replacements: readonly Replacement[]): Replacement[] {
    return [...replacements].sort((a, b) => b.text.length - a.text.length);
}

/**
 * `text` with each replacement made, in the order given (longest first: `longestFirst`), and then each part of a value
 * left, of `MIN_FRAGMENT` characters or more (`Fragments`). Give the same list each time where you can: what finds the
 * parts is built once for each list.
 */
export function replaceAll(text: string, replacements: readonly Replacement[]): string {
    const whole = replaceWhole(text, replacements);

    return whole.length < MIN_FRAGMENT ? whole : fragmentsOf(replacements).hide(whole);
}

/** `text` with each whole value replaced, in the order given. */
function replaceWhole(text: string, replacements: readonly Replacement[]): string {
    let out = text;

    for (const each of replacements) {
        if (out.includes(each.text)) {
            out = out.split(each.text).join(each.replacement);
        }
    }

    return out;
}

/**
 * The shortest part of a hidden value that is hidden on its own (PP-582): a start or an end a command cut off (`head -c`,
 * `cut -c`, a log line cut short), a middle, or the lines of a value `fold` split. Shorter parts of random text turn up
 * by chance; a part of 12 says little of a key, and a whole key is far longer.
 */
export const MIN_FRAGMENT = 12;
/** The most parts indexed for one list; past it, every second (third, …) start is, and a part must be that much longer. */
const MAX_GRAMS = 300_000;
/** The most values one part is looked up in: a part many values share says nothing of any one. */
const MAX_SHARED = 8;
/**
 * A key's public start, as providers write them (`sk-ant-oat01-`, `github_pat_`, `sk-or-v1-`): lowercase words, each
 * ending in `-` or `_`. Alone it says nothing of the key, so a part that is only that is not hidden.
 */
const PUBLIC_PREFIX = /^(?:[a-z]{2,10}[0-9]{0,3}[-_]){1,4}/;
/** A header's word before a token (`Bearer `, `Basic `): ordinary text shares it, and what follows it too, often. */
const SCHEME_WORD = /^(?:Bearer|Basic|Token|token|Bot) +/;
/** A URL's scheme and authority (userinfo, host, port), up to its path, query or fragment. */
const URL_START = /^[A-Za-z][A-Za-z0-9+.-]{1,15}:\/\/([^/?#\s]*)/;
/** A path segment that is a word (`/api`, `/v2`, `/services`, `/incidents`), with a segment after it: no key looks so. */
const WORD_SEGMENT = /\/[a-z]+(?:-[a-z]+)*[0-9]{0,2}(?=\/)/y;
/** How far into the part past a URL's or a header word's public start a part of the value must reach (PP-589). */
const MIN_REACH = 8;

/**
 * Where the part of `value` that is secret starts, and how far into it a part must reach to be hidden on its own
 * (PP-589): text shares a URL's scheme, host and port, and the words its path starts with, and a header word, and what
 * follows those is not random from its first character, so a part must reach `MIN_REACH` characters past them. A key's
 * provider prefix (`sk-ant-oat01-`) is followed by random characters, so one past it is enough.
 */
function publicPart(value: string): { length: number; reach: number } {
    const url = URL_START.exec(value);

    if (url !== null) {
        // A userinfo (`user:password@`) is secret: only the scheme before it is public.
        if (url[1]!.includes("@")) {
            return { length: value.indexOf("//") + 2, reach: MIN_REACH };
        }

        let length = url[0].length;

        WORD_SEGMENT.lastIndex = length;

        while (WORD_SEGMENT.exec(value) !== null) {
            length = WORD_SEGMENT.lastIndex;
        }

        // The slash before a secret segment is public too.
        return { length: value[length] === "/" ? length + 1 : length, reach: MIN_REACH };
    }

    // A header word, and the key's provider prefix after it (`Bearer sk-ant-oat01-`).
    const word = SCHEME_WORD.exec(value)?.[0].length ?? 0;
    const prefix = PUBLIC_PREFIX.exec(value.slice(word))?.[0].length ?? 0;
    const length = word + (prefix <= 20 && value.length - word - prefix >= 8 ? prefix : 0);

    return { length, reach: word > 0 ? MIN_REACH : 1 };
}

const isBreak = (code: number) => code === 10 || code === 13;

/** A rolling hash of MIN_FRAGMENT characters (`Fragments`), and how many of its bits the filter keeps. */
const HASH_BASE = 0x01000193;
const HASH_BITS = 1 << 20;
const HASH_SHIFT = 12;
/** HASH_BASE to the power MIN_FRAGMENT - 1: what the character leaving the window weighs. */
const HASH_TOP = (() => {
    let top = 1;

    for (let each = 1; each < MIN_FRAGMENT; each++) {
        top = Math.imul(top, HASH_BASE);
    }

    return top;
})();

function hashOf(text: string, at: number): number {
    let hash = 0;

    for (let each = 0; each < MIN_FRAGMENT; each++) {
        hash = (Math.imul(hash, HASH_BASE) + text.charCodeAt(at + each)) | 0;
    }

    return hash >>> 0;
}

/** Where a part of a value is in a text, what shows instead, and whether the text ends before the value does. */
type Region = { start: number; end: number; replacement: string; open: boolean };

/**
 * Finds parts of hidden values in a text (PP-582): each `MIN_FRAGMENT` characters of each value, past its public part,
 * by where they start in it. A part found grows as far as the text goes on as the value does, across a line break (a
 * value `fold` split) too, so the whole of what shows of it is one region.
 */
class Fragments {
    readonly #values: Replacement[];
    /** Each part: the values it is in, and where, as pairs. */
    readonly #grams = new Map<string, number[]>();
    /** The parts' rolling hashes, as bits: most places in a text are told at once, without taking out a string. */
    readonly #seen = new Uint8Array(HASH_BITS / 8);

    constructor(replacements: readonly Replacement[]) {
        this.#values = replacements.filter((each) => each.text.length > MIN_FRAGMENT);

        const total = this.#values.reduce((sum, each) => sum + each.text.length - MIN_FRAGMENT + 1, 0);
        const step = Math.max(1, Math.ceil(total / MAX_GRAMS));

        this.#values.forEach(({ text }, index) => {
            const { length: prefix, reach } = publicPart(text);

            for (let at = 0; at + MIN_FRAGMENT <= text.length; at += step) {
                // A part that is only the public part, or reaches less than `reach` past it, is not one.
                if (at + MIN_FRAGMENT < prefix + reach) {
                    continue;
                }

                const gram = text.slice(at, at + MIN_FRAGMENT);
                const where = this.#grams.get(gram);

                if (where === undefined) {
                    this.#grams.set(gram, [index, at]);
                    const bit = hashOf(gram, 0) >>> HASH_SHIFT;

                    this.#seen[bit >>> 3]! |= 1 << (bit & 7);
                } else if (where.length < MAX_SHARED * 2) {
                    where.push(index, at);
                }
            }
        });
    }

    get empty(): boolean {
        return this.#grams.size === 0;
    }

    /** The parts of values in `text`, in order, none overlapping. */
    regions(text: string): Region[] {
        const regions: Region[] = [];

        if (this.empty) {
            return regions;
        }

        let floor = 0;
        let hash = 0;
        let fresh = true;

        for (let at = 0; at + MIN_FRAGMENT <= text.length; at++) {
            // The hash of the MIN_FRAGMENT characters from `at`, rolled on from the one before.
            hash = fresh
                ? hashOf(text, at)
                : (Math.imul(hash - Math.imul(text.charCodeAt(at - 1), HASH_TOP), HASH_BASE) + text.charCodeAt(at + MIN_FRAGMENT - 1)) >>> 0;
            fresh = false;

            const bit = hash >>> HASH_SHIFT;

            if ((this.#seen[bit >>> 3]! & (1 << (bit & 7))) === 0) {
                continue;
            }

            const where = this.#grams.get(text.slice(at, at + MIN_FRAGMENT));

            if (where === undefined) {
                continue;
            }

            let best: Region | undefined;

            for (let each = 0; each < where.length; each += 2) {
                const { text: value, replacement } = this.#values[where[each]!]!;
                const from = where[each + 1]!;
                const start = backward(text, at, value, from, floor);
                const { end, open } = forward(text, at + MIN_FRAGMENT, value, from + MIN_FRAGMENT);

                if (best === undefined || end - start > best.end - best.start) {
                    best = { start, end, replacement, open };
                }
            }

            regions.push(best!);
            floor = best!.end;
            // Go on after it, with the hash taken again there.
            at = best!.end - 1;
            fresh = true;
        }

        return regions;
    }

    /** `text` with each part of a value replaced. */
    hide(text: string): string {
        return applyRegions(text, this.regions(text));
    }
}

/** `text` with each region replaced. */
function applyRegions(text: string, regions: readonly Region[]): string {
    if (regions.length === 0) {
        return text;
    }

    let out = "";
    let from = 0;

    for (const region of regions) {
        out += text.slice(from, region.start) + region.replacement;
        from = region.end;
    }

    return out + text.slice(from);
}

/**
 * Where a part of `value` that goes on in `text` from `at` (the value from `from`) ends: past one line break (`\n`,
 * `\r\n`) where the value goes on after it. Open: the text ended first, so more of the value may come in a stream.
 */
function forward(text: string, at: number, value: string, from: number): { end: number; open: boolean } {
    let end = at;
    let next = from;

    while (next < value.length) {
        if (end === text.length) {
            return { end, open: true };
        }

        if (text.charCodeAt(end) === value.charCodeAt(next)) {
            end++;
            next++;
            continue;
        }

        let breaks = 0;

        while (breaks < 2 && end + breaks < text.length && isBreak(text.charCodeAt(end + breaks))) {
            breaks++;
        }

        if (breaks === 0) {
            break;
        }

        if (end + breaks === text.length) {
            return { end, open: true };
        }

        if (text.charCodeAt(end + breaks) !== value.charCodeAt(next)) {
            break;
        }

        end += breaks;
    }

    return { end, open: false };
}

/** Where a part of `value` that is in `text` at `at` (the value at `from`) starts, going back no further than `floor`. */
function backward(text: string, at: number, value: string, from: number, floor: number): number {
    let start = at;
    let before = from;

    while (before > 0 && start > floor) {
        if (text.charCodeAt(start - 1) === value.charCodeAt(before - 1)) {
            start--;
            before--;
            continue;
        }

        let breaks = 0;

        while (breaks < 2 && start - 1 - breaks >= floor && isBreak(text.charCodeAt(start - 1 - breaks))) {
            breaks++;
        }

        if (breaks === 0 || start - 1 - breaks < floor || text.charCodeAt(start - 1 - breaks) !== value.charCodeAt(before - 1)) {
            break;
        }

        start -= breaks;
    }

    return start;
}

/** What finds parts of values, for each list of replacements: built once for each. */
const fragmentsCache = new WeakMap<readonly Replacement[], Fragments>();

function fragmentsOf(replacements: readonly Replacement[]): Fragments {
    let fragments = fragmentsCache.get(replacements);

    if (fragments === undefined) {
        fragments = new Fragments(replacements);
        fragmentsCache.set(replacements, fragments);
    }

    return fragments;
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
 * of ordinary output), and `flush` sends it once the command ends. A part of a value (`replaceAll`) the end of what came
 * reaches is held back too, so a value the command cuts off, or that comes in two pieces, is found whole (PP-582).
 */
export function redactStream(
    replacements: readonly Replacement[],
    onOutput: NonNullable<ShellExecOptions["onOutput"]>,
): { onOutput: NonNullable<ShellExecOptions["onOutput"]>; flush: () => void } {
    const starts = new Starts(replacements.map((each) => each.text));
    const fragments = fragmentsOf(replacements);
    // Keys found by their shape too (PP-578), once the values are replaced.
    const replace = (text: string) => hideSecrets(replaceAll(text, replacements));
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
            const joined = replaceWhole(before + text, replacements);
            // An end that could still be a key found by its shape waits too (PP-578).
            let cut = Math.min(replacements.length === 0 ? joined.length : safeCut(joined, starts), secretTail(joined));
            const regions = fragments.regions(joined);
            const shown: Region[] = [];

            // A part of a value that the cut falls in, or that reaches the end and may go on, waits for what comes next.
            for (const region of regions) {
                if (region.start >= cut) {
                    break;
                }

                if (region.end > cut || region.open) {
                    cut = region.start;
                    break;
                }

                shown.push(region);
            }

            pending.set(info.stream, { text: joined.slice(cut), context, info });
            emit(hideSecrets(applyRegions(joined.slice(0, cut), shown)), context, info);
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
