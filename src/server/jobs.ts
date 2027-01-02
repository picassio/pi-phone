/**
 * One job shape for background work that outlives the call that starts it (PP-731, after Chord's jobs, its design §15):
 * machine-tool installs, Stop of what a session left running, site learning runs, video making, CI watches.
 *
 * - **Intent:** `start` writes the job's record (`running`, its arguments, when) before any of its work begins, in a file
 *   of its own (`<data>/jobs/<id>.json`), so a crash at any later moment finds it.
 * - **Run:** the work's output goes into a bounded tail (`OutputBuffer` of `chord/output`: the last lines, at most
 *   `maxBytes`), and its status (a few words: "installing ffmpeg", "pending") beside it. Each change is a mark; commits are
 *   paced by Chord's `Progress` (the first at once, then at most one each `paceMs` and by size at 100 KiB/s; changes
 *   meanwhile fold into the next): each commit writes the record and tells the owner's tabs once.
 * - **Finish:** `finish` (a result) or `fail` (an error in words) ends it, its output kept; the last commit waits for the
 *   one in flight. Ended records of a kind beyond `keep` go, oldest first.
 * - **Crash or restart:** a record found `running` when the server starts was cut off: it is recorded `interrupted`, its
 *   output kept, at the time it was last written (as Chord's in-memory runs, aborted on restart). Work that Pi Durable
 *   carries on across the restart (a CI watch's task) starts a job of its own again, by the same key; the cut-off one
 *   stays as it ended. A clean stop of the server records the jobs it stops under the same way (`interrupt`).
 *
 * Work counters (`work.ts`): `job.start`, `job.mark` (every change), `job.commit` (paced writes, each one change event),
 * `job.end`. Tests assert those counts, not times.
 */
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonValue } from "@earendil-works/chord/json";
import { type BoundedOutput, OutputBuffer, type OutputLimits, Progress, type ProgressClock } from "@earendil-works/chord/output";
import { countWork } from "./work.ts";

export type JobPhase = "running" | "done" | "failed" | "interrupted";

export type JobRecord = {
    id: string;
    /** What kind of work: `machine-tools.install`, `background.stop`, `sites.learn`, `video.make`, `ci.watch`. */
    kind: string;
    /** What it does, in words. */
    label: string;
    args: JsonValue;
    /** The conversation it works for, when it works for one. */
    conversation?: number;
    /** Its key, when its kind finds it by one (a CI watch's run, a site's learning run). */
    key?: string;
    phase: JobPhase;
    startedAt: number;
    /** When it was last written. */
    at: number;
    endedAt?: number;
    /** Its latest status, in a few words. */
    status?: string;
    /** The end of its output, and what the bound dropped of it. */
    output: BoundedOutput;
    result?: JsonValue;
    error?: string;
    /** An interrupted job was told (to Pi or the owner): it is told once. */
    told?: true;
};

export type JobsOptions = {
    dataDir: string;
    now?: () => number;
    /** The clock commits are paced on (tests: a fake one). */
    clock?: ProgressClock;
    /** The least time between two commits of a job: at most 1000 / `paceMs` writes and change events a second. */
    paceMs?: number;
    /** The output kept of each job. */
    limits?: OutputLimits;
    /** Ended jobs kept of each kind. */
    keep?: number;
    /** A job's record was written: the owner's tabs hear it (paced). */
    changed?: (record: JobRecord) => void;
    log?: (line: string) => void;
};

/** A commit each 250 ms at most: four a second. */
export const JOB_PACE_MS = 250;
/** The tail of a job's output: its last 200 lines, 8 KB at most. */
export const JOB_OUTPUT: OutputLimits = { maxBytes: 8 * 1024, maxLines: 200, retain: "tail" };
export const JOB_KEEP = 20;
/** What an interrupted job's error says. */
export const INTERRUPTED = "pi-phone stopped while it ran (a restart, an update or a crash)";

const ID = /^[a-z0-9]{6,16}-[0-9a-f]{6}$/;

/**
 * A job as Running now, the owner's tabs (each paced commit as a `job` event) and Pi's `jobs` tool see it (PP-733): what it
 * is and does, where it got to, and the end of its output; never its arguments nor its result.
 */
