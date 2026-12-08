// The app's page draws only what moves, and only as often as it must (PP-363, PP-610), in a real Chromium at a phone's
// 390 px. A looping CSS animation keeps Chrome drawing at the display's rate (on the phone, 120 Hz at a high DPI: the
// WebView's RenderThread at 32 to 74% of a core while a session worked). So nothing loops: one app ticker
// (`web/tick.js`) beats 30 times a second while something moves, and sets each moving element's variables on that
// element alone, so a beat restyles a few elements, never the page; it stops while the page is hidden, while motion is
// reduced, and while nothing moves. Each case counts the frames Chrome makes, and its style recalculations, in a trace.
import { type App, cleanUp, cleanUpAll, newSession, openApp, owner, pastWelcome, root, scriptedModel, until } from "./helpers.ts";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import { Browsers } from "./support/browser.ts";
import { findBrowser } from "./support/browser/discovery.ts";
import type { BrowserPage } from "./support/browser/page.ts";
import { VIEWPORTS } from "./support/browser/viewport.ts";

const chromium = findBrowser();
const real = { skip: chromium === undefined ? "no Chromium-based browser on this machine" : false } as const;

/** The ticker's beats a second (web/tick.js `RATE`), and the frames a second Chrome shows while something moves. */
const RATE = 30;
const LIVE_FEWEST = 24;
// Above the ticker's 30 for a working session's own frames (a line that streams in); well below the 60 a looping CSS
// animation makes headless. Counted as drawn frames, every case shows 29.8 to 30.0 (PP-614: the 36.5 of build #570 and
// the 59.75 of build #575 were Chrome's frame reporters counting one frame twice).
const LIVE_MOST = 36;
/** Where nothing moves. */
const STILL_MOST = 3;
/** Where only times count up, once a second, in the clock's frames (`everySecond`). */
const COUNTING_MOST = 6;
/**
 * Elements a beat's style recalculation may touch on average for each moving one: itself, and its child or its
 * ::before or ::after that shows the move. The 2 Hz ticker's data-tick on <html> touched 100 to 140 of a page's 280.
 */
const RECALC_ELEMENTS_EACH = 3;
/** Of an app page's elements, the share a beat may restyle. */
const RECALC_PAGE_SHARE = 0.1;
/** Milliseconds of style recalculation a beat may take on an app page (about 0.2 on the devbox). */
const RECALC_MS_EACH = 1;

/**
 * What used to loop, as the app draws it: each must leave no animation running and keep the ticker beating while it is
 * on the page (`.empty.hint .pi`, the empty session's logo, stays still and starts nothing).
 */
const LIVING: [string, string][] = [
    ["a working session's dot", `<span class="live-line"><span class="live-dot"></span></span>`],
    ["the loader", `<span class="spinner"></span>`],
    ["a working tile's mark", `<span class="state-mark working"></span>`],
    ["a working row in the session list", `<span class="session-status"><span class="status-work"></span></span>`],
    ["a working session beside", `<span class="session-working"></span>`],
    ["the list on its way", `<div><div class="session-placeholder"><span></span></div><div class="session-placeholder"><span></span></div></div>`],
    ["a streaming answer's caret", `<div class="md streaming"><p>Words</p></div>`],
    ["a streaming answer's caret, in parts", `<div class="md streaming"><div class="md-part"><p>Words</p></div></div>`],
    ["a streaming thought's caret", `<span class="live-thought-text streaming">Thinking</span>`],
    ["the assistant's caret", `<span class="assist-caret"></span>`],
    ["voice: the assistant listening", `<button class="assist-big listening"></button>`],
    ["voice: dictation listening", `<button class="mic-button listening"></button>`],
    ["Pi's browser at work", `<span class="pb-spin"></span>`],
    ["Pi's browser loading", `<div class="browser-progress on"></div>`],
    ["the progress bubble", `<span class="pip-bubble busy"><span class="icon"></span></span>`],
    ["the progress mark", `<span class="pip-mark working"><span class="icon"></span></span>`],
    ["the rail's progress", `<span class="rail-pip lit"><span class="icon"></span></span>`],
    ["subagents at work", `<span class="pulse"></span>`],
    ["a subagent at work", `<span class="sa-dot working"></span>`],
    ["an agent at work", `<span class="agents-dot working"></span>`],
    ["a board cell at work", `<span class="board-cell working"><span class="board-cell-core"></span></span>`],
    ["a CI run", `<span class="ci-dot"></span>`],
    ["/better's step", `<span class="better-cell now"></span>`],
    ["/better's tool", `<span class="better-dot"></span>`],
    ["someone typing", `<span class="typing-dots"><span></span><span></span><span></span></span>`],
    ["someone's avatar typing", `<span class="avatar typing"></span>`],
    ["the boot screen's mark", `<div class="boot-mark">π</div>`],
];

