/**
 * How the session list holds up with hundreds of sessions on a slow phone (PP-491). The app runs from this checkout with
 * the tests' scripted model; a headless Chromium at phone size (390x844, touch) has its CPU slowed 4x. It makes
 * `--sessions` sessions (each with a message), archives `--archived` of them, and keeps one at work, as the owner's list
 * is (155 shown, more archived, often one working). Then, the median of the runs:
 *
 * - back: from an open session, Back to the list: the time to the first frame with its rows, and the main thread's work
 *   until the page is quiet (Chromium's TaskDuration);
 * - drawer: the list's drawer opened over a session, the same;
 * - key: one letter typed in the list's search, to the frame after, and its work;
 * - idle: the main thread's work in 5 s on the list while a session works (its row's time moves each second);
 * - the bytes of `GET /api/me`, of the `hello` and `sessions` events a tab gets as it first connects, and of those each
 *   switch to a session and back brings (a new stream each time).
 *
 *   node scripts/bench-list.ts                          5 runs, after one to warm up
 *   node scripts/bench-list.ts --sessions 800 --archived 0 --runs 7
 *   node scripts/bench-list.ts --scope recent           the list on another scope (all, priority, recent; PP-613)
 *
 * Needs a Chromium-based browser (as the UI tests do); not for the phone.
 */
import { cleanUp, lastText, newSession, openApp, owner, root, say, scriptedModel, until } from "../test/helpers.ts";
import { mkdtempSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import { Chromium, type Json } from "../test/support/browser/cdp.ts";
import { findBrowser } from "../test/support/browser/discovery.ts";
import { createHandler } from "../src/server/http.ts";

const { values } = parseArgs({
    options: {
        runs: { type: "string", default: "5" },
        sessions: { type: "string", default: "400" },
        archived: { type: "string", default: "245" },
        cpu: { type: "string", default: "4" },
        settle: { type: "string", default: "1500" },
        scope: { type: "string", default: "all" },
    },
});
const runs = Number(values.runs);
const count = Number(values.sessions);
const archived = Number(values.archived);
const settleMs = Number(values.settle);
const executable = findBrowser();

if (executable === undefined) {
    throw new Error("No Chromium-based browser on this machine: the benchmark needs one.");
}

/** "work for a while" streams for minutes at the scripted model's 2000 tokens a second; the rest echo. */
const route: FauxResponseStep = (context) => {
    const { text } = lastText(context as never);

    return fauxAssistantMessage([fauxText(text.includes("work for a while") ? "word ".repeat(600_000) : `echo: ${text}`)]);
};
const model = scriptedModel(route);

model.setResponses(Array.from({ length: count + 20 }, () => route));
const app = await openApp(model);
const ids = [];

for (let n = 0; n < count; n++) {
    const id = await newSession(app);

    await say(app, id, `Session ${n}: ${n % 3 === 0 ? "fix the build" : n % 3 === 1 ? "review the change" : "plan the release"}`);
    ids.push(id);
}

for (const id of ids.slice(0, archived)) {
    await app.commands.updateSession(id, owner(app), { archived: true });
}

const open = ids.at(-1)!;
const working = ids.at(-2)!;

await app.commands.submit(working, owner(app), { text: "work for a while", requestId: "bench-work" });
await until(() => app.isBusy(working), "the working session");

const handler = createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} });
const server = createServer((request, response) => {
    void handler(request, response);
});

await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
const chromium = await Chromium.launch(executable, mkdtempSync(join(root, "bench-")), []);
const { connection } = chromium;
const { targetId } = await connection.send("Target.createTarget", { url: "about:blank" });
const { sessionId } = await connection.send("Target.attachToTarget", { targetId, flatten: true });
const send = (method: string, params: Record<string, unknown> = {}): Promise<Json> =>
    connection.send(method, params, sessionId, 120_000);
/** The events the page's stream brought, by name: how many, and their bytes. */
const streamed = new Map<string, { count: number; bytes: number }>();

connection.listen(sessionId, (method, params) => {
    if (method === "Network.eventSourceMessageReceived") {
        const name = String(params.eventName);
        const had = streamed.get(name) ?? { count: 0, bytes: 0 };

        had.count++;
        had.bytes += Buffer.byteLength(String(params.data));
        streamed.set(name, had);
    }
});