export type JobView = {
    id: string;
    kind: string;
    label: string;
    phase: JobPhase;
    startedAt: number;
    /** When it was last written: the newer of two views of a job is the one with the later `at`. */
    at: number;
    endedAt?: number;
    status?: string;
    /** The end of its output (`JOB_OUTPUT`: its last 200 lines, 8 KB at most). */
    tail: string;
    /** The lines before `tail` the bound dropped. */
    droppedLines: number;
    conversation?: number;
    error?: string;
};

/** A record as its view. */
export function jobView(record: JobRecord): JobView {
    return {
        id: record.id,
        kind: record.kind,
        label: record.label,
        phase: record.phase,
        startedAt: record.startedAt,
        at: record.at,
        ...(record.endedAt === undefined ? {} : { endedAt: record.endedAt }),
        ...(record.status === undefined ? {} : { status: record.status }),
        tail: record.output.text,
        droppedLines: record.output.droppedLines,
        ...(record.conversation === undefined ? {} : { conversation: record.conversation }),
        ...(record.error === undefined ? {} : { error: record.error }),
    };
}

/** How long Running now shows a job a restart cut off, after it was cut off. */
export const CUT_OFF_SHOWN_MS = 24 * 60 * 60_000;

/**
 * The jobs Running now shows (PP-733), of `records` newest first: those running, and those a restart cut off within
 * `CUT_OFF_SHOWN_MS`, unless a later job of the same kind and key carries its work on (a CI watch Pi Durable resumed).
 */
export function shownJobs(records: readonly JobRecord[], now: number): JobRecord[] {
    return records.filter(
        (record) =>
            record.phase === "running" ||
            (record.phase === "interrupted" &&
                now - (record.endedAt ?? record.at) < CUT_OFF_SHOWN_MS &&
                (record.key === undefined || !records.some((later) => later.kind === record.kind && later.key === record.key && later.startedAt > record.startedAt))),
    );
}

/** `value` as JSON keeps it (a copy; undefined members out). */
export function jsonOf(value: unknown): JsonValue {
    return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}
const NO_OUTPUT: BoundedOutput = { text: "", droppedBytes: 0, droppedLines: 0 };

/** A running job: its output and status, then its end. Changes after the end are ignored. */
export class Job {
    readonly id: string;
    readonly #jobs: Jobs;
    readonly #record: JobRecord;
    readonly #buffer: OutputBuffer;
    readonly #progress: Progress;
    /** Its end, from the moment it was asked: nothing is taken after it. */
    #ending: Promise<void> | undefined;
    /** The paced commit in flight (its file written on the thread pool), while one is. */
    #committing: Promise<number> | undefined;

