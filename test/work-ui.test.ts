// What the page draws for a typical change, counted (PP-727, after Chord's cost guards, its design §30; the Grid's are
// in grid-ui's "counted"): `window.piWork()` reads the web app's counters (`web/work.js`), the server's are the same
// module (`test/work.test.ts`). In a real Chromium: one session renamed draws its row of the session list once, the
// others not at all; one session's message draws its peek tile, not the others; Running now draws no row for an answer
// that changed nothing nor for its ticking times, and only the new session's row as one starts. Counts do not depend on
// the machine as frame times do: they gate the build, on CI too.
import { type App, cleanUpAll, cleanUp, context, lastText, newSession, openApp, owner, root, say, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";
import { createHandler } from "../src/server/http.ts";
import { resetWork, type WorkName, workCounts } from "../src/server/work.ts";

const real = { skip: findBrowser() === undefined ? "no Chromium-based browser" : false } as const;
const COUNT = 24;
const ROW = ".home-list .session-row";

/** Asked to wait, the model runs a slow command, then answers; otherwise it echoes. */
const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "toolResult") {
        return fauxAssistantMessage([fauxText("done waiting")]);
    }

    if (text.endsWith("wait a while")) {
        return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 40" })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(`echo: ${text}`)]);
};

const ids: ConversationId[] = [];
let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";

const settle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const inPage = async <T>(script: string): Promise<T> => JSON.parse(await page.evaluate(script, { timeoutMs: 60_000 })) as T;
/** The page's counters since `resetBoth`. */
const pageWork = () => inPage<Record<string, number>>(`return JSON.stringify(window.piWork())`);
const count = (name: WorkName) => workCounts()[name] ?? 0;

/** Count from nothing again, on the server and in the page. */
async function resetBoth(): Promise<void> {
    resetWork();
    await page.evaluate(`(await import("/work.js")).resetWork(); "0";`);
}

/** Each row's text by session, as the page shows it now. */
const rowTexts = () =>
    inPage<Record<string, string>>(`return JSON.stringify(Object.fromEntries([...document.querySelectorAll(${JSON.stringify(ROW)})].map((row) => [row.dataset.id, row.textContent])))`);

