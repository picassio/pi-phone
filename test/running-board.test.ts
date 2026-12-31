// Running now as a board (PP-355, after pi-pocket 0.28 #232 and its "keeps time" fix): the sessions at work with the
// message they work on and when each task started, every scheduled message with its next times and whether it is held,
// only what each person may see; and in a real Chromium, the timeline, the countdowns that tick between answers, and a
// held schedule that says it is cancelled at its time. With PHONE_SHOTS, screenshots at 390 and 1280 px go there.
import { type App, cleanUp, lastText, modelTexts, newSession, openApp, owner, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { runningBoard } from "../src/server/running.ts";

const SHOTS = process.env.PHONE_SHOTS;

/** Asked to wait, the model runs a slow command; then it answers. */
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText(`done waiting: ${text}`)]);
    }

    // PP-733: Pi's jobs tool, a list or one job.
    if (text.endsWith("list the jobs")) {
        return fauxAssistantMessage([fauxToolCall("jobs", {})], { stopReason: "toolUse" });
    }

    const one = /show the job (\S+)$/.exec(text);

    if (one !== null) {
        return fauxAssistantMessage([fauxToolCall("jobs", { id: one[1]!, lines: 1 })], { stopReason: "toolUse" });
    }

    if (text.endsWith("wait a while")) {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 6" })], { stopReason: "toolUse" });
    }

    // PP-704: a server left running, its output in a file.
    const leave = /^leave a server on (\d+)$/.exec(text);

    if (leave !== null) {
        const server = `require("http").createServer((q, r) => r.end("ok")).listen(${leave[1]}, "127.0.0.1", () => console.log("ready on http://localhost:${leave[1]}/"))`;

        return fauxAssistantMessage([fauxToolCall("bash", { command: `(setsid node -e '${server}' > server.log 2>&1 &); sleep 1; echo started` })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};

let app: App;
let server: Server;
let base: string;

before(async () => {
    app = await openApp(scriptedModel(route, { contextWindow: 1_000_000 }));
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

after(async () => {
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

test("the board has the sessions at work with their message and tasks' start, and every schedule with its next times", async () => {
    const busy = await newSession(app);
    const quiet = await newSession(app);
    const once = await app.commands.schedule(quiet, owner(app), { when: "in 2h look again", zone: "UTC" });
    const hourly = await app.commands.schedule(quiet, owner(app), { when: "every 1h check the build", zone: "UTC" });

    await app.commands.submit(busy, owner(app), { text: "please wait a while", requestId: "board-1" });
    await until(async () => (await runningBoard(app, owner(app))).sessions.some((each) => each.tasks.some((task) => task.label === "running bash")), "the tool call");

    const board = await runningBoard(app, owner(app));
    const working = board.sessions.find((each) => each.id === Number(busy))!;
    const task = working.tasks.find((each) => each.label === "running bash")!;

    assert.equal(working.prompt?.text, "please wait a while");
    assert.ok(task.since !== undefined && task.since <= Date.now() && Date.now() - task.since < 60_000, "when it was first seen");
    assert.equal(typeof working.spent, "number");

    const first = board.schedules.find((each) => each.id === once.id)!;
    const repeat = board.schedules.find((each) => each.id === hourly.id)!;

    assert.deepEqual(first.upcoming, [first.next]);
    assert.equal(first.repeat, undefined);
    assert.equal(repeat.repeat, "every hour");
    assert.equal(repeat.upcoming.length, 24, "a day of hours, at most 24");
    assert.equal(repeat.upcoming[1]! - repeat.upcoming[0]!, 3_600_000);
    assert.ok(board.schedules.indexOf(repeat) < board.schedules.indexOf(first), "soonest first");

    // Someone who sees only the busy session sees none of the other's schedules.
    const scoped = app.config.addUser("Sam", "guest", [String(busy)]).user;

    try {
        assert.deepEqual((await runningBoard(app, scoped)).schedules, []);
    } finally {
        app.config.removeUser(scoped.id);
    }

    await until(() => !app.isBusy(busy), "the run's end");
});

test("a schedule set by someone who can no longer steer is held, and says why", async () => {
    const id = await newSession(app);
    const { user } = app.config.addUser("Vee", "guest", [String(id)]);
    const schedule = await app.commands.schedule(id, user, { when: "in 3h say hi", zone: "UTC" });

    app.config.updateUser(user.id, { role: "viewer" });

    try {
        assert.match((await runningBoard(app, owner(app))).schedules.find((each) => each.id === schedule.id)?.held ?? "", /can no longer steer/);
    } finally {
        await app.commands.cancelSchedule(id, owner(app), schedule.id);
        app.config.removeUser(user.id);
    }
});

test("a server Pi left running shows on the board and in the session list, with its port and output, until Stop ends it (PP-704)", async () => {
    const id = await newSession(app);
    const port = 20000 + Math.floor(Math.random() * 20000);
    const ours = async () => (await runningBoard(app, owner(app))).sessions.find((each) => each.id === Number(id));

    await app.commands.submit(id, owner(app), { text: `leave a server on ${port}`, requestId: "left-1" });
    await until(() => !app.isBusy(id), "the run's end");
    await until(async () => (await ours())?.processes?.[0]?.ports.length === 1, "the server on the board", 20_000);

    const session = (await ours())!;
    const [left] = session.processes!;

    assert.equal(session.busy, false, "on the board for what it left running alone");
    assert.match(left!.command, /^node -e /);
    assert.deepEqual(left!.ports, [port]);
    assert.match(left!.file ?? "", /server\.log$/);
    assert.match(left!.tail ?? "", /ready on http:\/\/localhost:\d+\//);
    assert.deepEqual(app.sessions(owner(app)).find((each) => each.id === Number(id))?.processes, { count: 1, ports: [port] });

    // Someone who may not see the session sees none of it.
    const other = await newSession(app);
    const scoped = app.config.addUser("Lee", "guest", [String(other)]).user;

    try {
        assert.equal((await runningBoard(app, scoped)).sessions.some((each) => each.id === Number(id)), false);
    } finally {
        app.config.removeUser(scoped.id);
    }

    const stop = await fetch(`${base}/api/c/${id}/processes/stop`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1" },
        body: JSON.stringify({ key: left!.key }),
    });

    assert.equal(stop.status, 200, await stop.clone().text());
    assert.deepEqual(await stop.json(), { stopped: true, left: 0 });
    assert.equal((await ours())?.processes, undefined);
    await until(() => app.sessions(owner(app)).find((each) => each.id === Number(id))?.processes === undefined, "the list without it");
});

test("background jobs: the board has the running ones with their output's end and those a restart cut off, as each person may see them; Pi's jobs tool lists them (PP-733)", async () => {
    const id = await newSession(app);
    const install = app.jobs.start("machine-tools.install", { label: "Install ocu on devbox", args: { machine: "m1", tools: ["ocu"] } });

    // Started a moment later, so it is the newer.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const watch = app.jobs.start("ci.watch", { label: "Watch o/r#7", args: {}, key: "o/r#7@1", conversation: Number(id) });

    install.say("installing ocu");
    install.write("fetching ocu 1.4\nunpacking\n");
    watch.write("attempt 1 in_progress\n");
    await app.jobs.flush();
    // Cut off as a clean restart records it (a crash is found the same way at the next start: test/jobs.test.ts).
    await watch.interrupt();

    const ours = async (user = owner(app)) => (await runningBoard(app, user)).jobs.filter((each) => each.id === install.id || each.id === watch.id);
    const [cut, running] = await ours();

    assert.deepEqual([cut?.id, cut?.phase, running?.id, running?.phase], [watch.id, "interrupted", install.id, "running"], "newest first");
    assert.equal(running?.status, "installing ocu");
    assert.equal(running?.tail, "fetching ocu 1.4\nunpacking\n");
    assert.equal(cut?.tail, "attempt 1 in_progress\n");
    assert.equal((running as Record<string, unknown> | undefined)?.args, undefined, "never its arguments");

    // Someone who sees only the session sees its job alone, not the owner's install.
    const scoped = app.config.addUser("Kai", "guest", [String(id)]).user;

    try {
        assert.deepEqual((await ours(scoped)).map((each) => each.id), [watch.id]);
    } finally {
        app.config.removeUser(scoped.id);
    }

    // Pi's jobs tool: the list, then one job's last line.
    await app.commands.submit(id, owner(app), { text: "please list the jobs", requestId: "jobs-1" });
    await until(() => !app.isBusy(id), "the list");
    await app.commands.submit(id, owner(app), { text: `please show the job ${install.id}`, requestId: "jobs-2" });
    await until(() => !app.isBusy(id), "the job");

    const said = (await modelTexts(app, id)).filter((each) => each.includes("done waiting:"));

    assert.match(said[0] ?? "", new RegExp(`${install.id}: Install ocu on devbox \\(machine-tools.install\\), running for 0 min; status: installing ocu`));
    assert.match(said[0] ?? "", new RegExp(`${watch.id}: Watch o/r#7 \\(ci.watch\\), cut off by a restart 0 min ago, after 0 min; for session #${id}`));
    assert.match(said[1] ?? "", /Its last 1 lines \(1 before them not shown\):\\nunpacking"/);

    // Ended, it leaves the board.
    await install.finish();
    assert.deepEqual((await ours()).map((each) => each.id), [watch.id]);
});

test(
    "the sheet draws the schedules on a timeline, and its countdowns tick between answers",
    { skip: findBrowser() === undefined ? "no Chromium-based browser on this machine" : false },
    async () => {
        const browsers = new Browsers({ dataDir: mkdtempSync(join(root, "running-board-ui-")), load: async () => undefined, save: () => {} });
        const busy = await newSession(app);

        try {
            const page = await browsers.open(1);
            const inPage = async <T>(script: string) => JSON.parse(await page.evaluate(script)) as T;
            const shot = async (name: string) => {
                if (SHOTS !== undefined) {
                    mkdirSync(SHOTS, { recursive: true });
                    await new Promise((resolve) => setTimeout(resolve, 400));
                    writeFileSync(join(SHOTS, name), Buffer.from((await page.screenshot()).data, "base64"));
                }
            };

            await page.setViewport(VIEWPORTS.mobile);
            await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
            await until(async () => await inPage<boolean>(`return JSON.stringify(document.querySelector(".rail-running") !== null)`), "the rail", 20_000);
            await app.commands.submit(busy, owner(app), { text: "now wait a while", requestId: "board-ui-1" });
            await page.evaluate(`document.querySelector(".rail-running").click(); return "null";`);
            await until(async () => await inPage<boolean>(`return JSON.stringify(document.querySelectorAll('[data-part="running-mark"]').length > 3 && document.querySelector('[data-part="running-session"] [data-part="running-prompt"]') !== null)`), "the board");

            // The hourly schedule's marks on its lane, and the countdowns move between the server's answers.
            const countdown = () => inPage<string>(`return JSON.stringify(document.querySelector('[data-part="running-countdown"]').textContent)`);
            const before = await countdown();

            await until(async () => (await countdown()) !== before, "the countdown to move");
            await shot("running-390.jpg");
            await inPage(`document.querySelector('[data-part="running-scheduled"]').scrollIntoView({ block: "start" }); return "null";`);
            await shot("running-scheduled-390.jpg");
            await page.setViewport(VIEWPORTS.desktop);
            await shot("running-1280.jpg");
            await until(() => !app.isBusy(busy), "the run's end", 20_000);
        } finally {
            await browsers.closeAll({ final: true });
        }
    },
);