let app: App;
let server: Server;
let browsers: Browsers;
let page: BrowserPage;
let base = "";
let busy = true;
let idle: ConversationId;
let working: ConversationId;

async function inPage<T>(script: string): Promise<T> {
    return JSON.parse(await page.evaluate(script)) as T;
}

/** The animations that run and never end, by name and target. */
const looping = () =>
    inPage<string[]>(
        `return JSON.stringify(document.getAnimations().filter((each) => each.playState === "running" && each.effect?.getComputedTiming().iterations === Infinity).map((each) => \`\${each.animationName ?? "?"} on \${each.effect?.target?.className ?? "?"}\`))`,
    );

/** Every animation or transition running, by name and target: a beat must not start one (a transition on a variable's property would). */
const running = () =>
    inPage<string[]>(
        `return JSON.stringify(document.getAnimations().filter((each) => each.playState === "running").map((each) => \`\${each.animationName ?? each.transitionProperty ?? "?"} on \${each.effect?.target?.className ?? "?"}\`))`,
    );

interface Ticker {
    rate: number;
    moving: string[];
    inView: string[];
    beats: number;
    writes: number;
}

const ticker = () => inPage<Ticker>(`return JSON.stringify(window.piTicker())`);

interface Measured {
    frames: number;
    /** Style recalculations a second, their milliseconds a second, and the elements each touched on average. */
    recalcs: number;
    recalcMs: number;
    recalcElements: number;
    layouts: number;
    paints: number;
    /** The page's elements, to compare with. */
    elements: number;
}

interface TraceEvent {
    name: string;
    ph: string;
    ts: number;
    dur?: number;
    args?: { elementCount?: number; data?: { elementCount?: number } };
}

/**
 * The frames the page's compositor drew (DrawFrame, one for each frame it submits). Not the presented PipelineReporters
 * (PP-614): Chrome keeps a reporter for each BeginFrame, and a beat whose main frame runs over a vsync (its timer fired
 * in the last few ms before it) is reported by two, the main frame's and the next BeginFrame's, for one frame drawn. As
 * the 30 Hz timer drifts against the 60 Hz vsync, the reporters went from 30 to 60 a second while Chrome drew 30.
 */
const drawn = (events: TraceEvent[]) => events.filter((each) => each.name === "DrawFrame").length;

