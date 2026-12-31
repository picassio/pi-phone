// One job shape for background work (PP-731, `jobs.ts`, after Chord's jobs §15): the record written before the work
// starts, its output a bounded tail, its changes committed at a pace (counted, on a fake clock: no times asserted), its
// end; a record a crash or restart left running is recorded interrupted with its output, and told once.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { ProgressClock } from "@earendil-works/chord/output";
import { CUT_OFF_SHOWN_MS, INTERRUPTED, JOB_PACE_MS, type JobRecord, Jobs, jobView, shownJobs } from "../src/server/jobs.ts";
import { resetWork, workCounts } from "../src/server/work.ts";

const count = (name: "job.start" | "job.mark" | "job.commit" | "job.end") => workCounts()[name] ?? 0;

/** A clock that moves only when told, its timers fired as it passes them. */
function fakeClock() {
    let now = 1_766_000_000_000;
    let timers: { at: number; callback: () => void }[] = [];
    const clock: ProgressClock = {
        now: () => now,
        setTimer: (callback, delayMs) => {
            const timer = { at: now + delayMs, callback };

            timers.push(timer);

            return () => {
                timers = timers.filter((each) => each !== timer);
            };
        },
    };
    const advance = (ms: number) => {
        now += ms;

        const due = timers.filter((each) => each.at <= now);

        timers = timers.filter((each) => each.at > now);

        for (const each of due) {
            each.callback();
        }
    };

    return { clock, advance, now: () => now };
}

/** Wait until `check` holds: a commit's file write settles on the thread pool, not on the fake clock. */
async function until(check: () => boolean, what: string): Promise<void> {
    for (let tries = 0; tries < 400 && !check(); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 5));
    }

    assert.ok(check(), what);
}

const onDisk = (dir: string, id: string): JobRecord => JSON.parse(readFileSync(join(dir, "jobs", `${id}.json`), "utf8")) as JobRecord;

test("a job's record is written before its work, its output and status as they come, and its end with the result", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobs-"));
    const changed: JobRecord[] = [];
    const jobs = new Jobs({ dataDir: dir, changed: (record) => changed.push(record) });
    const job = jobs.start("machine-tools.install", { label: "Install ocu on devbox", args: { machine: "m1", tools: ["ocu"], none: undefined }, conversation: 7 });

    // Intent: on disk at once, running, its arguments as JSON.
    assert.deepEqual({ ...onDisk(dir, job.id), id: "", startedAt: 0, at: 0 }, {
        id: "",
        kind: "machine-tools.install",
        label: "Install ocu on devbox",
        args: { machine: "m1", tools: ["ocu"] },
        conversation: 7,
        phase: "running",
        startedAt: 0,
        at: 0,
        output: { text: "", droppedBytes: 0, droppedLines: 0 },
    });

    job.say("installing ocu");
    job.write("downloading\n");
    job.write("ocu 0.4.1\n");
    await job.finish({ results: [{ id: "ocu", ok: true, version: undefined }] });

    const record = jobs.get(job.id)!;

    assert.equal(record.phase, "done");
    assert.equal(record.status, "installing ocu");
    assert.deepEqual(record.result, { results: [{ id: "ocu", ok: true }] });
    assert.equal(record.output.text, "downloading\nocu 0.4.1\n");
    assert.ok(record.endedAt !== undefined);
    assert.deepEqual(onDisk(dir, job.id), record, "its end is on disk");
    assert.equal(changed.at(-1)?.phase, "done", "the owner's tabs hear the end");

    // Changes after the end are not taken.
    job.write("late\n");
    job.say("late");
    await job.fail("late");
    assert.deepEqual(jobs.get(job.id), record);
});

