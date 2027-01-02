// CI watch: watch_ci registers a run, a background task looks at it, and its end comes to Pi as one message.
import {
    type App,
    cleanUp,
    context,
    lastText,
    modelTexts,
    newSession,
    owner,
    openApp,
    root,
    say,
    scriptedModel,
    until,
    work,
} from "./helpers.ts";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { InboxDoc } from "@earendil-works/pi-durable";
import { CiWatchesDoc } from "../src/server/docs.ts";
import { CI_JOB, githubRepo, timing } from "../src/server/extensions/ci-watch.ts";

/**
 * A `gh` that answers from files: `status` says whether run 101 is still going or failed, or (`json`) that it answers
 * `run.json`; `calls` logs the calls.
 */
const fake = join(root, "fake-gh");
const status = join(fake, "status");
const answer = join(fake, "run.json");
const calls = join(fake, "calls");
const run101 = {
    url: "https://github.com/o/r/actions/runs/101",
    displayTitle: "fix things",
    workflowName: "CI",
    headBranch: "main",
    headSha: "abcdef1234",
    number: 7,
};
/** Run 101 answers this: its attempt, status and conclusion. */
const answers = (attempt: number, state: string, conclusion: string) => {
    writeFileSync(answer, JSON.stringify({ ...run101, attempt, status: state, conclusion, jobs: [] }));
    writeFileSync(status, "json");
};

function fakeGh(): void {
    mkdirSync(fake, { recursive: true });
    writeFileSync(status, "in_progress");
    writeFileSync(
        join(fake, "gh"),
        `#!/bin/sh
echo "$*" >> '${calls}'
case "$*" in
  "run list"*) echo "$*" > '${join(fake, "listed")}'; echo '[{"attempt":1,"databaseId":101,"workflowName":"CI","number":7,"headBranch":"main","url":"https://github.com/o/r/actions/runs/101","status":"in_progress"}]' ;;
  *"--log-failed"*) printf 'test\\tnpm test\\tError: boom\\n' ;;
  "run view 101"*)
    if [ "$(cat '${status}')" = "json" ]; then
      cat '${answer}'
    elif [ "$(cat '${status}')" = "failed" ]; then
      echo '{"attempt":1,"status":"completed","conclusion":"failure","url":"https://github.com/o/r/actions/runs/101","displayTitle":"fix things","workflowName":"CI","headBranch":"main","headSha":"abcdef1234","number":7,"jobs":[{"name":"test","status":"completed","conclusion":"failure","steps":[{"name":"npm test","conclusion":"failure"}]}]}'
    else
      echo '{"attempt":1,"status":"in_progress","conclusion":"","url":"https://github.com/o/r/actions/runs/101","displayTitle":"fix things","workflowName":"CI","headBranch":"main","headSha":"abcdef1234","number":7,"jobs":[]}'
    fi ;;
  *) echo "unexpected: $*" >&2; exit 1 ;;
esac
`,
    );
    chmodSync(join(fake, "gh"), 0o755);
}

const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });

type Message = { role: string; content: unknown };
const textOf = (message: Message) => lastText({ messages: [message] }).text;

/**
 * "work in steps": a long run of four steps (a second of bash each), then an answer that says whether a [ci-watch]
 * message came into it; a report after the run is noted.
 */