/** Frames Chrome made a second over `seconds`, and its style recalculations, layouts and paints, from a trace. */
async function measure(what: string, seconds = 4): Promise<Measured> {
    const collected: TraceEvent[] = [];
    let done = () => {};
    const complete = new Promise<void>((resolve) => {
        done = resolve;
    });

    page.onCdpEvent = (method, params) => {
        if (method === "Tracing.dataCollected") {
            collected.push(...(params.value as TraceEvent[]));
        } else if (method === "Tracing.tracingComplete") {
            done();
        }
    };
    // Whatever was moving (a sheet, the page arriving) settles first; headless Chrome draws a page it just opened in
    // fewer frames than it asks for, for some seconds (18 a second for 30 Hz in the first 1.5 s, 30 after 6).
    await new Promise((resolve) => setTimeout(resolve, 6000));
    const first = await ticker();

    await page.cdp("Tracing.start", { categories: "devtools.timeline,disabled-by-default-devtools.timeline.frame", transferMode: "ReportEvents" });
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000 + 300));
    await page.cdp("Tracing.end");
    const last = await ticker();
    await complete;
    page.onCdpEvent = undefined;
    // The events of the `seconds` from the trace's start, by its own clock (microseconds): ending the trace takes a while.
    const start = Math.min(...collected.filter((each) => each.ts > 0).map((each) => each.ts));
    const events = collected.filter((each) => each.ts >= start && each.ts < start + seconds * 1_000_000);
    const recalcs = events.filter((each) => each.name === "UpdateLayoutTree" && each.ph === "X");
    const touched = recalcs.reduce((sum, each) => sum + (each.args?.elementCount ?? each.args?.data?.elementCount ?? 0), 0);
    const measured: Measured = {
        frames: drawn(events) / seconds,
        recalcs: recalcs.length / seconds,
        recalcMs: recalcs.reduce((sum, each) => sum + (each.dur ?? 0), 0) / 1000 / seconds,
        recalcElements: recalcs.length === 0 ? 0 : touched / recalcs.length,
        layouts: events.filter((each) => each.name === "Layout" && each.ph === "X").length / seconds,
        paints: events.filter((each) => each.name === "Paint" && each.ph === "X").length / seconds,
        elements: await inPage<number>(`return JSON.stringify(document.getElementsByTagName("*").length)`),
    };

    console.log(
        `PP-610 ${what}: ticker ${((last.beats - first.beats) / (seconds + 0.3)).toFixed(1)} beats/s; ${measured.frames.toFixed(1)} frames/s; style ${measured.recalcs.toFixed(1)}/s, ${measured.recalcMs.toFixed(2)} ms/s, ${measured.recalcElements.toFixed(1)} of ${measured.elements} elements each; layout ${measured.layouts.toFixed(1)}/s; paint ${measured.paints.toFixed(1)}/s`,
    );

    return measured;
}

/**
 * About the ticker's rate in frames, each beat restyling what moves and not the page: on an app page (`page`), a small
 * share of it, quickly.
 */
async function moving(measured: Measured, page: boolean): Promise<void> {
    const count = (await ticker()).inView.length;

    assert.ok(measured.frames >= LIVE_FEWEST && measured.frames <= LIVE_MOST, `${measured.frames} frames a second`);
    assert.ok(measured.recalcs <= LIVE_MOST, `${measured.recalcs} style recalculations a second`);
    assert.ok(measured.recalcElements <= count * RECALC_ELEMENTS_EACH + 1, `${measured.recalcElements} elements a recalculation, for ${count} moving`);

    if (page) {
        assert.ok(measured.recalcElements <= measured.elements * RECALC_PAGE_SHARE, `${measured.recalcElements} elements a recalculation of ${measured.elements}`);
        assert.ok(measured.recalcMs / measured.recalcs <= RECALC_MS_EACH, `${measured.recalcMs / measured.recalcs} ms a recalculation`);
    }
}

/** The ticker beats 30 times a second for `what`, and sets the moving elements' variables. */
async function ticking(what: string): Promise<void> {
    await until(async () => (await ticker()).rate === RATE, `the ticker beating for ${what}`, 3000);
    const first = await ticker();

    assert.ok(first.inView.length > 0, what);
    await until(async () => (await ticker()).writes > first.writes, `the ticker moving ${what}`, 3000);
}

/** The ticker stopped, or (`counting`, 1) beating only once a second for the times that count up. */
const stopped = (what: string, counting = 0) => until(async () => (await ticker()).rate <= counting, `the ticker stopped (${what})`, 3000);