    constructor(jobs: Jobs, record: JobRecord, limits: OutputLimits, paceMs: number, clock: ProgressClock | undefined) {
        this.id = record.id;
        this.#jobs = jobs;
        this.#record = record;
        this.#buffer = new OutputBuffer(limits);
        this.#progress = new Progress(
            () => this.#commit(),
            (error) => jobs.log(`job ${record.id} (${record.kind}) not written: ${String(error)}`),
            paceMs,
            clock,
        );
    }

    /** A copy of its record as it is now (its output included). */
    get record(): JobRecord {
        return structuredClone({ ...this.#record, output: this.#output() });
    }

    get ended(): boolean {
        return this.#ending !== undefined;
    }

    get kind(): string {
        return this.#record.kind;
    }

    get key(): string | undefined {
        return this.#record.key;
    }

    get status(): string | undefined {
        return this.#record.status;
    }

    /** Output of the work, as it comes. */
    write(chunk: string): void {
        if (this.#ending !== undefined || chunk === "") {
            return;
        }

        this.#buffer.push(chunk);
        this.#mark();
    }

    /** Its status now, in a few words. */
    say(status: string): void {
        if (this.#ending !== undefined || this.#record.status === status) {
            return;
        }

        this.#record.status = status;
        this.#mark();
    }

    /** It ended with a result. */
    async finish(result?: unknown, status?: string): Promise<void> {
        await this.#end("done", { ...(result === undefined ? {} : { result: jsonOf(result) }), ...(status === undefined ? {} : { status }) });
    }

    /** It ended with an error. */
    async fail(error: string, result?: unknown): Promise<void> {
        await this.#end("failed", { error, ...(result === undefined ? {} : { result: jsonOf(result) }) });
    }

    /** Settles once its record holds every change made so far (one more commit, paced as the others). */
    async written(): Promise<void> {
        await (this.#ending ?? this.#progress.markAndWait());
    }

    /**
     * Settles once no paced commit is in flight: every commit started so far is written, counted and told, and the next
     * waits for a change or its pace. It starts none (`written` does). Counts read after it are whole (PP-750: a commit
     * still on the thread pool landed after a count of the run, and the end counted two).
     */
    async settled(): Promise<void> {
        do {
            await this.#committing?.catch(() => undefined);
            // Progress starts the next commit (changes that came meanwhile, past their pace) in the microtasks after this
            // one settles: a turn of the event loop lets them run, and the loop waits for that one too.
            await new Promise((resolve) => setImmediate(resolve));
        } while (this.#committing !== undefined);
    }

    /** The server stops under it (a clean restart): recorded interrupted, as a crash would be found at the next start. */
    async interrupt(why = INTERRUPTED): Promise<void> {
        await this.#end("interrupted", { error: why });
    }

    /** `work` as this job: it finishes with `result` of what the work gives, or fails with its error, which is thrown on. */
    async run<T>(work: (job: Job) => Promise<T>, result?: (value: T) => unknown): Promise<T> {
        let value: T;

        try {
            value = await work(this);
        } catch (error) {
            await this.fail(error instanceof Error ? error.message : String(error));

            throw error;
        }

        await this.finish(result?.(value));

        return value;
    }

    #output(): BoundedOutput {
        return this.#buffer.snapshot();
    }

    #mark(): void {
        countWork("job.mark");
        this.#progress.mark();
    }

    async #commit(): Promise<number> {
        this.#record.output = this.#output();

        const commit = this.#jobs.write(this.#record);

        this.#committing = commit;

        try {
            return await commit;
        } finally {
            if (this.#committing === commit) {
                this.#committing = undefined;
            }
        }
    }

    /** Its end, once: a second ask (a clean stop under a finish) waits for the first. */
    #end(phase: "done" | "failed" | "interrupted", more: Partial<JobRecord>): Promise<void> {
        this.#ending ??= this.#endNow(phase, more);

        return this.#ending;
    }

    async #endNow(phase: "done" | "failed" | "interrupted", more: Partial<JobRecord>): Promise<void> {
        this.#buffer.end();

        const waiters = await this.#progress.stop();

        Object.assign(this.#record, more, { phase, endedAt: this.#jobs.now(), output: this.#output() });

        try {
            await this.#jobs.write(this.#record);

            for (const waiter of waiters) {
                waiter.resolve();
            }
        } catch (error) {
            for (const waiter of waiters) {
                waiter.reject(error);
            }

            this.#jobs.log(`job ${this.id} (${this.#record.kind}) end not written: ${String(error)}`);
        }

        countWork("job.end");
        this.#jobs.ended(this);
    }
}

export class Jobs {
    readonly #dir: string;
    readonly #options: JobsOptions;
    readonly #records = new Map<string, JobRecord>();
    readonly #running = new Map<string, Job>();
    /** The records this start found cut off and recorded interrupted. */
    readonly interrupted: JobRecord[] = [];

