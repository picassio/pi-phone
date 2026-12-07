// The app's page makes few frames while things live on it (PP-363), in a real Chromium at a phone's 390 px. A looping
// CSS animation keeps Chrome drawing at the display's rate (on the phone, 120 Hz at a high DPI: the WebView's
// RenderThread at 32 to 74% of a core while a session worked). So nothing loops: one app ticker at 2 Hz (`web/tick.js`)
// sets data-tick on <html>, and pulses, spinners and carets step with it; it stops while the page is hidden, while
// motion is reduced, and while nothing on the page ticks. Each case counts the frames Chrome makes in a trace.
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

/** Frames a second Chrome may make where something lives: the ticker's two steps, and the odd redraw besides. */
const LIVE_MOST = 12;
/** Where nothing lives. */
const STILL_MOST = 3;
/** Where only times count up, once a second, in the clock's frames (`everySecond`). */
const COUNTING_MOST = 6;

/**
 * What used to loop, as the app draws it: each must leave no animation running and keep the ticker going while it is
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

const tick = () => inPage<string | null>(`return JSON.stringify(document.documentElement.dataset.tick ?? null)`);

/** Frames Chrome made a second over `seconds`, counted from a trace of the compositor's frames. */
async function framesPerSecond(what: string, seconds = 4): Promise<number> {
    let frames = 0;
    let done = () => {};
    const complete = new Promise<void>((resolve) => {
        done = resolve;
    });

    page.onCdpEvent = (method, params) => {
        if (method === "Tracing.dataCollected") {
            frames += (params.value as { name: string; ph: string }[]).filter((each) => each.name === "PipelineReporter" && each.ph === "b").length;
        } else if (method === "Tracing.tracingComplete") {
            done();
        }
    };
    // Whatever was moving (a sheet, the page arriving) settles first.
    await new Promise((resolve) => setTimeout(resolve, 1500));
    await page.cdp("Tracing.start", { categories: "disabled-by-default-devtools.timeline.frame", transferMode: "ReportEvents" });
    await new Promise((resolve) => setTimeout(resolve, seconds * 1000));
    await page.cdp("Tracing.end");
    await complete;
    page.onCdpEvent = undefined;
    const rate = frames / seconds;

    console.log(`PP-363 frames: ${what}: ${rate.toFixed(1)} a second`);

    return rate;
}

/** The ticker steps on: data-tick there, and changing. */
async function ticking(what: string): Promise<void> {
    await until(async () => (await tick()) !== null, `the ticker running for ${what}`, 3000);
    const first = await tick();

    await until(async () => (await tick()) !== first, `the ticker stepping for ${what}`, 3000);
}

const stopped = (what: string) => until(async () => (await tick()) === null, `the ticker stopped (${what})`, 3000);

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
    const rate = await framesPerSecond("an empty session, nothing working");

    assert.deepEqual(await looping(), []);
    assert.equal(await tick(), null);
    assert.ok(rate <= STILL_MOST, `${rate} frames a second`);
});

test("a working session open, and the list with it: no looping animation, the ticker steps, few frames", real, async () => {
    await app.commands.submit(working, owner(app), { text: "work", requestId: crypto.randomUUID() });
    await until(() => app.isBusy(working as never), "the session working", 20_000);
    await page.navigate(`${base}/s/${Number(working)}`);
    await until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(".live-dot") !== null)`), "the working session's dot", 20_000);
    const open = await framesPerSecond("the working session open");

    assert.deepEqual(await looping(), []);
    await ticking("the working session");
    assert.ok(open <= LIVE_MOST, `${open} frames a second`);

    await page.navigate(`${base}/`);
    await until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(".status-work") !== null)`), "the working row's mark", 20_000);
    const list = await framesPerSecond("the session list, one working");

    assert.deepEqual(await looping(), []);
    await ticking("the session list");
    assert.ok(list <= LIVE_MOST, `${list} frames a second`);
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
        await stopped("reduced motion");
        assert.deepEqual(await looping(), []);
        // Only the times counting up, once a second.
        const reduced = await framesPerSecond("the working session open, reduced motion");

        assert.ok(reduced <= COUNTING_MOST, `${reduced} frames a second`);
    } finally {
        await page.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "no-preference" }] });
    }

    await ticking("motion back");
});

test("everything that used to loop steps with the ticker instead, and the ticker stops once it goes", real, async () => {
    // A page with nothing working: the session list's working row would keep the ticker going.
    busy = false;
    await app.commands.abort(working, owner(app));
    await until(() => !app.isBusy(working as never), "the session stopped", 20_000);
    await page.navigate(`${base}/s/${Number(idle)}`);
    await until(() => inPage<boolean>(`return JSON.stringify(document.querySelector(".empty.hint .pi") !== null)`), "the empty session's hint");
    await stopped("nothing working");

    // Voice, Pi's browser, the progress bubble and the rest all at once: still few frames.
    await page.evaluate(`const box = document.createElement("div"); box.id = "heat-living"; box.style.cssText = "position: fixed; left: 24px; top: 120px; display: flex; flex-wrap: wrap; gap: 16px; z-index: 9999"; box.innerHTML = ${JSON.stringify(LIVING.map(([, markup]) => markup).join(""))}; document.body.append(box); return "null";`);
    const all = await framesPerSecond("everything that used to loop, at once");

    assert.deepEqual(await looping(), []);
    assert.ok(all <= LIVE_MOST, `${all} frames a second`);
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
});
