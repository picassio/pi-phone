/**
 * What the Grid costs the server (PP-711): each beat of the session list (`app.ts` #scheduleSessions, at most every
 * 400 ms while sessions work) sends tabs the list, and then tells drop-ins that listen what changed
 * (`SessionFeed.changed`). The app runs from this checkout with the tests' scripted model, with `--sessions` sessions
 * (one message each) and a subagent in every `--every`th, as the owner's list is (215 sessions). Then, the median of
 * `--beats` beats, in ms of this process's CPU:
 *
 * - list: what a beat costs without drop-ins (the list once, as JSON): `app.sessions()` and `JSON.stringify`;
 * - feed: `SessionFeed.changed()` with nobody listening, then with the Grid's three listeners (its `watch` route, as a
 *   tab that opened the Grid once calls it), with nothing changed (each beat reads it all again all the same);
 * - load: the Grid's turning on (the loader compiles and loads its server part), the median of `--loads`;
 * - after: the listeners left once the Grid's page closed (its `unwatch`, or none when the drop-in has no such route).
 *
 *   node scripts/bench-feed.ts                       215 sessions, a subagent in every 4th, 200 beats
 *   node scripts/bench-feed.ts --sessions 400 --every 2 --beats 400
 *
 * Not for the phone: it makes hundreds of sessions.
 */
import { cleanUp, openApp, owner, newSession, say, scriptedModel, until, context } from "../test/helpers.ts";
import { parseArgs } from "node:util";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";

const { values } = parseArgs({
    options: {
        sessions: { type: "string", default: "215" },
        every: { type: "string", default: "4" },
        beats: { type: "string", default: "200" },
        loads: { type: "string", default: "5" },
    },
});
const count = Number(values.sessions);
const every = Number(values.every);
const beats = Number(values.beats);
const loads = Number(values.loads);

const route: FauxResponseStep = (request) => {
    const all = JSON.stringify(request);
    const messages = (request as { messages: readonly { role: string; content: unknown }[] }).messages;
    const last = messages.at(-1);
    const text = JSON.stringify(last?.content ?? "");

    if (/You are the subagent/.test(all)) {
        return fauxAssistantMessage([fauxText("scouted")]);
    }

    if (last?.role === "user" && text.includes("spawn scout")) {
        return fauxAssistantMessage([fauxToolCall("subagent", { action: "spawn", name: "scout", message: "Look around." })], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText("done")]);
};
const model = scriptedModel(route);

model.setResponses(Array.from({ length: count * 4 + 50 }, () => route));

const app = await openApp(model);
const me = owner(app);

for (let n = 0; n < count; n++) {
    const id = await newSession(app);

    await say(app, id, n % every === 0 ? `Session ${n}: spawn scout` : `Session ${n}: hello`);
}

await app.harness.waitForIdle(context);
await until(() => app.subagents(me).length >= Math.floor((count - 1) / every) + 1, "every subagent", 120_000);
await until(() => app.subagents(me).every((agent) => !agent.busy && agent.reporting !== true), "the subagents done", 120_000);

/** The median CPU time of `run`, in ms, over `n` calls. */
function cpu(run: () => void, n = beats): number {
    const times: number[] = [];

    for (let index = 0; index < n; index++) {
        const before = process.cpuUsage();

        run();
        const used = process.cpuUsage(before);

        times.push((used.user + used.system) / 1000);
    }

    times.sort((a, b) => a - b);

    return Math.round(times[Math.floor(times.length / 2)]! * 100) / 100;
}

const listMs = cpu(() => JSON.stringify(app.sessions()));
const feedNobodyMs = cpu(() => app.sessionFeed.changed());
const loadTimes: number[] = [];

for (let n = 0; n < loads; n++) {
    const started = performance.now();

    await app.setExtensionEnabled(me, "grid.ts", true);
    loadTimes.push(performance.now() - started);

    if (n < loads - 1) {
        await app.setExtensionEnabled(me, "grid.ts", false);
    }
}

loadTimes.sort((a, b) => a - b);

/** Call one of the Grid's routes as the owner's tab does. */
async function call(method: "GET" | "POST", path: string): Promise<boolean> {
    const found = app.webs.match("grid", method, [path], me);

    if (found === undefined || !("route" in found)) {
        return false;
    }

    await found.route.handle({ body: { tab: "bench-tab-0001" }, query: new URLSearchParams(), user: me, params: found.params } as never);

    return true;
}

await call("POST", "watch");
const listeners = app.sessionFeed.listening();
const feedGridMs = cpu(() => app.sessionFeed.changed());
const unwatched = await call("POST", "unwatch");
const after = app.sessionFeed.listening();
const feedAfterMs = cpu(() => app.sessionFeed.changed());

console.log(
    JSON.stringify(
        {
            sessions: app.sessions(me).length,
            subagents: app.subagents(me).length,
            entries: app.sessionFeed.list(me, undefined).length,
            listJsonKb: Math.round(JSON.stringify(app.sessions()).length / 1024),
            beatMs: { list: listMs, feedNobody: feedNobodyMs, feedGrid: feedGridMs, feedAfterClose: feedAfterMs },
            loadMs: { median: Math.round(loadTimes[Math.floor(loadTimes.length / 2)]!), runs: loadTimes.map(Math.round) },
            listeners: { watching: listeners, afterClose: after, unwatchRoute: unwatched },
        },
        null,
        2,
    ),
);
await app.close();
cleanUp();
