/**
 * The loop watch (PP-606): a worker thread that sees the server's event loop stand still and says so in server.log,
 * with when, for how long, and what the main thread last started (an HTTP route, a session's event stream, a tool).
 * On 2026-12-07 a session would not open and the reopened app showed "Starting…" over a server that had run for a day:
 * one that does not answer `GET /` in 2 s looks like one that starts, and the log had nothing.
 *
 * The main thread beats (a timer writes the time into a shared buffer) and writes a label as it starts something
 * (`loopLabel`, a few bytes copied); the worker reads both each second and writes its lines itself, synchronously to
 * stderr (server.log), as the main thread's own writes wait for its loop. What the lines say: `loop-watch-clock.ts`.
 *
 * So the lines can say what a stall was (PP-611), the main thread also adds each garbage collection it is told of to the
 * shared buffer, and gives the worker its thread id, to read its CPU time, faults and state in /proc.
 *
 * So they can name the code behind a stall (PP-612), starting the watch also times the main thread's synchronous calls
 * into the kernel (`slow-calls.ts`): each beat writes the time spent in them, and the worker reads the slow ones.
 */
import { PerformanceObserver, type PerformanceNodeEntry } from "node:perf_hooks";
import { Worker } from "node:worker_threads";
import { addGc, LOOP_WATCH, loopShared, readLabel } from "./loop-watch-clock.ts";
import { shareSlowCallTotals, timeSlowCalls } from "./slow-calls.ts";
import { SLOW_CALLS } from "./slow-calls-shared.ts";

const shared = loopShared();
const encoder = new TextEncoder();

/**
 * What the main thread starts now: one line, its secrets left out by the caller (a path, never its query). Costs a
 * copy of at most `LABEL_BYTES` (what does not fit is left out), so it is called on every request.
 */
export function loopLabel(text: string, now = Date.now()): void {
    const { times, meta, bytes } = shared;

    Atomics.add(meta, 1, 1);
    const { written } = encoder.encodeInto(text.replace(/[\r\n\t]+/g, " "), bytes);

    Atomics.store(meta, 0, written);
    Atomics.store(times, 1, BigInt(now));
    Atomics.add(meta, 1, 1);
}

/** What `loopLabel` wrote last, as the worker reads it (for tests). */
export const loopLabelNow = () => readLabel(shared);

let running: { worker: Worker; beat: NodeJS.Timeout; gc: PerformanceObserver } | undefined;

/**
 * Start the watch: time the main thread's synchronous calls (once a process), then its beat and the worker. Neither
 * holds the process open.
 */
export function startLoopWatch(limits = LOOP_WATCH, slowLimits = SLOW_CALLS): void {
    if (running !== undefined) {
        throw new Error("The loop watch runs already.");
    }

    const slow = timeSlowCalls(slowLimits);
    // The calls' totals before the beat's time: a worker that sees the beat sees the totals as of it.
    const beat = () => {
        shareSlowCallTotals();
        Atomics.store(shared.times, 0, BigInt(Date.now()));
    };

    beat();
    const timer = setInterval(beat, limits.beatMs);

    timer.unref();
    // Told after the loop runs again: the worker's last line of a stall waits a beat for it.
    const gc = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
            addGc(shared, entry.duration, ((entry as PerformanceNodeEntry).detail as { kind: number }).kind);
        }
    });

    gc.observe({ entryTypes: ["gc"] });
    // On Linux the main thread's id is the process's.
    const worker = new Worker(new URL("./loop-watch-worker.ts", import.meta.url), {
        workerData: { buffer: shared.bytes.buffer, slowBuffer: slow.head.buffer, limits, tid: process.pid },
    });

    worker.unref();
    worker.on("error", (error) => console.error("The loop watch stopped:", error));
    running = { worker, beat: timer, gc };
}

/** Stop it (tests). */
export async function stopLoopWatch(): Promise<void> {
    if (running === undefined) {
        return;
    }

    clearInterval(running.beat);
    running.gc.disconnect();
    await running.worker.terminate();
    running = undefined;
}