test("run: a work that throws fails its job with the error, kept with its output, and throws on", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobs-"));
    const jobs = new Jobs({ dataDir: dir });
    const job = jobs.start("background.stop", { label: "Stop vite", args: { key: "phone.1.2" } });

    await assert.rejects(
        job.run(async (running) => {
            running.write("[pi-phone] SIGTERM to 1\n");

            throw new Error("The machine did not take the signal");
        }),
        /did not take the signal/,
    );

    const record = jobs.get(job.id)!;

    assert.equal(record.phase, "failed");
    assert.equal(record.error, "The machine did not take the signal");
    assert.equal(record.output.text, "[pi-phone] SIGTERM to 1\n");
    assert.deepEqual(jobs.list({ phase: "failed" }).map((each) => each.id), [job.id]);
});

test("a job a crash left running is recorded interrupted at the next start, with its output; told once; a clean stop the same", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobs-"));
    const before = new Jobs({ dataDir: dir });
    const job = before.start("video.make", { label: "kling: a boat", args: { prompt: "a boat" }, conversation: 9 });

    job.say("pending");
    job.write("OpenRouter's job gen-1\npending\n");
    await before.flush();

    const lastWritten = onDisk(dir, job.id).at;
    // The server is gone without a word (a crash): a new start reads the folder.
    const after = new Jobs({ dataDir: dir });
    const [cut] = after.interrupted;

    assert.equal(cut?.id, job.id);
    assert.equal(cut?.phase, "interrupted");
    assert.equal(cut?.error, INTERRUPTED);
    assert.equal(cut?.endedAt, lastWritten, "it ended when it was last written");
    assert.equal(cut?.status, "pending");
    assert.equal(cut?.output.text, "OpenRouter's job gen-1\npending\n");
    assert.equal(onDisk(dir, job.id).phase, "interrupted");

    after.told(job.id);
    assert.equal(after.get(job.id)?.told, true);
    assert.equal(new Jobs({ dataDir: dir }).interrupted.length, 0, "a later start finds nothing running");
    assert.equal(new Jobs({ dataDir: dir }).get(job.id)?.told, true, "told is kept");

    // A clean stop records what still runs the same way.
    const running = after.start("sites.learn", { label: "Learn vidhub", args: {}, key: "vidhub" });

    running.write("open https://www.vidhub.example/\n");
    assert.equal(after.running("sites.learn", "vidhub"), running);
    await after.close();
    assert.equal(after.running("sites.learn", "vidhub"), undefined);
    assert.equal(onDisk(dir, running.id).phase, "interrupted");
    assert.equal(onDisk(dir, running.id).output.text, "open https://www.vidhub.example/\n");
});

test("the output is a bounded tail: whole last lines within the bytes, what was dropped counted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobs-"));
    const jobs = new Jobs({ dataDir: dir, limits: { maxBytes: 1000, maxLines: 20, retain: "tail" } });
    const job = jobs.start("machine-tools.install", { label: "Install", args: {} });

    for (let line = 1; line <= 5000; line++) {
        job.write(`line ${line} ${"x".repeat(40)}\n`);
    }

    await job.finish();

    const { output } = jobs.get(job.id)!;
    const lines = output.text.trimEnd().split("\n");

    assert.ok(Buffer.byteLength(output.text) <= 1000, `${Buffer.byteLength(output.text)} bytes kept`);
    assert.ok(lines.length <= 20);
    assert.match(lines.at(-1)!, /^line 5000 /);
    assert.match(lines[0]!, /^line \d+ x{40}$/, "whole lines");
    assert.equal(output.droppedLines, 5000 - lines.length);
});

