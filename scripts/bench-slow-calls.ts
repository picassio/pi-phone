/**
 * What timing the main thread's synchronous calls costs (PP-612, `src/server/slow-calls.ts`) when none is slow: 100,000
 * SQLite `get`s of one row by its key, the cheapest call the server makes often, in a Node of its own with the calls
 * timed and one without, taking turns; also `fs.statSync`. Prints each run's ns a call, and the medians.
 *
 *   node scripts/bench-slow-calls.ts [--runs 7] [--calls 100000]
 *
 * For a machine (the devbox), not the phone.
 */
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { parseArgs } from "node:util";
import { timeSlowCalls } from "../src/server/slow-calls.ts";

const { values } = parseArgs({
    options: {
        runs: { type: "string", default: "7" },
        calls: { type: "string", default: "100000" },
        // In the child: whether to time the calls.
        child: { type: "string" },
    },
});
const calls = Number(values.calls);

type Result = { get: number; stat: number; clock: number };

/** One run in this process: ns per `get`, per `statSync`, and per read of the clock (`performance.now()`). */
function measure(timed: boolean): Result {
    if (timed) {
        timeSlowCalls();
    }

    const db = new DatabaseSync(":memory:");

    db.exec("CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT)");
    const insert = db.prepare("INSERT INTO t (id, name) VALUES (?, ?)");

    for (let id = 0; id < 1000; id++) {
        insert.run(id, `name ${id}`);
    }

    const statement = db.prepare("SELECT id, name FROM t WHERE id = ?");
    let sum = 0;
    const gets = () => {
        for (let n = 0; n < calls; n++) {
            sum += (statement.get(n % 1000) as { id: number }).id;
        }
    };
    const stats = () => {
        for (let n = 0; n < calls / 10; n++) {
            sum += statSync(import.meta.filename).size;
        }
    };

    // Warm up, so both are optimised.
    gets();
    stats();
    let start = performance.now();

    gets();
    const get = ((performance.now() - start) * 1e6) / calls;

    start = performance.now();
    stats();
    const stat = ((performance.now() - start) * 1e6) / (calls / 10);

    start = performance.now();

    for (let n = 0; n < calls; n++) {
        sum += performance.now();
    }

    const clock = ((performance.now() - start) * 1e6) / calls;

    if (sum === 0) {
        throw new Error("nothing read");
    }

    return { get, stat, clock };
}

if (values.child !== undefined) {
    console.log(JSON.stringify(measure(values.child === "on")));
} else {
    const results: Record<"off" | "on", Result[]> = { off: [], on: [] };

    for (let run = 0; run < Number(values.runs); run++) {
        for (const mode of ["off", "on"] as const) {
            const ran = spawnSync(process.execPath, [import.meta.filename, "--child", mode, "--calls", String(calls)], { encoding: "utf8" });

            if (ran.status !== 0) {
                throw new Error(`${mode}: ${ran.stderr}`);
            }

            const result = JSON.parse(ran.stdout) as Result;

            results[mode].push(result);
            console.log(`run ${run + 1} ${mode}: get ${result.get.toFixed(0)} ns, statSync ${result.stat.toFixed(0)} ns, a clock read ${result.clock.toFixed(0)} ns`);
        }
    }

    const median = (numbers: number[]) => numbers.toSorted((a, b) => a - b)[Math.floor(numbers.length / 2)]!;

    for (const kind of ["get", "stat"] as const) {
        const off = median(results.off.map((each) => each[kind]));
        const on = median(results.on.map((each) => each[kind]));

        console.log(`${kind}: off ${off.toFixed(0)} ns, on ${on.toFixed(0)} ns, +${(on - off).toFixed(0)} ns a call (${(((on - off) / off) * 100).toFixed(1)}%)`);
    }

    console.log(`a read of the clock: ${median([...results.off, ...results.on].map((each) => each.clock)).toFixed(0)} ns (a timed call reads it twice)`);
}
