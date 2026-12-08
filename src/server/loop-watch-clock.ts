/**
 * What the loop watch (PP-606, `loop-watch.ts`) writes to server.log, as a pure clock: given the time now, the main
 * thread's last beat, what it last started, and what the worker measured, the lines to log. No I/O and no timers, so
 * tests drive it.
 *
 * A stall is a beat older than `stallMs`: the server's event loop stood still, so it answered nothing, not even the
 * app's `GET /`, and the app showed "Starting…" over a server that ran (2026-12-07). Each stall gets a line as it is
 * seen, again at `marks` while it lasts, and one when the loop runs again; at most `perHour` stalls an hour are logged,
 * and the next logged line counts those that were not.
 *
 * Each line also says what the stall was (PP-611: 74 stalls on the phone, most labelled with trivial routes, so what
 * had started did not explain them): from the worker's probes of the main thread taken while it stood, its CPU time,
 * the major page faults (swap-in), its scheduler state (R, S, D), how much of the time the phone slept (wall clock
 * against monotonic) or the worker itself did not run (the whole process stood), and the garbage collector's time,
 * which the main thread reports only once its loop runs again (`PerformanceObserver`), so the last line waits a beat
 * for it. `stallCause` names the likeliest of these.
 *
 * With the main thread's synchronous calls timed (PP-612, `slow-calls.ts`), the last line also says how long the stall
 * spent in them by kind, as the beats before and after it wrote, and names the slow ones that ran in it.
 */
import { constants } from "node:perf_hooks";
import { describeCalls, type CallTotals, type SlowCall } from "./slow-calls-shared.ts";

/** What the worker reads of the main thread and the process at one moment (`loop-watch-worker.ts`). */
export type LoopProbe = {
    /** When (ms since the epoch, the wall clock the beat uses). */
    at: number;
    /** When, by the worker's monotonic clock (`performance.now()`), which stands while the phone sleeps. */
    mono: number;
    /** How much later than asked the worker ran this probe (ms): the whole process stood, or got no CPU. */
    late: number;
    /** The main thread's scheduler state (`/proc/self/task/<tid>/stat`): R runs, S sleeps, D waits on I/O. */
    state: string;
    /** The main thread's CPU time in user and kernel mode (ms), and its major page faults. */
    user: number;
    sys: number;
    majflt: number;
    /** The whole process's CPU time (ms) and major page faults (`/proc/self/stat`): GC helpers, the libuv pool. */
    processCpu: number;
    processMajflt: number;
};

/** The garbage collector's totals as the main thread wrote them, and its longest since the worker last cleared it. */
export type GcTotals = { ms: number; count: number; longestMs: number; longestKind: number };

/** The main thread's state as the worker reads it from the shared buffer, and what it measured now. */
export type LoopReading = {
    /** When the main thread last beat (ms since the epoch). */
    beat: number;
    /** What the main thread last started (`loopLabel`), and when; "" when nothing yet. */
    label: string;
    labelAt: number;
    /** The process's resident and swapped-out memory, in bytes: read only for a line. */
    memory: () => { rss: number; swap: number };
    probe: LoopProbe;
    gc: GcTotals;
    /** The main thread's timed calls (`slow-calls.ts`): the totals its last beat wrote, and the newest slow ones. */
    calls?: { totals: CallTotals; slow: () => SlowCall[] };
};

/** The most of a label kept, in bytes. */
export const LABEL_BYTES = 240;

/**
 * The shared buffer: the beat and the label's time (two 64-bit ms), the label's length and a sequence number (odd while
 * the label is written), the label's UTF-8 bytes, then the garbage collector's totals (64-bit: µs in all, count,
 * longest µs, its kind).
 */
export type LoopShared = { times: BigInt64Array; meta: Int32Array; bytes: Uint8Array; gc: BigInt64Array };