function workInSteps(messages: Message[]) {
    const start = messages.findLastIndex((each) => each.role === "user" && textOf(each) === "work in steps");

    if (start < 0) {
        return undefined;
    }

    const since = messages.slice(start + 1);
    const steps = since.filter((each) => each.role === "toolResult").length;
    const seen = since.some((each) => each.role === "user" && textOf(each).startsWith("[ci-watch]"));

    if (steps < 4) {
        return call("bash", { command: "sleep 1" });
    }

    return fauxAssistantMessage([fauxText(messages.at(-1)!.role === "user" ? "noted" : `done working, ci seen: ${seen ? "yes" : "no"}`)]);
}

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);
    const steps = workInSteps((request as { messages: Message[] }).messages);

    if (steps !== undefined) {
        return steps;
    }

    const asked = lastText({ messages: (request as { messages: { role: string; content: unknown }[] }).messages.filter((each) => each.role === "user") });

    // One turn: watch a run that has already finished, work a while (its report is queued behind the turn), stop.
    if (asked.text === "watch the finished run, then stop") {
        if (role === "user") {
            return call("watch_ci", { action: "start", run: "o/r#101" });
        }

        if (text.startsWith("Watching CI #7")) {
            return call("bash", { command: "sleep 2" });
        }

        if (!text.startsWith("Stopped watching") && !text.startsWith("No such run")) {
            return call("watch_ci", { action: "stop", run: "o/r#101" });
        }
    }

    if (role === "user" && text === "watch run 101") {
        return call("watch_ci", { action: "start", run: "o/r#101" });
    }

    if (role === "user" && text === "watch the push") {
        return call("watch_ci", { action: "start", repo: "o/r", commit: "abcdef1234" });
    }

    if (role === "user" && text === "watch the project") {
        return call("watch_ci", { action: "start", path: "project" });
    }

    if (role === "user" && text === "watch here") {
        return call("watch_ci", { action: "start" });
    }

    if (role === "user" && text === "work slowly") {
        return call("bash", { command: "sleep 3" });
    }

    if (role === "user" && text === "stop watching") {
        return call("watch_ci", { action: "stop" });
    }

    if (role === "user" && text === "what is watched") {
        return call("watch_ci", { action: "list" });
    }

    return fauxAssistantMessage([fauxText(text.startsWith("[ci-watch]") ? "noted" : "ok")]);
};

let app: App;
const path = process.env.PATH;

before(async () => {
    fakeGh();
    process.env.PATH = `${fake}:${path}`;
    Object.assign(timing, { lookMs: 50, confirmMs: 50, findMs: 1000, findEveryMs: 50 });
    app = await openApp(scriptedModel(route));
});

after(async () => {
    process.env.PATH = path;
    await app?.close();
    cleanUp();
});

const watches = async (id: Awaited<ReturnType<typeof newSession>>) =>
    (await app.harness.snapshot(CiWatchesDoc, id, context))?.items ?? {};

/** `run` with the setting ciWatch.delivery at `mode` (PP-761), steer again after it. */
async function withDelivery(mode: "steer" | "queue", run: () => Promise<void>): Promise<void> {
    app.config.setDelivery("ciWatch", mode);

    try {
        await run();
    } finally {
        app.config.setDelivery("ciWatch", "steer");
    }
}

test("steer is the default: a report comes to Pi while it works", () => {
    assert.equal(app.config.delivery("ciWatch"), "steer");
});

for (const mode of ["steer", "queue"] as const) {
    test(`a report that comes during a long run, ${mode}: ${mode === "steer" ? "in the run, and Pi's next step sees it" : "after the run"} (PP-761)`, () =>
        withDelivery(mode, async () => {
            writeFileSync(status, "in_progress");
            const id = await newSession(app);

            await say(app, id, "watch the push");
            const { submissionId } = await app.commands.submit(id, owner(app), { text: "work in steps", requestId: crypto.randomUUID() });

            await until(() => app.isBusy(id), "the long run");
            writeFileSync(status, "failed");
            await (await app.harness.submission(submissionId, context))!.wait(context);
            await app.harness.waitForIdle(context);
            await until(async () => Object.keys(await watches(id)).length === 0, "the watch, ended");

            const texts = await modelTexts(app, id);
            const report = texts.findIndex((each) => each.includes("[ci-watch] CI #7 on main: failure"));
            const done = texts.findIndex((each) => each.includes("done working"));

            assert.ok(report >= 0 && done >= 0, texts.join("\n"));
            assert.equal(texts.filter((each) => each.includes("[ci-watch] CI #7")).length, 1, "once");

            if (mode === "steer") {
                assert.ok(report < done, "in the transcript before the run's answer");
                assert.match(texts[done]!, /ci seen: yes/);
            } else {
                assert.match(texts[done]!, /ci seen: no/);
                assert.ok(report > done, "after the run's answer");
                assert.match(texts.at(-1)!, /noted/);
            }
        }));
}

