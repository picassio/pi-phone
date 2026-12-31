// Machine-tool installs and removals as jobs (PP-731, `machine-tools.ts` on `jobs.ts`): what the callers get is as before;
// the scripts' output goes to the job's bounded tail and its commits are paced (counted), an error fails it, and one a
// restart cut off is recorded interrupted with its output and told once by machine_tools status (`interrupted`).
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { JOB_OUTPUT, JOB_PACE_MS, Jobs } from "../src/server/jobs.ts";
import type { ProgressClock } from "@earendil-works/chord/output";
import { MachineTools, statusScript, type ToolSpec } from "../src/server/machine-tools.ts";
import type { Machine } from "../src/server/machines.ts";
import type { Places } from "../src/server/places.ts";
import { resetWork, workCounts } from "../src/server/work.ts";

const machine = { id: "m1", name: "devbox", host: "h", user: "u", keyId: "k", createdAt: 0, remote: { platform: "linux", arch: "x64", home: "/home/u" } } as unknown as Machine;
const hello: ToolSpec = {
    id: "hello",
    name: "Hello",
    command: "hello",
    version: "1.0",
    description: "A test tool",
    size: "tiny",
    assets: { "linux-x64": { url: "https://example.com/hello.tar.gz", sha256: "0".repeat(64), member: "hello" } },
} as unknown as ToolSpec;

type Exec = (script: string, onOutput: (text: string) => void) => Promise<{ ok: true; value: { exitCode: number } } | { ok: false; error: { message: string } }>;

/** A clock that stands still: a job commits at once once, then not again until its end (no timer fires). */
const still: ProgressClock = { now: () => 0, setTimer: () => () => {} };

/** A machine whose scripts answer as `exec` says; the status script finds nothing installed. */
function rig(exec: Exec, dataDir = mkdtempSync(join(tmpdir(), "machine-tools-jobs-")), clock?: ProgressClock) {
    const places = {
        env: () => ({
            exec: async (command: string | string[], options: { onOutput: (text: string) => void }) => {
                const script = Array.isArray(command) ? command.at(-1)! : command;

                return script === statusScript([hello]) ? { ok: true, value: { exitCode: 0 } } : exec(script, options.onOutput);
            },
        }),
    } as unknown as Places;
    const jobs = new Jobs({ dataDir, ...(clock === undefined ? {} : { clock }) });
    const tools = new MachineTools(places, () => machine, () => {}, jobs, [hello]);

    return { tools, jobs, dataDir };
}

const count = (name: "job.mark" | "job.commit") => workCounts()[name] ?? 0;

test("an install is a job: done with the results the caller gets, the script's output its tail, its commits paced", async () => {
    resetWork();

    const { tools, jobs } = rig(async (_script, onOutput) => {
        // A chatty download: two thousand lines at once.
        for (let line = 1; line <= 2000; line++) {
            onOutput(`progress ${line}\n`);
        }

        onOutput("hello 1.0\n");

        return { ok: true, value: { exitCode: 0 } };
    }, undefined, still);
    const done = await tools.install("m1", ["hello"]);

    assert.deepEqual(done.results, [{ id: "hello", ok: true, version: "1.0", said: "hello 1.0" }], "the caller's answer as before");

    const [job] = jobs.list({ kind: "machine-tools.install" });

    assert.equal(job?.phase, "done");
    assert.equal(job?.label, "Install hello on devbox");
    assert.deepEqual(job?.args, { machine: "m1", tools: ["hello"] });
    assert.deepEqual(job?.result, { results: done.results });
    assert.equal(job?.status, "reading the machine's tools");
    assert.match(job?.output.text ?? "", /progress 2000\nhello 1\.0\n$/);
    assert.ok(Buffer.byteLength(job!.output.text) <= JOB_OUTPUT.maxBytes);
    assert.ok(job!.output.droppedLines > 1000, "the start of the output dropped");

    // Two thousand lines within one pace: a mark for each, a commit at once and one at the end, none between.
    const counts = { mark: count("job.mark"), commit: count("job.commit") };

    console.log(`machine-tools install, 2001 lines within one pace (${JOB_PACE_MS} ms): ${JSON.stringify(counts)}`);
    assert.equal(counts.mark, 2001 + 2, "each line, and its two statuses");
    assert.equal(counts.commit, 2);
});

test("an install the machine does not run fails its job with the error the caller gets", async () => {
    const { tools, jobs } = rig(async (_script, onOutput) => {
        onOutput("connecting\n");

        return { ok: false, error: { message: "connection reset" } };
    });

    await assert.rejects(tools.install("m1", ["hello"]), /devbox: connection reset/);

    const [job] = jobs.list({ kind: "machine-tools.install" });

    assert.equal(job?.phase, "failed");
    assert.equal(job?.error, "devbox: connection reset");
    assert.equal(job?.output.text, "connecting\n");

    // A script that exits non-zero is a result, as before: the job is done with it.
    const exits = rig(async (_script, onOutput) => {
        onOutput("sha256 mismatch\n");

        return { ok: true, value: { exitCode: 3 } };
    });

    assert.deepEqual((await exits.tools.remove("m1", ["hello"])).results, [{ id: "hello", ok: false, said: "sha256 mismatch" }]);
    assert.equal(exits.jobs.list({ kind: "machine-tools.remove" })[0]?.phase, "done");

    // A tool nobody knows is refused before any job.
    await assert.rejects(exits.tools.install("m1", ["nope"]), /No tool "nope"/);
    assert.equal(exits.jobs.list({ kind: "machine-tools.install" }).length, 0);
});

test("an install a restart cut off is recorded interrupted with its output, and told once for its machine", async () => {
    let started!: () => void;
    const running = new Promise<void>((resolve) => (started = resolve));
    const first = rig(async (_script, onOutput) => {
        onOutput("downloading hello\n");
        started();

        // The server stops before the script ends.
        return await new Promise(() => {});
    });

    void first.tools.install("m1", ["hello"]);
    await running;
    await first.jobs.flush();

    const again = rig(async () => ({ ok: true, value: { exitCode: 0 } }), first.dataDir);
    const [cut] = again.jobs.interrupted;

    assert.equal(cut?.kind, "machine-tools.install");
    assert.equal(cut?.phase, "interrupted");
    assert.equal(cut?.status, "installing Hello");
    assert.equal(cut?.output.text, "downloading hello\n");
    assert.deepEqual(again.tools.interrupted("other"), [], "another machine's are not its");
    assert.deepEqual(again.tools.interrupted("m1").map((each) => each.id), [cut!.id]);
    assert.deepEqual(again.tools.interrupted("m1"), [], "told once");
});
