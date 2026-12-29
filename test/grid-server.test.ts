// The Grid's server part (PP-701, `src/extensions-bundled/grid.ts`), the drop-in that comes with pi-phone, turned on:
// off until then; where each person put their cards, per grid, in its own data (`host.data`); and Pi's `grid_view` and
// `grid_place`, which read the grids and put cards on one or take them off (a session on one grid at most).
import { type App, cleanUp, context, lastText, modelTexts, openApp, owner, scriptedModel, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";

let call: { tool: string; args: Record<string, unknown> } = { tool: "grid_view", args: {} };

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);

    if (role === "user" && text.endsWith("use the grid")) {
        return fauxAssistantMessage([fauxToolCall(call.tool, call.args as never)], { stopReason: "toolUse" });
    }

    return fauxAssistantMessage([fauxText(role === "toolResult" ? `grid: ${text}` : "done")]);
};

let app: App;

before(async () => {
    app = await openApp(scriptedModel(route));
});

after(async () => {
    await app?.close();
    cleanUp();
});

async function session(text = "hello", title?: string): Promise<ConversationId> {
    const { id } = await app.commands.createSession(owner(app), { cwd: work, ...(title === undefined ? {} : { title }) });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    return id;
}

/** What Pi read when it used a tool of the Grid's. */
async function use(tool: string, args: Record<string, unknown>): Promise<string> {
    call = { tool, args };

    return (await modelTexts(app, await session("use the grid"))).join("\n");
}

const spots = () => (app.dataFor("grid").get(owner(app).id, "spots") ?? {}) as Record<string, Record<string, { x: number; y: number }>>;

test("it comes with pi-phone and is off until it is turned on", async () => {
    const grid = app.loader.list().find((module) => module.file === "grid.ts");

    assert.equal(grid?.source, "bundled");
    assert.equal(grid?.enabled, false);
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    assert.equal(app.loader.list().find((module) => module.file === "grid.ts")?.error, undefined);
    assert.ok(app.loader.list().find((module) => module.file === "grid.ts")?.extensions.some((extension) => extension.tools.includes("grid_view")));
});

test("Pi puts sessions on a grid, reads it with its lines, and takes them off; a session is on one grid at most", async () => {
    const lead = await session("hello", "The lead");
    const { id: started } = await app.sessionControl.startLinked(lead, { cwd: work, message: "go", key: crypto.randomUUID(), title: "Helper" });

    await app.harness.waitForIdle(context);
    assert.match(await use("grid_view", {}), /Grids: loose \(No board, 0 on it\)/, "nothing is on a grid until it is put there");
    assert.match(
        await use("grid_place", { place: "loose", cards: [{ card: `s${lead}`, x: 0, y: 0 }, { card: `s${started}`, x: 300.4, y: 40 }] }),
        /Put s\d+, s\d+ on loose\. It has 2 sessions on it\./,
    );
    assert.deepEqual(spots().loose?.[`s${started}`], { x: 300, y: 40 }, "kept in its own data, rounded");

    const read = await use("grid_view", { place: "loose" });

    assert.match(read, new RegExp(`s${lead} #${lead} .{0,2}"The lead.{0,2}" · idle \\(Kuro awake\\) · x 0 y 0`));
    assert.match(read, new RegExp(`s${started} → s${lead} \\(started\\)`));

    // On the board's grid now: off the shared one.
    await use("grid_place", { place: "project:PP", cards: [{ card: `s${started}`, x: 0, y: 0 }] });
    assert.equal(spots().loose?.[`s${started}`], undefined);
    assert.deepEqual(spots()["project:PP"]?.[`s${started}`], { x: 0, y: 0 });

    assert.match(await use("grid_place", { place: "loose", remove: [`s${lead}`] }), /Took s\d+ off loose\./);
    assert.equal(spots().loose?.[`s${lead}`], undefined);
    assert.ok(app.sessionMeta(lead) !== undefined, "the session stays");
});

/** Call one of the Grid's routes as a tab of the owner's does. */
async function gridRoute(method: "GET" | "POST", path: string, body: Record<string, unknown> = {}): Promise<unknown> {
    const found = app.webs.match("grid", method, [path], owner(app));

    assert.ok(found !== undefined && "route" in found, `the Grid has ${method} ${path}`);

    return await found.route.handle({ method, params: found.params, query: new URLSearchParams(), body, user: owner(app), signal: new AbortController().signal } as never);
}

test("the Grid hears sessions change only while a page of it is open: its listeners go as the last tab closes (PP-711)", async () => {
    const before = app.sessionFeed.listening();

    assert.deepEqual(await gridRoute("POST", "watch", { tab: "tab-one-0001" }), { fresh: true });
    assert.equal(app.sessionFeed.listening(), before + 4, "changed, removed, sent and the lines that carry messages (PP-702)");
    assert.deepEqual(await gridRoute("POST", "watch", { tab: "tab-two-0002" }), { fresh: true });
    assert.deepEqual(await gridRoute("POST", "watch", { tab: "tab-one-0001" }), { fresh: false }, "a page's half-minute word");
    assert.equal(app.sessionFeed.listening(), before + 4, "once a person, however many tabs");

    await gridRoute("POST", "unwatch", { tab: "tab-one-0001" });
    assert.equal(app.sessionFeed.listening(), before + 4, "another tab still shows it");
    await gridRoute("POST", "unwatch", { tab: "tab-two-0002" });
    assert.equal(app.sessionFeed.listening(), before, "no page open: nothing listens, so a beat of the list reads nothing more");

    await assert.rejects(gridRoute("POST", "watch", {}), /tab/);
});

test("what is no grid, no card, too far, or no session of theirs is refused, saying what it should be", async () => {
    const one = await session();

    assert.match(await use("grid_place", { place: "PP", cards: [{ card: `s${one}`, x: 0, y: 0 }] }), /loose .* or project:<KEY>/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `x${one}`, x: 0, y: 0 }] }), /s<session>, a<subagent>, c<session's cell> or n<note>/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `s${one}`, x: 5e6, y: 0 }] }), /within a million/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: "s999999", x: 0, y: 0 }] }), /no session or subagent s999999/);
    assert.match(await use("grid_place", { place: "loose" }), /Give cards to put, or remove/);
});