async function evaluate<T>(expression: string): Promise<T> {
    const reply = await send("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true, timeout: 110_000 });

    if (reply.exceptionDetails !== undefined) {
        throw new Error(String(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text));
    }

    return reply.result.value as T;
}

const waitFor = (expression: string, what: string) =>
    until(async () => (await evaluate<boolean>(expression)) === true, what, 120_000);

async function busy(): Promise<number> {
    const { metrics } = await send("Performance.getMetrics");

    return 1000 * Number((metrics as { name: string; value: number }[]).find((each) => each.name === "TaskDuration")?.value ?? 0);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const agent = (await connection.send("Browser.getVersion")).userAgent as string;
const version = /Chrome\/([\d.]+)/.exec(agent)?.[1] ?? "130.0.0.0";

await Promise.all([
    send("Page.enable"),
    send("Runtime.enable"),
    send("Network.enable"),
    send("Performance.enable", { timeDomain: "timeTicks" }),
    send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true }),
    send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 }),
    send("Emulation.setUserAgentOverride", {
        userAgent: `Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version} Mobile Safari/537.36`,
    }),
]);
await send("Page.navigate", { url: `${base}/login?token=${encodeURIComponent(app.config.ownerToken)}` });

const ROW = ".home-list .session-row";
const onList = `location.pathname === "/" && document.querySelectorAll(${JSON.stringify(ROW)}).length > 5`;

await waitFor(onList, "the session list");
// The scope each list drawn from here on opens on: this device's last one.
await evaluate(`localStorage.setItem("pocket.sessionScope", ${JSON.stringify(values.scope)})`);
await pause(1500);
const me = await evaluate<number>(`fetch("api/me").then((response) => response.text()).then((text) => new Blob([text]).size)`);
const payload = structuredClone(Object.fromEntries(streamed));

streamed.clear();
const rows = await evaluate<number>(`import("/store.js").then(({ store }) => store.state.sessions.length)`);

await send("Emulation.setCPUThrottlingRate", { rate: Number(values.cpu) });

type Step = { task: number; frame: number };

/**
 * Run `act` in the page and time it to the first frame where `ready` holds (in the page's own clock), then wait for the
 * page to settle: the main thread's work across all of it.
 */
async function measure(act: string, ready: string): Promise<Step> {
    await pause(1000);
    const before = await busy();
    const frame = await evaluate<number>(`(async () => {
        const started = performance.now();

        ${act};

        return await new Promise((resolve) => {
            const check = () => (${ready}) ? requestAnimationFrame(() => resolve(performance.now() - started)) : requestAnimationFrame(check);

            check();
        });
    })()`);

    await pause(settleMs);

    return { task: (await busy()) - before, frame };
}

const STORE = `(await import("/store.js"))`;
const results: Record<"back" | "drawer" | "key", Step[]> = { back: [], drawer: [], key: [] };
const idle: number[] = [];

for (let run = 0; run <= runs; run++) {
    await evaluate(`(async () => ${STORE}.navigate(${Number(open)}))()`);
    await waitFor(`location.pathname === "/s/${Number(open)}" && document.querySelector(".composer textarea") !== null`, "the session");
    const drawer = await measure(`${STORE}.store.set({ drawer: true })`, `document.querySelectorAll(".drawer .session-row").length > 5`);

    await evaluate(`(async () => ${STORE}.store.set({ drawer: false }))()`);
    const back = await measure("history.back()", onList);
    const key = await measure(
        `const field = document.querySelector('[data-part="session-search"] input'); field.focus(); field.value = "fix"; field.dispatchEvent(new Event("input", { bubbles: true }))`,
        `document.querySelectorAll(${JSON.stringify(ROW)}).length > 0 && document.querySelector('[data-part="session-search"] input').value === "fix"`,
    );

    await evaluate(`(async () => {
        const field = document.querySelector('[data-part="session-search"] input');

        field.value = "";
        field.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);
    await pause(1500);
    const quiet = await busy();

    await pause(5000);
    const idleMs = (await busy()) - quiet;

    // The first run warms the page up: not counted.
    if (run > 0) {
        results.back.push(back);
        results.drawer.push(drawer);
        results.key.push(key);
        idle.push(idleMs);
    }
}

const median = (list: number[]) => Math.round([...list].sort((a, b) => a - b)[Math.floor(list.length / 2)] ?? Number.NaN);
const summary = (steps: Step[]) => ({
    frameMs: median(steps.map((step) => step.frame)),
    taskMs: median(steps.map((step) => step.task)),
    frames: steps.map((step) => Math.round(step.frame)),
});

console.log(
    JSON.stringify(
        {
            sessions: rows,
            archived,
            scope: values.scope,
            cpu: Number(values.cpu),
            back: summary(results.back),
            drawer: summary(results.drawer),
            key: summary(results.key),
            idle5sTaskMs: median(idle),
            bytes: {
                me,
                first: { hello: payload.hello, sessions: payload.sessions },
                // Each run goes to a session and back: two connections.
                perSwitch: {
                    hello: Math.round((streamed.get("hello")?.bytes ?? 0) / ((runs + 1) * 2)),
                    sessions: Math.round((streamed.get("sessions")?.bytes ?? 0) / ((runs + 1) * 2)),
                },
            },
        },
        null,
        2,
    ),
);
await app.commands.abort(working, owner(app));
chromium.kill();
server.closeAllConnections();
server.close();
await app.close();
cleanUp();