before(async () => {
    if (chromium === undefined) {
        return;
    }

    const model = scriptedModel((request) => {
        const last = (request as { messages: { role: string }[] }).messages.at(-1)!;

        return last.role === "user" && busy
            ? fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 90" } as never)], { stopReason: "toolUse" })
            : fauxAssistantMessage([fauxText("done")]);
    });

    app = await openApp(model, join(root, "heat-data"));
    pastWelcome(app);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browsers = new Browsers({ dataDir: mkdtempSync(join(root, "heat-browser-")), load: async () => undefined, save: () => {} });
    page = await browsers.open(1);
    await page.setViewport(VIEWPORTS.mobile);
    idle = await newSession(app);
    working = await newSession(app);
});

after(() =>
    cleanUpAll(
        async () => {
            busy = false;

            if (working !== undefined && app.isBusy(working as never)) {
                await app.commands.abort(working, owner(app));
            }
        },
        () => browsers?.closeAll({ final: true }),
        () => server?.closeAllConnections(),
        () => server?.close(),
        () => app?.close(),
        () => cleanUp(),
    ),
);

test("an empty session with nothing working is still: no animation runs, no ticker, next to no frames", real, async () => {
    await page.navigate(`${base}/login?token=${encodeURIComponent(app.config.ownerToken)}&next=${encodeURIComponent(`/s/${Number(idle)}`)}`);
    await until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(".empty.hint .pi") !== null)`), "the empty session's hint");
    const still = await measure("an empty session, nothing working");

    assert.deepEqual(await looping(), []);
    const clock = await ticker();

    assert.equal(clock.rate, 0);
    assert.deepEqual(clock.moving, []);
    assert.ok(still.frames <= STILL_MOST, `${still.frames} frames a second`);
});

test("a working session open, and the list with it: no looping animation, the ticker at 30 a second, a beat restyles only what moves", real, async () => {
    await app.commands.submit(working, owner(app), { text: "work", requestId: crypto.randomUUID() });
    await until(() => app.isBusy(working as never), "the session working", 20_000);
    await page.navigate(`${base}/s/${Number(working)}`);
    await until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(".live-dot") !== null)`), "the working session's dot", 20_000);
    await ticking("the working session");
    const open = await measure("the working session open");

    assert.deepEqual(await looping(), []);
    assert.ok((await ticker()).inView.includes("pulse"));
    await moving(open, true);

    await page.navigate(`${base}/`);
    await until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(".status-work") !== null)`), "the working row's mark", 20_000);
    await ticking("the session list");
    const list = await measure("the session list, one working");

    assert.deepEqual(await looping(), []);
    assert.ok((await ticker()).inView.includes("spin"));
    await moving(list, true);
    // The spinner turns in small steps: about 27 places a turn of 0.9 s, so some 18 in 0.6 s, each about 1/27 of a turn.
    const turns = await inPage<number[]>(
        `const at = []; const mark = document.querySelector(".status-work"); const t0 = performance.now(); while (performance.now() - t0 < 600) { const turn = Number(mark.style.getPropertyValue("--turn")); if (at.at(-1) !== turn) at.push(turn); await new Promise((resolve) => setTimeout(resolve, 8)); } return JSON.stringify(at);`,
    );
    const steps = turns.slice(1).map((each, index) => (each - turns[index]! + 1) % 1);

    assert.ok(steps.length >= 14 && steps.length <= 22, `turns ${turns.join(", ")}`);
    assert.ok(steps.every((each) => each > 0.02 && each < 0.08), `turns ${turns.join(", ")}`);
});

test("the ticker stops while the page is hidden, and while motion is reduced", real, async () => {
    await page.navigate(`${base}/s/${Number(working)}`);
    await until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(".live-dot") !== null)`), "the working session's dot", 20_000);
    await ticking("the working session");

    // The page as the WebView has it with the screen off or another app in front.
    await page.evaluate(`Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }); document.dispatchEvent(new Event("visibilitychange")); return "null";`);
    await stopped("hidden");
    await page.evaluate(`delete document.visibilityState; document.dispatchEvent(new Event("visibilitychange")); return "null";`);
    await ticking("the page shown again");

    await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });

    try {
        // Only the times counting up, once a second; the moving elements as style.css draws them still.
        await stopped("reduced motion", 1);
        assert.deepEqual(await looping(), []);
        assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector(".live-dot").style.getPropertyValue("--pulse"))`), "");
        const reduced = await measure("the working session open, reduced motion");

        assert.ok(reduced.frames <= COUNTING_MOST, `${reduced.frames} frames a second`);
    } finally {
        await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    }

    await ticking("motion back");
});

test("everything that used to loop moves with the ticker instead, restyling only itself, and the ticker stops once it goes", real, async () => {
    // A page with nothing working: the session list's working row would keep the ticker going.
    busy = false;
    await app.commands.abort(working, owner(app));
    await until(() => !app.isBusy(working as never), "the session stopped", 20_000);
    await page.navigate(`${base}/s/${Number(idle)}`);
    await until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(".empty.hint .pi") !== null)`), "the empty session's hint");
    await stopped("nothing working");

    // Voice, Pi's browser, the progress bubble and the rest all at once: about 30 frames, each restyling a few elements.
    await page.evaluate(`const box = document.createElement("div"); box.id = "heat-living"; box.style.cssText = "position: fixed; left: 24px; top: 120px; display: flex; flex-wrap: wrap; gap: 16px; z-index: 9999"; box.innerHTML = ${JSON.stringify(LIVING.map(([, markup]) => markup).join(""))}; document.body.append(box); return "null";`);
    await ticking("everything at once");
    const all = await measure("everything that used to loop, at once");

    assert.deepEqual(await looping(), []);
    // No beat starts a transition either: the variables' properties change at once.
    assert.deepEqual(await running(), []);
    await moving(all, false);
    await page.evaluate(`document.getElementById("heat-living").remove(); return "null";`);
    await stopped("all gone");

    // Each on its own keeps the ticker going.
    for (const [what, markup] of LIVING) {
        await page.evaluate(`const box = document.createElement("div"); box.id = "heat-living"; box.style.cssText = "position: fixed; left: 24px; top: 120px; display: flex; gap: 16px; z-index: 9999"; box.innerHTML = ${JSON.stringify(markup)}; document.body.append(box); return "null";`);
        assert.deepEqual(await looping(), [], what);
        await ticking(what);
        await page.evaluate(`document.getElementById("heat-living").remove(); return "null";`);
        await stopped(`${what} gone`);
    }

    // What stops moving by a class (a dot whose session waits on a limit, a session that stops) stops the ticker.
    await page.evaluate(`const box = document.createElement("div"); box.id = "heat-living"; box.style.cssText = "position: fixed; left: 24px; top: 120px"; box.innerHTML = '<span class="live-line"><span class="live-dot"></span></span><span class="sa-dot working"></span>'; document.body.append(box); return "null";`);
    await ticking("a dot and a subagent");
    await page.evaluate(`document.querySelector("#heat-living .live-line").classList.add("limited"); document.querySelector("#heat-living .sa-dot").classList.remove("working"); return "null";`);
    await stopped("a waiting dot, a subagent done");
    assert.equal(await inPage<string>(`return JSON.stringify(document.querySelector("#heat-living .live-dot").style.cssText)`), "");
    await page.evaluate(`document.getElementById("heat-living").remove(); return "null";`);

    // What is not in view waits: in a part of the page not shown, or scrolled away; it moves again once in view.
    await page.evaluate(`const box = document.createElement("div"); box.id = "heat-living"; box.style.display = "none"; box.innerHTML = '<span class="spinner"></span>'; document.body.append(box); return "null";`);
    await until(async () => (await ticker()).moving.includes("quadrant"), "the hidden spinner known");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await ticker()).rate, 0);
    await page.evaluate(`document.getElementById("heat-living").style.cssText = "position: fixed; top: -200px"; return "null";`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal((await ticker()).rate, 0);
    await page.evaluate(`document.getElementById("heat-living").style.cssText = "position: fixed; top: 120px"; return "null";`);
    await ticking("the spinner in view");
    await page.evaluate(`document.getElementById("heat-living").remove(); return "null";`);
    await stopped("the spinner gone");
});
