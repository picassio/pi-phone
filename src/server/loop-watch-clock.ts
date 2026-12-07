/**
 * What the loop watch (PP-606, `loop-watch.ts`) writes to server.log, as a pure clock: given the time now, the main
 * thread's last beat, and what it last started, the lines to log. No I/O and no timers, so tests drive it.
 *
 * A stall is a beat older than `stallMs`: the server's event loop stood still (synchronous work, a long GC), so it
 * answered nothing, not even the app's `GET /`, and the app showed "Starting…" over a server that ran (2026-12-07).
 * Each stall gets a line as it is seen, again at `marks` while it lasts, and one when the loop runs again; at most
 * `perHour` stalls an hour are logged, and the next logged line counts those that were not.
 */

/** The main thread's state as the worker reads it from the shared buffer. */
export type LoopReading = {
    /** When the main thread last beat (ms since the epoch). */
    beat: number;
    /** What the main thread last started (`loopLabel`), and when; "" when nothing yet. */
    label: string;
    labelAt: number;
    /** The process's resident memory, in bytes. */
    rss: number;
};

/** The most of a label kept, in bytes. */
export const LABEL_BYTES = 240;

/**
 * The shared buffer: the beat and the label's time (two 64-bit ms), the label's length and a sequence number (odd while
 * the label is written), then the label's UTF-8 bytes.
 */
export type LoopShared = { times: BigInt64Array; meta: Int32Array; bytes: Uint8Array };

export function loopShared(buffer = new SharedArrayBuffer(24 + LABEL_BYTES)): LoopShared {
    return { times: new BigInt64Array(buffer, 0, 2), meta: new Int32Array(buffer, 16, 2), bytes: new Uint8Array(buffer, 24, LABEL_BYTES) };
}

const decoder = new TextDecoder();

/** The label and its time as a reader on another thread sees them; undefined while one is being written. */
export function readLabel(view: LoopShared): { label: string; labelAt: number } | undefined {
    const before = Atomics.load(view.meta, 1);

    if (before % 2 === 1) {
        return undefined;
    }

    // A copy: TextDecoder does not read shared memory.
    const label = decoder.decode(view.bytes.slice(0, Atomics.load(view.meta, 0)));
    const labelAt = Number(Atomics.load(view.times, 1));

    return Atomics.load(view.meta, 1) === before ? { label, labelAt } : undefined;
}

export const LOOP_WATCH = {
    /** How often the main thread beats. */
    beatMs: 500,
    /** How often the worker looks. */
    lookMs: 1000,
    /** A beat older than this is a stall: the app's `GET /` waits 2 s (MainActivity.answers). */
    stallMs: 2000,
    /** While a stall lasts, a line again once it is this old (seconds). */
    marks: [10, 30, 60, 120, 300, 600],
    /** At most this many stalls an hour get lines. */
    perHour: 20,
};

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

export class LoopClock {
    /** The stall under way: its last beat, its last line's mark, whether it is logged, and what had started, as read in it. */
    private stall: { since: number; marked: number; logged: boolean; label: string; labelAt: number } | undefined;
    /** When each logged stall of the last hour began. */
    private logged: number[] = [];
    /** Stalls not logged since the last line that said so. */
    private skipped = 0;

    private readonly limits: typeof LOOP_WATCH;

    constructor(limits = LOOP_WATCH) {
        this.limits = limits;
    }

    /** The lines to log now, each with its newline. */
    look(now: number, reading: LoopReading): string[] {
        const stamp = (at: number) => new Date(at).toISOString();
        const line = (text: string, { since, label, labelAt }: { since: number; label: string; labelAt: number }) => {
            const doing = label === "" ? "nothing labelled had started" : `last started: ${label} (${seconds(Math.max(0, since - labelAt))} before it stood still)`;

            return `pi-phone loop: ${stamp(now)} ${text}; ${doing}; rss ${megabytes(reading.rss)}\n`;
        };
        const stillFor = now - reading.beat;

        if (this.stall !== undefined && reading.beat > this.stall.since) {
            const stall = this.stall;

            this.stall = undefined;

            // The loop runs again: the time it stood still, from its last beat before to its first after (at most
            // `beatMs` more than it was). What had started is as read during the stall: the main thread may have
            // started something else since.
            return stall.logged ? [line(`the server's event loop runs again after about ${seconds(reading.beat - stall.since)} still (since ${stamp(stall.since)})`, stall)] : [];
        }

        if (stillFor <= this.limits.stallMs) {
            return [];
        }

        if (this.stall === undefined) {
            this.logged = this.logged.filter((at) => at > now - 3_600_000);
            const logged = this.logged.length < this.limits.perHour;

            this.stall = { since: reading.beat, marked: 0, logged, label: reading.label, labelAt: reading.labelAt };

            if (!logged) {
                this.skipped++;

                return [];
            }

            this.logged.push(now);
            const more = this.skipped === 0 ? "" : ` (${this.skipped} stall${this.skipped === 1 ? "" : "s"} before this one not logged: more than ${this.limits.perHour} an hour)`;

            this.skipped = 0;

            return [line(`the server's event loop has stood still for ${seconds(stillFor)} (since ${stamp(reading.beat)})${more}`, this.stall)];
        }

        if (!this.stall.logged) {
            return [];
        }

        const mark = this.limits.marks.findLast((each) => stillFor >= each * 1000);

        if (mark === undefined || mark <= this.stall.marked) {
            return [];
        }

        this.stall.marked = mark;

        return [line(`the server's event loop still stands, ${seconds(stillFor)} now (since ${stamp(reading.beat)})`, this.stall)];
    }
}
