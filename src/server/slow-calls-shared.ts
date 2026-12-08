/**
 * What the main thread's timed synchronous calls (PP-612, `slow-calls.ts`) share with the loop watch's worker
 * (`loop-watch-worker.ts`), and how the stall lines say it: no I/O, no timers, so tests drive it.
 *
 * Two parts in one shared buffer:
 * - the time spent in timed calls and their count, by kind, which the main thread writes at each beat of the loop
 *   watch (its loop stands still while it calls, so a stall's calls are written by the first beat after it);
 * - a ring of the newest slow calls (over `slowMs`), each written as it ends, with when it ended, how long it took and
 *   what it was (kind, the SQL's first words or the path or the command, the code that called it).
 */

/** The kinds of synchronous call timed, in the order of the shared totals. */
export const CALL_KINDS = ["sqlite", "fs", "child_process", "zlib"] as const;

export type CallKind = (typeof CALL_KINDS)[number];

/** Time (ms) in timed calls and how many, by kind. */
export type CallTotals = Record<CallKind, { ms: number; count: number }>;

/** A slow call as the ring keeps it: when it ended (ms since the epoch), how long it took, and what it was. */
export type SlowCall = { end: number; ms: number; text: string };

export const SLOW_CALLS = {
    /** A call longer than this gets a `pi-phone slow:` line and goes in the ring. */
    slowMs: 200,
    /** At most this many `pi-phone slow:` lines an hour; the ring keeps them all the same. */
    perHour: 200,
    /** The frames of the code that called it, in its line. */
    frames: 6,
};

/** The newest slow calls the ring keeps, and the most of each one's text kept, in bytes. */
const KEPT = 16;
const TEXT_BYTES = 240;

/**
 * The shared buffer: the totals (64-bit: µs and count for each kind), the ring's count of calls written, then for each
 * of the `KEPT` slots a sequence number (odd while it is written) and its text's length, its end and duration (64-bit
 * floats), and its text's UTF-8 bytes.
 */
export type SlowShared = {
    totals: BigInt64Array;
    head: Int32Array;
    seqs: Int32Array;
    lengths: Int32Array;
    numbers: Float64Array;
    bytes: Uint8Array;
};

const TOTALS_BYTES = CALL_KINDS.length * 2 * 8;
const SIZE = TOTALS_BYTES + 8 + KEPT * 8 + KEPT * 16 + KEPT * TEXT_BYTES;

export function slowShared(buffer = new SharedArrayBuffer(SIZE)): SlowShared {
    let at = 0;
    const next = (bytes: number) => {
        const start = at;

        at += bytes;

        return start;
    };

    return {
        totals: new BigInt64Array(buffer, next(TOTALS_BYTES), CALL_KINDS.length * 2),
        head: new Int32Array(buffer, next(8), 1),
        seqs: new Int32Array(buffer, next(KEPT * 4), KEPT),
        lengths: new Int32Array(buffer, next(KEPT * 4), KEPT),
        numbers: new Float64Array(buffer, next(KEPT * 16), KEPT * 2),
        bytes: new Uint8Array(buffer, next(KEPT * TEXT_BYTES), KEPT * TEXT_BYTES),
    };
}

/** The main thread writes its running totals (ms and count by kind, in `CALL_KINDS` order, flat). */
export function writeTotals(view: SlowShared, totals: Float64Array): void {
    for (let index = 0; index < CALL_KINDS.length; index++) {
        Atomics.store(view.totals, index * 2, BigInt(Math.round(totals[index * 2]! * 1000)));
        Atomics.store(view.totals, index * 2 + 1, BigInt(totals[index * 2 + 1]!));
    }
}