export function loopShared(buffer = new SharedArrayBuffer(24 + LABEL_BYTES + 32)): LoopShared {
    return {
        times: new BigInt64Array(buffer, 0, 2),
        meta: new Int32Array(buffer, 16, 2),
        bytes: new Uint8Array(buffer, 24, LABEL_BYTES),
        gc: new BigInt64Array(buffer, 24 + LABEL_BYTES, 4),
    };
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

/** The garbage collector's totals as the worker reads them. */
export function readGc(view: LoopShared): GcTotals {
    return {
        ms: Number(Atomics.load(view.gc, 0)) / 1000,
        count: Number(Atomics.load(view.gc, 1)),
        longestMs: Number(Atomics.load(view.gc, 2)) / 1000,
        longestKind: Number(Atomics.load(view.gc, 3)),
    };
}

/** The main thread adds a collection it was told of (`PerformanceObserver` 'gc'). */
export function addGc(view: LoopShared, ms: number, kind: number): void {
    const us = BigInt(Math.round(ms * 1000));

    Atomics.add(view.gc, 0, us);
    Atomics.add(view.gc, 1, 1n);

    if (us > Atomics.load(view.gc, 2)) {
        Atomics.store(view.gc, 2, us);
        Atomics.store(view.gc, 3, BigInt(kind));
    }
}

/** The worker clears the longest collection as a stall begins, so the last line has the stall's own. */
export function clearLongestGc(view: LoopShared): void {
    Atomics.store(view.gc, 2, 0n);
    Atomics.store(view.gc, 3, 0n);
}

export const LOOP_WATCH = {
    /** How often the main thread beats. */
    beatMs: 500,
    /** How often the worker looks. */
    lookMs: 1000,
    /** How often it looks while the beat is late: the main thread's state is sampled at each look. */
    sampleMs: 250,
    /** A beat older than this is a stall: the app's `GET /` waits 2 s (MainActivity.answers). */
    stallMs: 2000,
    /** While a stall lasts, a line again once it is this old (seconds). */
    marks: [10, 30, 60, 120, 300, 600],
    /** At most this many stalls an hour get lines. */
    perHour: 20,
};

/** What the worker measured over a stall, from its last probe before the stall to its newest. */
export type StallMeasures = {
    /** The monotonic time between the probes: the time the phone was awake. */
    ms: number;
    /** The wall clock's time beyond it: the phone slept. */
    sleptMs: number;
    /** How much later than asked the worker's own probes ran: the whole process stood. */
    lateMs: number;
    /** The main thread's CPU time, of which in the kernel, and the whole process's. */
    cpuMs: number;
    sysMs: number;
    processCpuMs: number;
    majflt: number;
    mainMajflt: number;
    /** The main thread's states as sampled while it stood (R, S, D…), with how often each. */
    states: Record<string, number>;
    /** The collector's work in it; undefined until the loop runs again and the main thread has reported it. */
    gc: { ms: number; count: number; longestMs: number; longestKind: number } | undefined;
};

/** Faults a second that make a busy kernel look like swap-in. */
const SWAP_FAULTS_PER_SECOND = 100;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`;

export function gcKind(kind: number): string {
    switch (kind) {
        case constants.NODE_PERFORMANCE_GC_MAJOR:
            return "major";
        case constants.NODE_PERFORMANCE_GC_MINOR:
            return "minor";
        case constants.NODE_PERFORMANCE_GC_INCREMENTAL:
            return "incremental";
        case constants.NODE_PERFORMANCE_GC_WEAKCB:
            return "weak callbacks";
        default:
            return `kind ${kind}`;
    }
}

/**
 * The likeliest cause of a stall, from its measures, first match wins: the phone slept; the whole process stood (the
 * worker did not run either: frozen by Android, or no CPU for it); the garbage collector; waiting on I/O (D), swap-in
 * when there were major faults; the main thread's own work, in the kernel and with many major faults being swap-in;
 * runnable without a CPU (R); asleep in a synchronous wait (S).
 */
export function stallCause(m: StallMeasures): string {
    const samples = Object.values(m.states).reduce((sum, count) => sum + count, 0);
    const most = (state: string) => samples > 0 && (m.states[state] ?? 0) * 2 >= samples;

    if (m.sleptMs * 2 >= m.ms + m.sleptMs && m.sleptMs > 0) {
        return "the phone slept";
    }

    if (m.lateMs * 2 >= m.ms && m.lateMs > 0) {
        return "the whole process stood (frozen, or no CPU for it)";
    }

    if (m.gc !== undefined && m.gc.ms * 2 >= m.ms) {
        return "garbage collection";
    }

    if (most("D")) {
        return m.majflt > 0 ? "swap-in (waiting on pages)" : "waiting on I/O";
    }

    if (m.cpuMs * 2 >= m.ms && m.ms > 0) {
        if (m.sysMs * 2 < m.cpuMs) {
            return "synchronous work";
        }

        return m.majflt >= (SWAP_FAULTS_PER_SECOND * m.ms) / 1000 ? "swap-in (in the kernel)" : "work in the kernel";
    }

    if (most("R")) {
        return "runnable but no CPU";
    }

    if (most("S")) {
        return "a synchronous wait (asleep)";
    }

    return "unclear";
}

/** The measures as a line's part: `cpu 6.8 s of 7.5 s (sys 0.2 s; process 7.9 s), majflt 1200 (main 900), …`. */
export function describeStall(m: StallMeasures): string {
    const states = Object.entries(m.states)
        .sort((a, b) => b[1] - a[1])
        .map(([state, count]) => `${state} ${count}`)
        .join(" ");
    const gc =
        m.gc === undefined
            ? "GC not known yet"
            : `GC ${seconds(m.gc.ms)} in ${m.gc.count}${m.gc.count === 0 ? "" : ` (longest ${seconds(m.gc.longestMs)}, ${gcKind(m.gc.longestKind)})`}`;

    return [
        `cpu ${seconds(m.cpuMs)} of ${seconds(m.ms)} (sys ${seconds(m.sysMs)}; process ${seconds(m.processCpuMs)})`,
        `majflt ${m.majflt} (main ${m.mainMajflt})`,
        `state ${states === "" ? "not sampled" : states}`,
        gc,
        `slept ${seconds(m.sleptMs)}`,
        `watch late ${seconds(m.lateMs)}`,
    ].join(", ");
}

/** The newest probes kept, to find the one before a stall began. */
const PROBES_KEPT = 16;

type Stall = {
    since: number;
    marked: number;
    logged: boolean;
    label: string;
    labelAt: number;
    /** The newest probe from before the stall, and those since. */
    base: LoopProbe;
    probes: LoopProbe[];
    gcBase: GcTotals;
    /** The timed calls' totals as of its last beat. */
    callsBase: CallTotals | undefined;
    /** The main thread's first beat after it, the probe then, and the timed calls' totals that beat wrote. */
    resumed: { beat: number; probe: LoopProbe; calls: CallTotals | undefined } | undefined;
};

export class LoopClock {
    /** The stall under way, as read in it. */
    private stall: Stall | undefined;
    /** When each logged stall of the last hour began. */
    private logged: number[] = [];
    /** Stalls not logged since the last line that said so. */
    private skipped = 0;
    private probes: LoopProbe[] = [];

    private readonly limits: typeof LOOP_WATCH;

    constructor(limits = LOOP_WATCH) {
        this.limits = limits;
    }

    /** When the stall under way began (its last beat), for the worker to clear the longest collection as one begins. */
    get stalledSince(): number | undefined {
        return this.stall?.since;
    }

    /** The measures of a stall up to `end`, its states from the probes while the main thread stood. */
    private measures(stall: Stall, end: LoopProbe, gc: GcTotals | undefined): StallMeasures {
        const { base } = stall;
        const ms = end.mono - base.mono;
        const until = stall.resumed?.beat ?? Number.POSITIVE_INFINITY;
        const states: Record<string, number> = {};
        let lateMs = 0;

        for (const probe of stall.probes) {
            if (probe.at > end.at) {
                break;
            }

            lateMs += probe.late;

            // Up to a beat and a look after its last beat, the main thread may have idled as it should.
            if (probe.at > stall.since + this.limits.beatMs + this.limits.sampleMs && probe.at < until) {
                states[probe.state] = (states[probe.state] ?? 0) + 1;
            }
        }

        return {
            ms,
            sleptMs: Math.max(0, end.at - base.at - ms),
            lateMs,
            cpuMs: end.user + end.sys - base.user - base.sys,
            sysMs: end.sys - base.sys,
            processCpuMs: end.processCpu - base.processCpu,
            majflt: end.processMajflt - base.processMajflt,
            mainMajflt: end.majflt - base.majflt,
            states,
            gc:
                gc === undefined
                    ? undefined
                    : { ms: gc.ms - stall.gcBase.ms, count: gc.count - stall.gcBase.count, longestMs: gc.longestMs, longestKind: gc.longestKind },
        };
    }

    /** The lines to log now, each with its newline. */
    look(now: number, reading: LoopReading): string[] {
        const stamp = (at: number) => new Date(at).toISOString();
        const line = (text: string, stall: Stall, end: LoopProbe, gc: GcTotals | undefined, calls = "") => {
            const { since, label, labelAt } = stall;
            const doing = label === "" ? "nothing labelled had started" : `last started: ${label} (${seconds(Math.max(0, since - labelAt))} before it stood still)`;
            const { rss, swap } = reading.memory();
            const measures = this.measures(stall, end, gc);

            return `pi-phone loop: ${stamp(now)} ${text}; ${doing}; rss ${megabytes(rss)}, swap ${megabytes(swap)}; while still: ${describeStall(measures)}; likely ${stallCause(measures)}${calls}\n`;
        };
        const out: string[] = [];

        this.probes.push(reading.probe);

        if (this.probes.length > PROBES_KEPT) {
            this.probes.shift();
        }

        if (this.stall !== undefined) {
            this.stall.probes.push(reading.probe);
        }

        if (this.stall !== undefined && reading.beat > this.stall.since) {
            const stall = this.stall;

            stall.resumed ??= { beat: reading.beat, probe: reading.probe, calls: reading.calls?.totals };

            // The loop runs again: the line waits for the main thread's next beat, by when it has reported the
            // collections of the stall; or, should it stand again first, goes without them.
            const reported = reading.beat > stall.resumed.beat;

            if (!reported && now - stall.resumed.beat <= this.limits.stallMs) {
                return [];
            }

            this.stall = undefined;

            // The time it stood still, from its last beat before to its first after (at most `beatMs` more than it
            // was). What had started is as read during the stall: the main thread may have started something else since.
            if (stall.logged) {
                const { callsBase } = stall;
                const { beat, calls } = stall.resumed;

                out.push(
                    line(
                        `the server's event loop runs again after about ${seconds(beat - stall.since)} still (since ${stamp(stall.since)})`,
                        stall,
                        stall.resumed.probe,
                        reported ? reading.gc : undefined,
                        callsBase === undefined || calls === undefined || reading.calls === undefined
                            ? ""
                            : `; ${describeCalls(callsBase, calls, reading.calls.slow(), stall.since, beat)}`,
                    ),
                );
            }

            if (reported) {
                return out;
            }
        }

        const stillFor = now - reading.beat;

        if (stillFor <= this.limits.stallMs) {
            return out;
        }

        if (this.stall === undefined) {
            this.logged = this.logged.filter((at) => at > now - 3_600_000);
            const logged = this.logged.length < this.limits.perHour;
            const base = this.probes.findLast((probe) => probe.at <= reading.beat) ?? this.probes[0]!;

            this.stall = {
                since: reading.beat,
                marked: 0,
                logged,
                label: reading.label,
                labelAt: reading.labelAt,
                base,
                probes: this.probes.filter((probe) => probe.at > base.at),
                gcBase: reading.gc,
                callsBase: reading.calls?.totals,
                resumed: undefined,
            };

            if (!logged) {
                this.skipped++;

                return out;
            }

            this.logged.push(now);
            const more = this.skipped === 0 ? "" : ` (${this.skipped} stall${this.skipped === 1 ? "" : "s"} before this one not logged: more than ${this.limits.perHour} an hour)`;

            this.skipped = 0;
            out.push(line(`the server's event loop has stood still for ${seconds(stillFor)} (since ${stamp(reading.beat)})${more}`, this.stall, reading.probe, undefined));

            return out;
        }

        if (!this.stall.logged) {
            return out;
        }

        const mark = this.limits.marks.findLast((each) => stillFor >= each * 1000);

        if (mark === undefined || mark <= this.stall.marked) {
            return out;
        }

        this.stall.marked = mark;
        out.push(line(`the server's event loop still stands, ${seconds(stillFor)} now (since ${stamp(reading.beat)})`, this.stall, reading.probe, undefined));

        return out;
    }
}