before(async () => {
    if (real.skip) {
        return;
    }

    const model = scriptedModel(route);

    model.setResponses(Array.from({ length: 1000 }, () => route));
    app = await openApp(model);

    for (let n = 0; n < COUNT; n++) {
        const id = await newSession(app);

        await say(app, id, `plan the release ${n}`);
        ids.push(id);
    }

    await app.harness.waitForIdle(context);
    const handler = createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} });

    server = createServer((request, response) => {
        void handler(request, response);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
    browsers = new Browsers({ dataDir: join(root, "work-ui"), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.desktop);
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}`);
    await until(async () => (await inPage<number>(`return JSON.stringify(document.querySelectorAll(${JSON.stringify(ROW)}).length)`)) === COUNT, "the whole list", 30_000);
});

after(() =>
    cleanUpAll(
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

test("the session list: one session renamed draws its row once, the other rows not at all, and is made JSON once a beat", real, async () => {
    // The session at the top stays there as it is renamed: the rows below keep their places and their numbers.
    const top = await inPage<string>(`return JSON.stringify(document.querySelector(${JSON.stringify(ROW)}).dataset.id)`);

    await settle(1500);
    const before = await rowTexts();

    await resetBoth();
    const began = Date.now();

    await app.commands.updateSession(Number(top) as unknown as ConversationId, owner(app), { title: "Renamed for the counters" });
    await until(async () => (await rowTexts())[top]?.includes("Renamed for the counters") === true, "the row renamed");
    await settle(1200);

    const work = await pageWork();
    const now = await rowTexts();
    // A row whose time turned over meanwhile ("1 min" to "2 min") draws again for it: those are allowed.
    const ticked = Object.keys(now).filter((id) => id !== top && now[id] !== before[id]).length;
    // The lists that show the session: on a wide screen, the side's and the home screen's, each with its own rows.
    const lists = await inPage<number>(`return JSON.stringify(document.querySelectorAll('.session-row[data-id="${top}"]').length)`);
    // Each list draws again as the clock's minute turns (`useMinute`, for "how long ago"), whether or not a row changes.
    const minutes = Math.floor(Date.now() / 60_000) - Math.floor(began / 60_000);

    console.log(`session list drawn, one session renamed (${lists} lists, ${minutes} minutes turned, ${ticked} other rows' times turned): ${JSON.stringify(work)}; server ${JSON.stringify(workCounts())}`);
    assert.ok(lists >= 1);
    assert.equal(work["list.apply"], count("send:sessions"), "each list the server sent applied once");
    assert.ok((work["list.row"] ?? 0) >= lists, "its row drawn in each list");
    assert.ok((work["list.row"] ?? 0) <= lists * (1 + ticked), `one row drawn in each list for one session's change, not the list's ${COUNT}: ${JSON.stringify(work)}`);
    assert.ok((work["list.draw"] ?? 0) <= lists * ((work["list.apply"] ?? 0) + minutes), `each list drawn once for each list applied (and minute turned): ${JSON.stringify(work)}`);
    assert.ok(count("encode:sessions") >= 1 && count("encode:sessions") <= count("list.beat"), `made JSON once a beat at most: ${JSON.stringify(workCounts())}`);
    // A feed (PP-728): the page takes what changed, never the whole again, and its rows are the server's.
    assert.ok(count("delta:sessions") >= 1, "what changed sent");
    assert.equal(count("whole:sessions"), 0, "not the whole");
    assert.ok(count("bytes:sessions") < JSON.stringify(app.sessions()).length / 4, `much less than the whole list: ${count("bytes:sessions")} bytes`);
});

test("the session list out of sight: a hidden page gets nothing of it, and back in sight what changed, folded into one", real, async () => {
    const [first, second, third] = await inPage<string[]>(`return JSON.stringify([...document.querySelectorAll(${JSON.stringify(ROW)})].slice(0, 3).map((row) => row.dataset.id))`);
    const sight = (hidden: boolean) =>
        page.evaluate(`
            Object.defineProperty(document, "visibilityState", { configurable: true, get: () => ${JSON.stringify(hidden ? "hidden" : "visible")} });
            document.dispatchEvent(new Event("visibilitychange"));
            "0";
        `);

    await settle(1500);

    try {
        await resetBoth();
        await sight(true);
        await settle(800);

        for (const [index, id] of [first, second, third].entries()) {
            await app.commands.updateSession(Number(id) as unknown as ConversationId, owner(app), { title: `Renamed while away ${index}` });
            await settle(500);
        }

        await settle(900);
        const away = await pageWork();

        console.log(`session list while hidden, three renames: ${JSON.stringify(away)}; server ${JSON.stringify(workCounts())}`);
        assert.equal(away["list.apply"] ?? 0, 0, "nothing taken while hidden");
        assert.equal(count("send:sessions"), 0, `nothing sent to it: ${JSON.stringify(workCounts())}`);
        assert.equal(count("list.read"), 0, "nor worked out, with no tab in sight");

        await sight(false);
        await until(async () => (await rowTexts())[third!]?.includes("Renamed while away 2") === true, "the rows renamed");
        await settle(900);
        const back = await pageWork();

        console.log(`session list back in sight: ${JSON.stringify(back)}; server ${JSON.stringify(workCounts())}`);
        assert.equal(back["list.apply"], 1, "one update for all three changes");
        assert.equal(count("delta:sessions"), 1, "what changed, folded");
        assert.equal(count("whole:sessions"), 0, "not the whole");
        assert.equal(back["feed.gap"] ?? 0, 0);
    } finally {
        await page.evaluate(`delete document.visibilityState; document.dispatchEvent(new Event("visibilitychange")); "0";`);
    }
});

test("peeks: one session's message draws its tile, not the other tiles", real, async () => {
    // The newest sessions are at the top: the open one, and the next four pinned as tiles beside it.
    const order = await inPage<number[]>(`return JSON.stringify([...document.querySelectorAll(${JSON.stringify(ROW)})].map((row) => Number(row.dataset.id)))`);
    const [open, ...tiles] = order.slice(0, 5);

    await page.navigate(`${base}/s/${open}`);
    await page.evaluate(`
        const theme = await import("/theme.js");

        theme.setPrefs({ peeks: true });
        for (const id of ${JSON.stringify(tiles)}) {
            if (!theme.isPinned(id)) theme.togglePin(id);
        }
        "0";
    `);
    const shown = `return JSON.stringify([...document.querySelectorAll('.peeks [data-part="peek-tile"]')].filter((tile) => tile.querySelector(".peek-skeleton") === null).length)`;

    await until(async () => (await inPage<number>(shown)) === tiles.length, "the four tiles with their lines", 20_000);
    await settle(1500);
    await resetBoth();
    const changed = tiles[0]! as unknown as ConversationId;

    await say(app, changed, "hello tiles");
    await app.harness.waitForIdle(context);
    await until(
        async () => (await inPage<string>(`return JSON.stringify(document.querySelector('[data-peek="${changed}"]')?.textContent ?? "")`)).includes("echo: hello tiles"),
        "its tile shows the answer",
    );
    await settle(1500);

    const work = await pageWork();
    const updates = (work["peek.apply"] ?? 0) + (work["list.apply"] ?? 0);

    console.log(`peek tiles drawn, one session's message with ${tiles.length} tiles: ${JSON.stringify(work)}; server ${JSON.stringify(workCounts())}`);
    assert.ok((work["peek.apply"] ?? 0) >= 1, "its peeks came");
    assert.ok((work["peek.tile"] ?? 0) >= 1, "its tile drawn");
    assert.ok((work["peek.tile"] ?? 0) <= updates, `at most one tile drawn for each peek or list that came, not all ${tiles.length}: ${JSON.stringify(work)}`);
    assert.equal(count("encode:peek"), count("peek.compute"), "made JSON once a beat");

    await page.evaluate(`
        const theme = await import("/theme.js");

        theme.setPrefs({ peeks: false });
        for (const id of ${JSON.stringify(tiles)}) {
            if (theme.isPinned(id)) theme.togglePin(id);
        }
        "0";
    `);
});

test("Running now: an answer that changed nothing draws no row, nor do its ticking times; a session that starts draws its own row", real, async () => {
    const working = ids.slice(0, 3);
    const fourth = ids[3]!;
    const rows = `return JSON.stringify(document.querySelectorAll('[data-part="running-session"]').length)`;

    try {
        for (const id of working) {
            await app.commands.submit(id, owner(app), { text: "please wait a while", requestId: crypto.randomUUID() });
        }

        await page.navigate(base);
        await page.evaluate(`(await import("/store.js")).openSheet({ type: "running" }); "0";`);
        await until(async () => (await inPage<number>(rows)) === working.length, "three sessions at work", 20_000);
        // Each one's task settles (the model's answer, then its command) before counting.
        await until(
            async () => (await inPage<number>(`return JSON.stringify([...document.querySelectorAll('[data-part="running-session"]')].filter((row) => row.textContent.includes("running bash")).length)`)) === working.length,
            "their commands",
            20_000,
        );
        await settle(2500);
        await resetBoth();
        const began = Date.now();

        await settle(4500);

        const still = await pageWork();
        const seconds = Math.ceil((Date.now() - began) / 1000);
        // The session lists behind the sheet: while sessions work, each draws once a second, and only the working rows
        // with it, whose "working for" words change (`whenOf`).
        const lists = await inPage<number>(`return JSON.stringify(document.querySelectorAll('.session-row[data-id="${working[0]}"]').length)`);

        console.log(`running now drawn, ${count("running.beat")} beats that changed nothing: ${JSON.stringify(still)}; server ${JSON.stringify(workCounts())}`);
        // A feed (PP-728): the server works the board out every 2 s while the sheet is open, and sends only what changed.
        assert.ok(count("running.beat") >= 2, "two beats or more");
        assert.equal(count("send:running"), 0, `nothing sent while nothing changed: ${JSON.stringify(workCounts())}`);
        assert.equal(still["running.load"] ?? 0, 0, "nothing taken");
        assert.equal(still["running.row"] ?? 0, 0, `no row drawn while nothing changed, nor for the seconds: ${JSON.stringify(still)}`);
        assert.equal(still["running.draw"] ?? 0, 0, "nor the sheet");
        assert.equal(count("running.read"), count("running.beat"), "one board worked out for each beat");
        assert.equal(count("list.read"), count("running.read"), "each board reads the session list once, and nothing else does");
        assert.ok((still["list.draw"] ?? 0) <= lists * (seconds + 1), `each list drawn at most once a second: ${JSON.stringify(still)}`);
        assert.ok(
            (still["list.row"] ?? 0) <= lists * working.length * (seconds + 1),
            `only the ${working.length} working rows drawn each second, not the list's ${COUNT}: ${JSON.stringify(still)}`,
        );

        await resetBoth();
        await app.commands.submit(fourth, owner(app), { text: "please wait a while", requestId: crypto.randomUUID() });
        await until(async () => (await inPage<number>(rows)) === working.length + 1, "the fourth session", 20_000);
        await settle(4500);

        const started = await pageWork();

        console.log(`running now drawn, a fourth session started: ${JSON.stringify(started)}`);
        assert.ok((started["running.row"] ?? 0) >= 1, "its row drawn");
        assert.ok(
            (started["running.row"] ?? 0) <= (started["running.load"] ?? 0),
            `at most one row drawn for each answer (the new session's), not every row: ${JSON.stringify(started)}`,
        );
    } finally {
        for (const id of [...working, fourth]) {
            await app.commands.abort(id, owner(app));
        }

        await page.evaluate(`(await import("/store.js")).closeSheet(); "0";`);
    }
});

test("Running now's jobs (PP-733): an install's output shows as it comes, one a restart cut off says so; one job's change draws its row alone", real, async () => {
    const install = app.jobs.start("machine-tools.install", { label: "Install ocu on devbox", args: {} });
    const watch = app.jobs.start("ci.watch", { label: "Watch o/r#7", args: {}, key: "o/r#7@1" });
    const video = app.jobs.start("video.make", { label: "kling: a boat", args: {} });
    const learn = app.jobs.start("sites.learn", { label: "Learn a tool of bilibili", args: {}, key: "bilibili" });
    const jobRows = `return JSON.stringify(document.querySelectorAll('[data-part="running-job"]').length)`;
    const tail = `return JSON.stringify(document.querySelector('[data-job="${install.id}"] [data-part="running-job-tail"]')?.textContent ?? "")`;

    install.say("installing ocu");
    watch.say("attempt 1 queued");
    video.say("pending");
    learn.write("opened bilibili.com\n");
    await app.jobs.flush();
    // Cut off as a restart records it.
    await learn.interrupt();

    try {
        await page.navigate(base);
        await page.evaluate(`(await import("/store.js")).openSheet({ type: "running" }); "0";`);
        await until(async () => (await inPage<number>(jobRows)) === 4, "four jobs", 20_000);
        assert.match(
            await inPage<string>(`return JSON.stringify(document.querySelector('[data-job="${learn.id}"]').dataset.phase + " " + document.querySelector('[data-job="${learn.id}"] [data-part="running-job-cut"]')?.textContent)`),
            /^interrupted Cut off by a restart\s*after 1 minute$/,
        );
        await settle(2500);
        await resetBoth();

        // A dozen lines, a few at a time: the server commits them paced, each commit one event.
        for (let line = 0; line < 12; line++) {
            install.write(`line ${line}\n`);
            await settle(120);
        }

        await until(async () => (await inPage<string>(tail)).includes("line 11"), "the last line on its row");
        await settle(1500);

        const work = await pageWork();
        const shown = await inPage<string>(tail);

        console.log(`running now drawn, one job's output: ${JSON.stringify(work)}; server ${JSON.stringify(workCounts())}`);
        assert.ok((work["running.job-event"] ?? 0) >= 2, "its events came while it wrote");
        assert.ok((work["running.job-event"] ?? 0) <= count("job.commit"), "an event for each commit at most: paced");
        assert.ok((work["running.job"] ?? 0) >= 1, "its row drawn");
        assert.ok(
            (work["running.job"] ?? 0) <= (work["running.job-event"] ?? 0) + (work["running.load"] ?? 0),
            `one row drawn for each event or answer (the install's), not the four: ${JSON.stringify(work)}`,
        );
        assert.match(shown, /line 8\nline 9\nline 10\nline 11$/, "its last four lines");
        assert.match(shown, /^8 lines before/, "the rest folded");

        // Ended, it leaves the sheet as its last event comes.
        await install.finish();
        await until(async () => (await inPage<number>(jobRows)) === 3, "the install gone");
    } finally {
        for (const job of [install, watch, video]) {
            await job.finish();
        }

        await page.evaluate(`(await import("/store.js")).closeSheet(); "0";`);
    }
});
