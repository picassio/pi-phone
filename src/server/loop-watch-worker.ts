// The loop watch's worker (PP-606, `loop-watch.ts`): each `lookMs` it reads the main thread's beat and label from the
// shared buffer and writes what `LoopClock` says to stderr (server.log) itself, synchronously: the main thread, whose
// loop stands still, would never pass its lines on.
import { writeSync } from "node:fs";
import { workerData } from "node:worker_threads";
import { LoopClock, loopShared, readLabel, type LOOP_WATCH } from "./loop-watch-clock.ts";

const { buffer, limits } = workerData as { buffer: SharedArrayBuffer; limits: typeof LOOP_WATCH };
const view = loopShared(buffer);
const clock = new LoopClock(limits);
/** The label as last read whole (one being written is read at the next look). */
let label = { label: "", labelAt: 0 };

setInterval(() => {
    label = readLabel(view) ?? label;

    for (const line of clock.look(Date.now(), { beat: Number(Atomics.load(view.times, 0)), ...label, rss: process.memoryUsage.rss() })) {
        writeSync(2, line);
    }
}, limits.lookMs);