    constructor(options: JobsOptions) {
        this.#options = options;
        this.#dir = join(options.dataDir, "jobs");
        mkdirSync(this.#dir, { recursive: true });

        for (const name of readdirSync(this.#dir)) {
            if (!name.endsWith(".json") || !ID.test(name.slice(0, -5))) {
                continue;
            }

            const record = JSON.parse(readFileSync(join(this.#dir, name), "utf8")) as JobRecord;

            if (record.phase === "running") {
                Object.assign(record, { phase: "interrupted", endedAt: record.at, error: INTERRUPTED });
                this.#writeNow(record);
                this.interrupted.push(record);
            }

            this.#records.set(record.id, record);
        }

        for (const kind of new Set(this.interrupted.map((record) => record.kind))) {
            this.#prune(kind);
        }
    }

    now(): number {
        return (this.#options.now ?? Date.now)();
    }

    log(line: string): void {
        this.#options.log?.(line);
    }

    /** Start a job: its record is written before this returns, and its work starts after. */
    start(kind: string, what: { label: string; args: unknown; conversation?: number; key?: string }): Job {
        const now = this.now();
        const record: JobRecord = {
            id: `${now.toString(36)}-${randomBytes(3).toString("hex")}`,
            kind,
            label: what.label,
            args: jsonOf(what.args),
            ...(what.conversation === undefined ? {} : { conversation: what.conversation }),
            ...(what.key === undefined ? {} : { key: what.key }),
            phase: "running",
            startedAt: now,
            at: now,
            output: NO_OUTPUT,
        };

        this.#writeNow(record);
        this.#records.set(record.id, record);
        countWork("job.start");

        return this.#handle(record);
    }

    /** The running job of `kind` with `key` (work in steps finds its job again by it); undefined when none runs. */
    running(kind: string, key: string): Job | undefined {
        return [...this.#running.values()].find((job) => job.kind === kind && job.key === key);
    }

    /** The server stops: every running job is recorded interrupted, its output kept (Chord's clean close). */
    async close(): Promise<void> {
        await Promise.all([...this.#running.values()].map((job) => job.interrupt()));
    }

    /** Settles once every running job's record holds its changes so far. */
    async flush(): Promise<void> {
        await Promise.all([...this.#running.values()].map((job) => job.written()));
    }

    /** A job's record, as last written (a running one's output as of its last commit). */
    get(id: string): JobRecord | undefined {
        const record = this.#running.get(id)?.record ?? this.#records.get(id);

        return record === undefined ? undefined : structuredClone(record);
    }

    /** The jobs that match, newest first. */
    list(filter: { kind?: string; conversation?: number; key?: string; phase?: JobPhase } = {}): JobRecord[] {
        return [...this.#records.values()]
            .filter(
                (record) =>
                    (filter.kind === undefined || record.kind === filter.kind) &&
                    (filter.conversation === undefined || record.conversation === filter.conversation) &&
                    (filter.key === undefined || record.key === filter.key) &&
                    (filter.phase === undefined || record.phase === filter.phase),
            )
            .sort((a, b) => b.startedAt - a.startedAt || (b.id < a.id ? -1 : 1))
            .map((record) => this.get(record.id)!);
    }

    /** Mark an interrupted record as told (to Pi or the owner), so it is told once. */
    told(id: string): void {
        const record = this.#records.get(id);

        if (record !== undefined && record.phase === "interrupted" && record.told === undefined) {
            record.told = true;
            this.#writeNow(record);
        }
    }

    /** Write a job's record, paced by its `Progress`: the bytes written. */
    async write(record: JobRecord): Promise<number> {
        record.at = this.now();

        const text = JSON.stringify(record);
        const file = join(this.#dir, `${record.id}.json`);

        await writeFile(`${file}.next`, text);
        await rename(`${file}.next`, file);
        countWork("job.commit");
        this.#options.changed?.(structuredClone(record));

        return text.length;
    }

    ended(job: Job): void {
        this.#running.delete(job.id);
        this.#prune(this.#records.get(job.id)?.kind);
    }

    #handle(record: JobRecord): Job {
        const job = new Job(this, record, this.#options.limits ?? JOB_OUTPUT, this.#options.paceMs ?? JOB_PACE_MS, this.#options.clock);

        this.#running.set(record.id, job);

        return job;
    }

    #writeNow(record: JobRecord): void {
        const file = join(this.#dir, `${record.id}.json`);

        writeFileSync(`${file}.next`, JSON.stringify(record));
        renameSync(`${file}.next`, file);
    }

    /** Ended records of `kind` beyond `keep` go, oldest first. */
    #prune(kind: string | undefined): void {
        if (kind === undefined) {
            return;
        }

        const ended = [...this.#records.values()].filter((record) => record.kind === kind && record.phase !== "running").sort((a, b) => b.startedAt - a.startedAt);

        for (const record of ended.slice(this.#options.keep ?? JOB_KEEP)) {
            this.#records.delete(record.id);

            const file = join(this.#dir, `${record.id}.json`);

            if (existsSync(file)) {
                rmSync(file);
            }
        }
    }
}