test("progress is paced: a job writing all the time commits (writes and tells the tabs) at most once each pace, counted", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobs-"));
    const time = fakeClock();
    let sends = 0;
    const jobs = new Jobs({ dataDir: dir, clock: time.clock, now: time.now, changed: () => sends++ });

    resetWork();

    const job = jobs.start("machine-tools.install", { label: "Install", args: {} });

    // Ten seconds of output: ten lines each 100 ms, a thousand in all.
    for (let step = 0; step < 100; step++) {
        for (let line = 0; line < 10; line++) {
            job.write(`step ${step} line ${line}\n`);
        }

        time.advance(100);
        // A commit the step started writes its file on the thread pool, not on the fake clock: a moment for it.
        await new Promise((resolve) => setTimeout(resolve, 2));
    }

    await until(() => sends === count("job.commit"), "each commit told once");
    const during = count("job.commit");

    await job.finish();

    const counts = { start: count("job.start"), mark: count("job.mark"), commit: count("job.commit"), end: count("job.end"), sends };

    console.log(`jobs: a thousand lines in ten seconds: ${JSON.stringify(counts)}`);
    assert.equal(counts.start, 1);
    assert.equal(counts.mark, 1000, "every line is a mark");
    // At most one commit each pace (the first at once), whatever the output: 10 s / 250 ms + 1.
    assert.ok(during <= 10_000 / JOB_PACE_MS + 1, `${during} commits while it ran`);
    assert.ok(during >= 2, `${during} commits: the tabs do hear it run`);
    assert.equal(counts.commit, during + 1, "and one for its end");
    assert.equal(counts.sends, counts.commit, "one change event per commit");
    assert.equal(counts.end, 1);
});

test("ended jobs beyond keep go, oldest first; running ones stay", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobs-"));
    let now = 1000;
    const jobs = new Jobs({ dataDir: dir, keep: 2, now: () => now++ });
    const running = jobs.start("ci.watch", { label: "Watch", args: {}, key: "o/r#1@5" });
    const ended: string[] = [];

    for (let index = 0; index < 4; index++) {
        const job = jobs.start("ci.watch", { label: `Watch ${index}`, args: {} });

        await job.finish();
        ended.push(job.id);
    }

    assert.deepEqual(
        jobs.list({ kind: "ci.watch" }).map((each) => each.id),
        [ended[3], ended[2], running.id],
    );
    assert.equal(existsSync(join(dir, "jobs", `${ended[0]}.json`)), false);
    assert.equal(readdirSync(join(dir, "jobs")).length, 3);
    assert.equal(jobs.list({ kind: "ci.watch", key: "o/r#1@5" })[0]?.phase, "running");
});

test("Running now shows the running jobs and those a restart cut off within a day, unless a later one of its key carries on (PP-733)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "jobs-"));
    let now = 1_766_000_000_000;
    const before = new Jobs({ dataDir: dir, now: () => now++ });
    const install = before.start("machine-tools.install", { label: "Install ocu on devbox", args: { tools: ["ocu"] } });
    const watch = before.start("ci.watch", { label: "Watch o/r#7", args: {}, key: "o/r#7@1", conversation: 4 });
    const done = before.start("video.make", { label: "kling: a boat", args: {} });

    install.say("installing ocu");
    install.write("fetching ocu 1.4\nunpacking\n");
    await before.flush();
    await done.finish({ path: "videos/boat.mp4" });
    // A crash: the next start finds both still running and records them cut off.
    const after = new Jobs({ dataDir: dir, now: () => now++ });
    const cut = after.list();

    assert.deepEqual(
        shownJobs(cut, now).map((each) => each.id),
        [watch.id, install.id],
        "both cut-off jobs, newest first; the finished one not",
    );

    const view = jobView(after.get(install.id)!);

    assert.deepEqual(
        { phase: view.phase, status: view.status, tail: view.tail, error: view.error, args: (view as Record<string, unknown>).args },
        { phase: "interrupted", status: "installing ocu", tail: "fetching ocu 1.4\nunpacking\n", error: INTERRUPTED, args: undefined },
        "its view: where it got to and its output, never its arguments",
    );

    // Pi Durable carries the watch on: a job of its key again, running; the cut-off one shows no more.
    const resumed = after.start("ci.watch", { label: "Watch o/r#7", args: {}, key: "o/r#7@1", conversation: 4 });

    assert.deepEqual(
        shownJobs(after.list(), now).map((each) => each.id),
        [resumed.id, install.id],
    );
    // A day on, the cut-off install is gone from Running now (its record stays, for the jobs tool).
    assert.deepEqual(
        shownJobs(after.list(), now + CUT_OFF_SHOWN_MS).map((each) => each.id),
        [resumed.id],
    );
    assert.equal(after.get(install.id)?.phase, "interrupted");
    await resumed.finish();
});