/** The totals as the worker reads them. */
export function readTotals(view: SlowShared): CallTotals {
    const totals = {} as CallTotals;

    CALL_KINDS.forEach((kind, index) => {
        totals[kind] = { ms: Number(Atomics.load(view.totals, index * 2)) / 1000, count: Number(Atomics.load(view.totals, index * 2 + 1)) };
    });

    return totals;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The main thread puts a slow call in the ring, over the oldest. */
export function addSlowCall(view: SlowShared, call: SlowCall): void {
    const slot = (Atomics.add(view.head, 0, 1) >>> 0) % KEPT;

    Atomics.add(view.seqs, slot, 1);
    const { written } = encoder.encodeInto(call.text, view.bytes.subarray(slot * TEXT_BYTES, (slot + 1) * TEXT_BYTES));

    view.numbers[slot * 2] = call.end;
    view.numbers[slot * 2 + 1] = call.ms;
    Atomics.store(view.lengths, slot, written);
    Atomics.add(view.seqs, slot, 1);
}

/** The slow calls in the ring, oldest first, as another thread reads them; one being written is left out. */
export function readSlowCalls(view: SlowShared): SlowCall[] {
    const calls: SlowCall[] = [];

    for (let slot = 0; slot < KEPT; slot++) {
        const before = Atomics.load(view.seqs, slot);

        if (before === 0 || before % 2 === 1) {
            continue;
        }

        // A copy: TextDecoder does not read shared memory.
        const text = decoder.decode(view.bytes.slice(slot * TEXT_BYTES, slot * TEXT_BYTES + Atomics.load(view.lengths, slot)));
        const call = { end: view.numbers[slot * 2]!, ms: view.numbers[slot * 2 + 1]!, text };

        if (Atomics.load(view.seqs, slot) === before) {
            calls.push(call);
        }
    }

    return calls.sort((a, b) => a.end - b.end);
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** The most slow calls a stall line names, longest first. */
const NAMED = 4;

/**
 * A stall's part about the timed calls in it, from `since` (its last beat) to `until` (its first after): the time in
 * them by kind (`before` and `after` as the beats wrote them), and the slow ones that ran in it, longest first.
 */
export function describeCalls(before: CallTotals, after: CallTotals, slow: SlowCall[], since: number, until: number): string {
    let ms = 0;
    const kinds: string[] = [];

    for (const kind of CALL_KINDS) {
        const kindMs = after[kind].ms - before[kind].ms;
        const count = after[kind].count - before[kind].count;

        ms += kindMs;

        if (count > 0) {
            kinds.push(`${kind} ${seconds(kindMs)} in ${count}`);
        }
    }

    const inside = slow.filter((call) => call.end > since && call.end - call.ms < until).sort((a, b) => b.ms - a.ms);
    const named = inside.slice(0, NAMED).map((call) => `${Math.round(call.ms)} ms ${call.text}`);
    const more = inside.length > NAMED ? ` | ${inside.length - NAMED} more` : "";

    return [
        kinds.length === 0 ? "sync calls in it: none" : `sync calls in it ${seconds(ms)}: ${kinds.join(", ")}`,
        named.length === 0 ? `no call over ${SLOW_CALLS.slowMs} ms` : `slow calls: ${named.join(" | ")}${more}`,
    ].join("; ");
}

/**
 * The first words of a SQL statement, without its values: string, blob and number literals become `?`.
 */
export function sqlWords(sql: string, most = 100): string {
    const text = sql
        .replace(/[xX]?'(?:[^']|'')*'/g, "?")
        .replace(/(?<![\w$])\d+(?:\.\d+)?(?:[eE][-+]?\d+)?(?![\w$])/g, "?")
        .replace(/\s+/g, " ")
        .trim();

    return text.length <= most ? text : `${text.slice(0, most).replace(/\s\S*$/, "")}…`;
}

/**
 * A command's first two words (the program, and its first argument: a subcommand, `-c`), each cut to 32 characters:
 * not its other arguments, which may hold values.
 */
export function commandWords(words: string[]): string {
    return words
        .slice(0, 2)
        .map((word) => (word.length > 32 ? `${word.slice(0, 32)}…` : word))
        .join(" ");
}

/**
 * The code that called it, from a V8 stack's lines (`    at name (file:line:col)`): each frame as `name file:line`,
 * a file under `root` relative to it, one in a package from `node_modules/` on.
 */
export function shortFrames(stack: string, root: string): string[] {
    const frames: string[] = [];

    for (const line of stack.split("\n")) {
        const match = /^\s+at (?:(.*?) \((.*)\)|(.*))$/.exec(line);

        if (match === null) {
            continue;
        }

        const name = match[1];
        let place = (match[2] ?? match[3] ?? "").replace(/^file:\/\//, "").replace(/:\d+$/, "");
        const packages = place.lastIndexOf("/node_modules/");

        if (packages !== -1) {
            place = place.slice(packages + 1);
        } else if (place.startsWith(`${root}/`)) {
            place = place.slice(root.length + 1);
        }

        frames.push(name === undefined ? place : `${name} ${place}`);
    }

    return frames;
}
