/**
 * Timed synchronous calls (PP-612): each synchronous call into the kernel the main thread makes is timed, and one over
 * `slowMs` is logged with what it was and the code that called it, so a stall of the event loop names its cause.
 *
 * On the phone (PP-611, build #572) 26 of 40 stalls were the main thread running in the kernel for seconds (2.4–2.8 s of
 * system time in a 3.5 s stall), and what it had last started did not name the cause. V8's sampling profiler could
 * name it but can deadlock Node 26.12 (`fix/pp-612`, not merged), so the calls that can go into the kernel are timed
 * instead, once, by replacing them where every caller finds them:
 * - SQLite (`node:sqlite`): `DatabaseSync.prototype.exec` and `prepare`, `StatementSync.prototype.run`, `get`, `all`
 *   and `iterate`, and each step of an iteration: the app's databases and Pi Durable's, pi-para's and qmd's alike;
 * - `fs`'s `*Sync` functions;
 * - `child_process`'s `spawn`, `exec`, `execFile` and `fork` (their synchronous part: the fork happens in the call) and
 *   their `*Sync` forms;
 * - `zlib`'s `*Sync` functions.
 * The modules' named exports are updated too (`syncBuiltinESMExports`), so `import { readFileSync } from "node:fs"`
 * calls the timed one. Only the thread's that calls `timeSlowCalls`: a worker has modules of its own, and times its calls
 * itself (the wiki's worker, PP-615), its lines saying which thread they were in.
 *
 * What a call costs when it is not slow: two reads of the clock and two additions. Only one found slow builds its
 * text and stack (`Error.captureStackTrace` after the call, still in the frame that called it).
 *
 * Each slow call writes `pi-phone slow: <when it began> <ms> ms <kind> <what>; from <caller < …>`, at most `perHour`
 * an hour, and goes in the ring the loop watch's worker reads (`slow-calls-shared.ts`), so the stall line names the
 * slow calls it held, and the time in timed calls by kind.
 */
import childProcess from "node:child_process";
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { DatabaseSync, StatementSync } from "node:sqlite";
import zlib from "node:zlib";
import { addSlowCall, CALL_KINDS, commandWords, SLOW_CALLS, slowShared, sqlWords, shortFrames, writeTotals, type CallKind, type SlowShared } from "./slow-calls-shared.ts";

type Callable = (this: unknown, ...args: unknown[]) => unknown;

/** What a slow call was, from its `this` and arguments: the SQL's first words, the path, the command. */
type Subject = (self: unknown, args: unknown[]) => string;

/** The repository's root: frames in it are shown relative to it. */
const ROOT = join(import.meta.dirname, "../..");

/** ms and count for each kind, flat, in `CALL_KINDS` order: plain numbers, written to the shared buffer at beats. */
const totals = new Float64Array(CALL_KINDS.length * 2);

/** Calls under way: one timed call made inside another (exec calls execFile, which calls spawn) counts once. */
let depth = 0;

let installed: { view: SlowShared; limits: typeof SLOW_CALLS; logged: number[]; skipped: number; thread: string } | undefined;

/** The shared buffer the loop watch's worker reads; throws before `timeSlowCalls`. */
export function slowCallsShared(): SlowShared {
    if (installed === undefined) {
        throw new Error("The synchronous calls are not timed: timeSlowCalls() first.");
    }

    return installed.view;
}

/** The running totals into the shared buffer: at each beat of the loop watch. */
export function shareSlowCallTotals(): void {
    if (installed !== undefined) {
        writeTotals(installed.view, totals);
    }
}

/** Log a slow call and put it in the ring. Runs with `depth` held, so its own writes are not timed. */
function slow(wrapper: Callable, kind: CallKind, method: string, ms: number, what: () => string): void {
    const state = installed!;
    const end = Date.now();
    const holder: { stack?: string } = {};
    const limit = Error.stackTraceLimit;

    Error.stackTraceLimit = state.limits.frames;
    // Without the wrapper's frame: from the code that called it.
    Error.captureStackTrace(holder, wrapper);
    Error.stackTraceLimit = limit;
    let subject: string;

    try {
        subject = what();
    } catch (error) {
        subject = `(what it was not known: ${error instanceof Error ? error.message : String(error)})`;
    }

    const frames = shortFrames(holder.stack ?? "", ROOT);
    const text = `${kind} ${method}${subject === "" ? "" : ` ${subject}`}; from ${frames.length === 0 ? "no JavaScript" : frames.join(" < ")}`;

    addSlowCall(state.view, { end, ms, text });
    state.logged = state.logged.filter((at) => at > end - 3_600_000);

    if (state.logged.length >= state.limits.perHour) {
        state.skipped++;

        return;
    }

    state.logged.push(end);
    const more = state.skipped === 0 ? "" : ` (${state.skipped} slow call${state.skipped === 1 ? "" : "s"} before this one not logged: more than ${state.limits.perHour} an hour)`;

    state.skipped = 0;
    process.stderr.write(`pi-phone slow: ${new Date(end - ms).toISOString()} ${Math.round(ms)} ms ${state.thread === "" ? "" : `in ${state.thread}: `}${text}${more}\n`);
}