test("a watched run that fails comes to Pi once, with its failed steps and the end of their log", async () => {
    writeFileSync(status, "in_progress");
    const id = await newSession(app);

    await say(app, id, "watch the push");
    assert.deepEqual(Object.keys(await watches(id)), ["o/r#101"]);

    await say(app, id, "what is watched");
    assert.ok((await modelTexts(app, id)).some((each) => each.includes("CI #7 on main (o/r, run 101)")));

    writeFileSync(status, "failed");
    await until(
        async () => (await modelTexts(app, id)).some((each) => each.includes("[ci-watch] CI #7 on main: failure")),
        "the report",
    );
    const report = (await modelTexts(app, id)).find((each) => each.includes("[ci-watch] CI #7"))!;

    assert.match(report, /Failed steps: test > npm test/);
    assert.match(report, /<ci-log>[\s\S]*Error: boom[\s\S]*<\/ci-log>/);
    await until(async () => Object.keys(await watches(id)).length === 0, "the watch, ended");

    // Once: no second report however long it waits.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await modelTexts(app, id)).filter((each) => each.includes("[ci-watch] CI #7")).length, 1);

    // The watch as a job (PP-731): a line per status the run went through, then its report; done once reported.
    const [job] = app.jobs.list({ kind: CI_JOB, conversation: Number(id) });

    assert.equal(job?.phase, "done");
    assert.equal(job?.status, "reported");
    assert.match(job?.output.text ?? "", /^attempt 1 in_progress\nattempt 1 completed failure: test failure\n\[ci-watch\] CI #7 on main: failure\. [\s\S]*Error: boom/);
});

test("a stopped watch tells nothing", async () => {
    writeFileSync(status, "in_progress");
    const id = await newSession(app);

    await say(app, id, "watch the push");
    assert.equal(Object.keys(await watches(id)).length, 1);
    // Again: the run already watched is named, not watched twice.
    await say(app, id, "watch the push");
    assert.equal(Object.keys(await watches(id)).length, 1);
    assert.equal((await modelTexts(app, id)).filter((each) => each.includes("Watching CI #7 on main")).length, 2);
    await say(app, id, "stop watching");
    assert.equal(Object.keys(await watches(id)).length, 0);
    assert.ok((await modelTexts(app, id)).some((each) => each.includes("Stopped watching: CI #7 on main.")), "stop names what it stopped");

    writeFileSync(status, "failed");
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.equal((await modelTexts(app, id)).some((each) => each.includes("[ci-watch] CI #7")), false);
    assert.deepEqual(
        app.jobs.list({ kind: CI_JOB, conversation: Number(id) }).map((each) => [each.phase, each.status]),
        [["done", "stopped"]],
        "its job ends stopped at the next look",
    );
});

// Queue: the report waits behind the turn (with steer it would join the turn at the bash step, before the stop).
test("a run already finished when watched, stopped in the same turn, tells nothing: stop withdraws its queued report", () => withDelivery("queue", async () => {
    writeFileSync(status, "failed");
    const id = await newSession(app);

    await say(app, id, "watch the finished run, then stop");
    assert.ok((await modelTexts(app, id)).some((each) => each.includes("Stopped watching: CI #7 on main.")));
    assert.equal(Object.keys(await watches(id)).length, 0);

    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal((await modelTexts(app, id)).some((each) => each.includes("[ci-watch] CI #7")), false);
}));

for (const mode of ["steer", "queue"] as const) test(`the bar's Stop withdraws a report waiting on a run, ${mode}`, () => withDelivery(mode, async () => {
    writeFileSync(status, "in_progress");
    const { createServer } = await import("node:http");
    const { createHandler } = await import("../src/server/http.ts");
    const server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
        const id = await newSession(app);

        await say(app, id, "watch the push");
        const { submissionId } = await app.commands.submit(id, owner(app), { text: "work slowly", requestId: crypto.randomUUID() });

        await until(() => app.isBusy(id), "the slow run");
        writeFileSync(status, "failed");
        await until(
            async () => ((await app.harness.snapshot(InboxDoc, id, context))?.items ?? []).some((each) => each.mode === (mode === "steer" ? "steer" : "followUp")),
            "the report, waiting on the run",
        );
        const port = (server.address() as { port: number }).port;
        const response = await fetch(`http://127.0.0.1:${port}/api/c/${String(id)}/ci-watch/stop`, {
            method: "POST",
            headers: {
                authorization: `Bearer ${app.config.ownerToken}`,
                "x-pocket": "1",
                "content-type": "application/json",
            },
            body: JSON.stringify({ repo: "o/r", runId: 101 }),
        });

        assert.equal(response.status, 200);
        await (await app.harness.submission(submissionId, context))!.wait(context);
        await new Promise((resolve) => setTimeout(resolve, 600));
        assert.equal((await modelTexts(app, id)).some((each) => each.includes("[ci-watch] CI #7")), false);
    } finally {
        server.closeAllConnections();
        server.close();
    }
}));

