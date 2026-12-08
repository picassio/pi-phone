// The loop watch's worker (PP-606, `loop-watch.ts`): each `lookMs` it reads the main thread's beat and label from the
// shared buffer and writes what `LoopClock` says to stderr (server.log) itself, synchronously: the main thread, whose
// loop stands still, would never pass its lines on. At each look it probes the main thread and the process in /proc
// (PP-611), every `sampleMs` while the beat is late, so the lines say what the main thread did while it stood. It also
// reads the main thread's timed synchronous calls (PP-612, `slow-calls.ts`): their totals and the newest slow ones.
import { readFileSync, writeSync } from "node:fs";
import { workerData } from "node:worker_threads";
import { clearLongestGc, LoopClock, loopShared, readGc, readLabel, type LOOP_WATCH, type LoopProbe } from "./loop-watch-clock.ts";
import { readSlowCalls, readTotals, slowShared } from "./slow-calls-shared.ts";

const { buffer, slowBuffer, limits, tid } = workerData as { buffer: SharedArrayBuffer; slowBuffer: SharedArrayBuffer; limits: typeof LOOP_WATCH; tid: number };
const view = loopShared(buffer);
const slowView = slowShared(slowBuffer);
const slow = () => readSlowCalls(slowView);
const clock = new LoopClock(limits);
/** The label as last read whole (one being written is read at the next look). */
let label = { label: "", labelAt: 0 };

/** Linux's USER_HZ, the unit of /proc's CPU times: 100 on every architecture Android runs on. */
const TICK_MS = 10;

/** A /proc stat file's state, CPU times (ms) and major faults (proc(5): fields 3, 14, 15, 12). */
function stat(path: string): { state: string; user: number; sys: number; majflt: number } {
    const text = readFileSync(path, "latin1");
    // The command name (field 2) is in parentheses and may hold spaces and parentheses itself.
    const fields = text.slice(text.lastIndexOf(")") + 2).split(" ");
    const number = (index: number) => {
        const value = Number(fields[index]);

        if (!Number.isFinite(value)) {
            throw new Error(`${path}: no number in field ${index + 3}: ${text}`);
        }

        return value;
    };

    return { state: fields[0]!, user: number(11) * TICK_MS, sys: number(12) * TICK_MS, majflt: number(9) };
}

/** The process's swapped-out memory, in bytes (`VmSwap` of /proc/self/status). */
function swapped(): number {
    const kilobytes = /^VmSwap:\s+(\d+) kB$/m.exec(readFileSync("/proc/self/status", "latin1"))?.[1];

    if (kilobytes === undefined) {
        throw new Error("/proc/self/status has no VmSwap line.");
    }

    return Number(kilobytes) * 1024;
}

const mainStat = `/proc/self/task/${tid}/stat`;
const memory = () => ({ rss: process.memoryUsage.rss(), swap: swapped() });
let delay = limits.lookMs;
let last = performance.now();

function look(): void {
    const mono = performance.now();
    const now = Date.now();
    const main = stat(mainStat);
    const all = stat("/proc/self/stat");
    const probe: LoopProbe = {
        at: now,
        mono,
        late: Math.max(0, mono - last - delay),
        state: main.state,
        user: main.user,
        sys: main.sys,
        majflt: main.majflt,
        processCpu: all.user + all.sys,
        processMajflt: all.majflt,
    };
    const beat = Number(Atomics.load(view.times, 0));
    const before = clock.stalledSince;

    last = mono;
    label = readLabel(view) ?? label;

    for (const line of clock.look(now, { beat, ...label, memory, probe, gc: readGc(view), calls: { totals: readTotals(slowView), slow } })) {
        writeSync(2, line);
    }

    if (clock.stalledSince !== undefined && clock.stalledSince !== before) {
        clearLongestGc(view);
    }

    // While the main thread is late with its beat, sample it often.
    delay = now - beat > limits.beatMs + limits.sampleMs ? limits.sampleMs : limits.lookMs;
    setTimeout(look, delay);
}

setTimeout(look, delay);