/** `original`, timed: calls over `slowMs` are logged. Its own properties go along (`exec`'s promisified form). */
function timed(original: Callable, kind: CallKind, method: string, subject: Subject): Callable {
    const index = CALL_KINDS.indexOf(kind) * 2;
    const limit = installed!.limits.slowMs;
    const wrapper = function (this: unknown, ...args: unknown[]): unknown {
        if (depth > 0) {
            return Reflect.apply(original, this, args);
        }

        depth++;
        const start = performance.now();

        try {
            return Reflect.apply(original, this, args);
        } finally {
            const ms = performance.now() - start;

            totals[index]! += ms;
            totals[index + 1]!++;

            if (ms > limit) {
                slow(wrapper, kind, method, ms, () => subject(this, args));
            }

            depth--;
        }
    };

    for (const key of Reflect.ownKeys(original)) {
        if (key !== "prototype" && key !== "arguments" && key !== "caller") {
            Object.defineProperty(wrapper, key, Object.getOwnPropertyDescriptor(original, key)!);
        }
    }

    return wrapper;
}

/** Replace `target[name]` with its timed form. */
function replace(target: object, name: string, kind: CallKind, subject: Subject, method = name): void {
    const original: unknown = Reflect.get(target, name);

    if (typeof original !== "function") {
        throw new Error(`${kind}: ${name} is not a function, so it cannot be timed.`);
    }

    Reflect.set(target, name, timed(original as Callable, kind, method, subject));
}

const quoted = (text: string) => JSON.stringify(text);

/** A module's `*Sync` functions; some are there only on some systems (`fs.lchmodSync` is undefined on Linux). */
const syncFunctions = (module: object) => Object.keys(module).filter((key) => key.endsWith("Sync") && typeof Reflect.get(module, key) === "function");

/** A path, an fd, or what the first argument was, cut to its last 160 characters. */
function pathOf(value: unknown): string {
    const text =
        typeof value === "string"
            ? value
            : value instanceof URL
              ? value.pathname
              : Buffer.isBuffer(value)
                ? value.toString()
                : typeof value === "number"
                  ? `fd ${value}`
                  : `(${typeof value})`;

    return text.length > 160 ? `…${text.slice(-160)}` : text;
}

/** A byte count of zlib's input. */
function sizeOf(value: unknown): string {
    if (typeof value === "string") {
        return `${Buffer.byteLength(value)} bytes`;
    }

    if (ArrayBuffer.isView(value) || value instanceof ArrayBuffer) {
        return `${value.byteLength} bytes`;
    }

    return `(${typeof value})`;
}

/** The SQL a statement was made from (its source, never `expandedSQL`, which has the values). */
const statementSql = (statement: unknown) => quoted(sqlWords((statement as StatementSync).sourceSQL));

/**
 * Time the main thread's synchronous calls into the kernel, once, before the code that calls them is loaded (main.ts,
 * by `startLoopWatch`): a module that copied a function out before keeps the untimed one. A worker thread times its
 * own, naming itself in its lines (`thread`: "the wiki's worker" writes `… ms in the wiki's worker: sqlite …`).
 */
export function timeSlowCalls(limits = SLOW_CALLS, thread = ""): SlowShared {
    if (installed !== undefined) {
        throw new Error("The synchronous calls are timed already.");
    }

    // An iterator's prototype, from a statement made before `prepare` is timed.
    const probe = new DatabaseSync(":memory:");
    const iterator: object = probe.prepare("SELECT 1").iterate();

    probe.close();
    installed = { view: slowShared(), limits, logged: [], skipped: 0, thread };

    const sqlArgument: Subject = (_self, args) => quoted(sqlWords(String(args[0])));

    replace(DatabaseSync.prototype, "exec", "sqlite", sqlArgument);
    replace(DatabaseSync.prototype, "prepare", "sqlite", sqlArgument);

    for (const name of ["run", "get", "all"]) {
        replace(StatementSync.prototype, name, "sqlite", statementSql);
    }

    // An iteration runs its statement step by step, in its iterator's `next`: each step is timed, and named by its
    // statement.
    const statements = new WeakMap<object, unknown>();
    const iterate = StatementSync.prototype.iterate as unknown as Callable;

    StatementSync.prototype.iterate = function (this: unknown, ...args: unknown[]) {
        const iteration = Reflect.apply(iterate, this, args) as object;

        statements.set(iteration, this);

        return iteration;
    } as unknown as StatementSync["iterate"];
    replace(StatementSync.prototype, "iterate", "sqlite", statementSql);
    replace(Object.getPrototypeOf(iterator) as object, "next", "sqlite", (self) => statementSql(statements.get(self as object)), "iterate (a step)");

    for (const name of syncFunctions(fs)) {
        replace(fs, name, "fs", (_self, args) => pathOf(args[0]));
    }

    // A file and its arguments; `exec` and `execSync` take a shell's command line.
    const file: Subject = (_self, args) => commandWords([String(args[0]), ...(Array.isArray(args[1]) ? args[1].map(String) : [])]);
    const line: Subject = (_self, args) => commandWords(String(args[0]).trim().split(/\s+/));

    for (const name of ["spawn", "execFile", "fork", "spawnSync", "execFileSync"]) {
        replace(childProcess, name, "child_process", file);
    }

    replace(childProcess, "exec", "child_process", line);
    replace(childProcess, "execSync", "child_process", line);

    for (const name of syncFunctions(zlib)) {
        replace(zlib, name, "zlib", (_self, args) => sizeOf(args[0]));
    }

    syncBuiltinESMExports();

    return installed.view;
}