test("a watch survives a restart, and reports after it", async () => {
    writeFileSync(status, "in_progress");
    const id = await newSession(app);

    await say(app, id, "watch the push");
    await until(() => app.jobs.list({ kind: CI_JOB, conversation: Number(id) }).some((each) => each.output.text.includes("in_progress")), "the first look's line");
    await app.close();
    writeFileSync(status, "failed");
    app = await openApp(scriptedModel(route));

    await until(
        async () => (await modelTexts(app, id)).some((each) => each.includes("[ci-watch] CI #7 on main: failure")),
        "the report after the restart",
    );
    await until(async () => Object.keys(await watches(id)).length === 0, "the watch, ended");

    // The restart cut the watch's job off, its lines kept; the task went on in a job of its own, which says so.
    const jobs = app.jobs.list({ kind: CI_JOB, conversation: Number(id) });
    const cut = jobs.find((each) => each.phase === "interrupted");

    assert.deepEqual(jobs.map((each) => each.phase).sort(), ["done", "interrupted"]);
    assert.match(cut?.output.text ?? "", /^attempt 1 in_progress\n/);
    assert.match(jobs.find((each) => each.phase === "done")?.output.text ?? "", new RegExp(`^\\[pi-phone\\] went on after a restart \\(job ${cut?.id ?? "?"} was cut off\\)\\nattempt 1 completed failure: test failure\\n`));
});

test("the bar's Stop ends a watch through the API", async () => {
    writeFileSync(status, "in_progress");
    const { createServer } = await import("node:http");
    const { createHandler } = await import("../src/server/http.ts");
    const server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
        const id = await newSession(app);

        await say(app, id, "watch the push");
        const port = (server.address() as { port: number }).port;
        const response = await fetch(`http://127.0.0.1:${port}/api/c/${String(id)}/ci-watch/stop`, {
            method: "POST",
            headers: {
                authorization: `Bearer ${app.config.ownerToken}`,
                "x-pocket": "1",
                "content-type": "application/json",
            },
            body: JSON.stringify({ repo: "o/r", runId: 101 }),
        });

        assert.equal(response.status, 200);
        assert.equal(Object.keys(await watches(id)).length, 0);
    } finally {
        server.closeAllConnections();
        server.close();
    }
});

test("a remote's address as gh's -R takes it; other addresses are not GitHub's", () => {
    assert.equal(githubRepo("https://github.com/o/r.git"), "o/r");
    assert.equal(githubRepo("https://github.com/o/r"), "o/r");
    assert.equal(githubRepo("git@github.com:o/r.git"), "o/r");
    assert.equal(githubRepo("ssh://git@github.com/o/r.git"), "o/r");
    assert.equal(githubRepo("https://token@ghe.example.com/team/app.git"), "ghe.example.com/team/app");
    assert.equal(githubRepo("/srv/git/r.git"), undefined);
});

test("path names the repository's folder: HEAD and its remote origin's owner/name, read with git; a folder outside one says so", async () => {
    writeFileSync(status, "in_progress");
    const project = join(work, "project");
    const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: project, encoding: "utf8" }).trim();

    mkdirSync(project, { recursive: true });
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "one");
    git("remote", "add", "origin", "git@github.com:o/r.git");
    const head = git("rev-parse", "HEAD");
    const id = await newSession(app);

    await say(app, id, "watch here");
    assert.ok(
        (await modelTexts(app, id)).some((each) => each.includes("has no remote origin") && each.includes("Pass path")),
    );
    assert.equal(Object.keys(await watches(id)).length, 0);

    await say(app, id, "watch the project");
    assert.deepEqual(Object.keys(await watches(id)), ["o/r#101"]);
    assert.match(readFileSync(join(fake, "listed"), "utf8"), new RegExp(`-R o/r --commit ${head}`));
    await say(app, id, "stop watching");
});

for (const mode of ["steer", "queue"] as const) test(`a report withdrawn with an aborted run is sent again, and reaches Pi once, ${mode}`, () => withDelivery(mode, async () => {
    writeFileSync(status, "in_progress");
    const id = await newSession(app);

    await say(app, id, "watch the push");
    // A run that works for a while; the report arrives during it and is queued behind it.
    const { submissionId } = await app.commands.submit(id, owner(app), { text: "work slowly", requestId: crypto.randomUUID() });

    await until(() => app.isBusy(id), "the slow run");
    writeFileSync(status, "failed");
    await new Promise((resolve) => setTimeout(resolve, 600));
    // Stopping the run withdraws what was queued behind it, the report too.
    await app.commands.abort(id, owner(app));
    await (await app.harness.submission(submissionId, context))!.wait(context);

    await until(
        async () => (await modelTexts(app, id)).some((each) => each.includes("[ci-watch] CI #7 on main: failure")),
        "the report, sent again",
        15_000,
    );
    await until(async () => Object.keys(await watches(id)).length === 0, "the watch, ended");
    assert.equal((await modelTexts(app, id)).filter((each) => each.includes("[ci-watch] CI #7")).length, 1);
}));

/** The task's looks at run 101 (the views that ask for its jobs) since `calls` was emptied. */
const looks = () => readFileSync(calls, "utf8").split("\n").filter((line) => line.startsWith("run view 101") && line.endsWith(",jobs")).length;
const reports = async (id: Awaited<ReturnType<typeof newSession>>) =>
    (await modelTexts(app, id)).filter((each) => each.includes("[ci-watch] CI #7"));

/** A rerun's run until it ends: no report while the new attempt runs, one when it completes (PP-720). */
async function rerunReportsOnce(id: Awaited<ReturnType<typeof newSession>>, from: number, ending: string): Promise<void> {
    await until(() => looks() >= from + 6, "more looks");
    assert.deepEqual(await reports(id), []);

    answers(3, "completed", ending);
    await until(async () => (await reports(id)).length > 0, "the report");
    assert.match((await reports(id))[0]!, new RegExp(`\\[ci-watch\\] CI #7 on main: ${ending}\\.`));
    await until(async () => Object.keys(await watches(id)).length === 0, "the watch, ended");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await reports(id)).length, 1);
}

test("a rerun in progress whose answer still has the previous attempt's conclusion tells nothing until it completes", async () => {
    writeFileSync(calls, "");
    answers(3, "in_progress", "failure");
    const id = await newSession(app);

    await say(app, id, "watch run 101");
    await rerunReportsOnce(id, 0, "failure");
});

test("a watch started at attempt 3 takes no completed status of attempt 2", async () => {
    writeFileSync(calls, "");
    answers(3, "queued", "");
    const id = await newSession(app);

    await say(app, id, "watch run 101");
    answers(2, "completed", "failure");
    await rerunReportsOnce(id, looks(), "success");
});

test("a completed status GitHub still answers right after a rerun is not reported: the second look sees the new attempt", async () => {
    writeFileSync(calls, "");
    // The start and the first look read the previous attempt, completed.
    answers(2, "completed", "failure");
    timing.confirmMs = 2_000;

    try {
        const id = await newSession(app);

        await say(app, id, "watch run 101");
        await until(() => looks() >= 1, "the first look");
        answers(3, "in_progress", "");
        await new Promise((resolve) => setTimeout(resolve, 2_500));
        await rerunReportsOnce(id, looks(), "success");
    } finally {
        timing.confirmMs = 50;
    }
});
