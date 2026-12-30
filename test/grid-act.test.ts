// Acting on the Grid, its server part (PP-702, `src/extensions-bundled/grid.ts` on the app's `session-routes.ts`): a new
// session where one presses, a person's message, a line drawn between two sessions that carries their messages with the
// answer back (and cut, and taken back), what a stop, an archive or a removal ends, named before; notes as pages in
// Documents that the sessions joined to them are told of, once; each card's schedules; and the grid's Activity.
import { type App, cleanUp, context, lastText, modelTexts, openApp, owner, scriptedModel, until, work } from "./helpers.ts";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import type { FauxResponseStep } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxText } from "@earendil-works/pi-ai/providers/faux";
import type { ConversationId } from "@earendil-works/pi-durable";
import { createHandler } from "../src/server/http.ts";
import { UPKEEP } from "../src/server/step-check.ts";

const route: FauxResponseStep = (request) => {
    const { role, text } = lastText(request as never);
    const along = /(.*?)\n\n\(Message (\d+), along the grid's line/s.exec(text);

    if (role === "user" && along !== null) {
        return fauxAssistantMessage([fauxText(`the answer to ${along[2]}`)]);
    }

    return fauxAssistantMessage([fauxText("done")]);
};

let app: App;
let server: Server;
let base = "";

before(async () => {
    app = await openApp(scriptedModel(route));
    await app.setExtensionEnabled(owner(app), "grid.ts", true);
    server = createServer(createHandler({ app, listen: { host: "127.0.0.1", port: 0 }, restart: () => {} }));
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
    server?.closeAllConnections();
    server?.close();
    await app?.close();
    cleanUp();
});

/** One of the Grid's routes, as the owner's browser calls it. */
async function grid<T = Record<string, unknown>>(path: string, body?: unknown): Promise<{ status: number; body: T & { error?: string } }> {
    const response = await fetch(`${base}/api/x/grid/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${app.config.ownerToken}`, "x-pocket": "1", "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

    return { status: response.status, body: (await response.json()) as T & { error?: string } };
}

async function session(text = "hello", title?: string): Promise<ConversationId> {
    const { id } = await app.commands.createSession(owner(app), { cwd: work, ...(title === undefined ? {} : { title }) });

    await app.commands.configure(id, owner(app), { model: { provider: "faux", modelId: "faux-1" }, thinkingLevel: "off" });
    const { submissionId } = await app.commands.submit(id, owner(app), { text, requestId: crypto.randomUUID() });

    await (await app.harness.submission(submissionId, context))!.wait(context);
    await app.harness.waitForIdle(context);

    return id;
}

const spots = () => (app.dataFor("grid").get(owner(app).id, "spots") ?? {}) as Record<string, Record<string, { x: number; y: number }>>;
const userTexts = async (id: ConversationId | number) =>
    (await app.transcripts.allEntries(id as ConversationId, false)).flatMap((entry) => (entry.kind === "user" ? [entry.text] : []));

test("a new session where one pressed, its card there; a person's message is their own words", async () => {
    const started = await grid<{ id: number }>("start", { place: "loose", x: 400, y: 120, title: "From the grid", message: "" });

    assert.equal(started.status, 200, started.body.error ?? "");
    assert.deepEqual(spots().loose?.[`s${started.body.id}`], { x: 400, y: 120 });
    assert.equal(app.sessionMeta(started.body.id as unknown as ConversationId)?.title, "From the grid");

    const target = await session("first", "Target");
    const sent = await grid("send", { id: Number(target), text: "a word from the person" });

    assert.equal(sent.status, 200, sent.body.error ?? "");
    await until(async () => (await userTexts(target)).includes("a word from the person"), "their own words, with no via");
    assert.equal((await grid("send", { id: Number(target), text: "  " })).status, 400);
});

test("a drawn line carries a session's message and brings its answer back; the view and the Activity show it; cut stays cut", async () => {
    const a = await session("lead", "Lead");
    const b = await session("worker", "Worker");
    const drawn = await grid<{ line: { id: string; replies: boolean } }>("connect", { a: Number(a), b: Number(b), replies: true });

    assert.equal(drawn.status, 200, drawn.body.error ?? "");
    assert.equal(drawn.body.line.replies, true);

    const id = await app.sessionControl.send(a, Number(b), "count the files", false, crypto.randomUUID());

    await until(() => app.sessionRoutes.message(id)?.state === "answered", "answered", 30_000);
    await until(async () => (await userTexts(a)).some((text) => text.includes(`to your message ${id}`) && text.includes(`the answer to ${id}`)), "the answer back at A");

    const view = await grid<{ routes: { lines: { id: string }[]; messages: { id: number; state: string; answer?: string }[] } }>("view");

    assert.ok(view.body.routes.lines.some((line) => line.id === drawn.body.line.id));
    assert.equal(view.body.routes.messages.find((message) => message.id === id)?.answer, `the answer to ${id}`);

    const activity = await grid<{ activity: { kind: string }[]; messages: { id: number }[] }>("activity");

    assert.ok(activity.body.activity.some((entry) => entry.kind === "connect"));
    assert.ok(activity.body.messages.some((message) => message.id === id));

    assert.equal((await grid("cut", { line: drawn.body.line.id })).status, 200);
    assert.equal(app.sessionControl.lineTo(a, Number(b)), undefined);
    await assert.rejects(app.sessionControl.connect(a, Number(a), Number(b), true), /cut the line/);
    assert.equal((await grid("connect", { a: Number(a), b: Number(a), replies: true })).status, 400);
});

test("what a stop, an archive and a removal end is named before; an archive comes back", async () => {
    const a = await session("archived soon", "Old");
    const b = await session("b", "Other");

    await grid("connect", { a: Number(a), b: Number(b), replies: true });
    await grid("change", { ops: [{ place: "loose", put: [{ id: `s${a}`, x: 0, y: 0 }] }] });

    const archive = await grid<{ title: string; items: string[] }>(`loss?id=${a}&what=archive`);

    assert.equal(archive.body.title, "Old");
    assert.deepEqual(archive.body.items, ["lines:1"]);
    assert.deepEqual((await grid<{ items: string[] }>(`loss?id=${a}&what=stop`)).body.items, [], "idle: nothing to stop");
    assert.equal((await grid(`loss?id=${a}&what=explode`)).status, 400);

    assert.equal((await grid("archive", { id: Number(a), archived: true })).status, 200);
    assert.equal(app.sessionMeta(a)?.archived, true);
    assert.equal((await grid("archive", { id: Number(a), archived: false })).status, 200);
    assert.notEqual(app.sessionMeta(a)?.archived, true);
});

test("a note is a page in Documents, saved where it is; a session joined to it is told of it once; deleted, it goes", async () => {
    const worker = await session("worker", "Note reader");

    await grid("change", { ops: [{ place: "loose", put: [{ id: `s${worker}`, x: 0, y: 0 }] }] });

    const made = await grid<{ id: string }>("note", { place: "loose", x: 300, y: 0, title: "Build rules" });

    assert.equal(made.status, 200, made.body.error ?? "");
    assert.deepEqual(spots().loose?.[made.body.id], { x: 300, y: 0 });
    assert.equal((await grid("note-save", { id: made.body.id, body: "Run the tests on the devbox." })).status, 200);

    const view = await grid<{ notes: Record<string, { title: string; body: string; tell: string; links: number[] }> }>("view");

    assert.equal(view.body.notes[made.body.id]?.title, "Build rules");
    assert.equal(view.body.notes[made.body.id]?.body, "Run the tests on the devbox.");
    assert.equal(view.body.notes[made.body.id]?.tell, "linked");

    // A second note of the same title gets one of its own.
    const again = await grid<{ id: string }>("note", { place: "loose", x: 600, y: 0, title: "Build rules" });

    assert.equal((await grid<{ notes: Record<string, { title: string }> }>("view")).body.notes[again.body.id]?.title, "Build rules (2)");

    assert.equal((await grid("note-link", { id: made.body.id, session: Number(worker), on: true })).status, 200);

    const told = async () => (await modelTexts(app, worker)).filter((text) => text.includes("Notes your person keeps on the Grid")).length;

    await app.commands.submit(worker, owner(app), { text: "go on", requestId: crypto.randomUUID() });
    await until(async () => (await told()) === 1, "told of the note");
    assert.match((await modelTexts(app, worker)).join("\n"), /Build rules/);
    await app.harness.waitForIdle(context);
    await app.commands.submit(worker, owner(app), { text: "and on", requestId: crypto.randomUUID() });
    await app.harness.waitForIdle(context);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(await told(), 1, "told once, until it changes");

    assert.equal((await grid("note-tell", { id: made.body.id, tell: "everyone" })).status, 400);
    assert.equal((await grid("note-tell", { id: made.body.id, tell: "grid" })).status, 200);
    assert.equal((await grid("note-delete", { id: made.body.id })).status, 200);
    assert.equal(spots().loose?.[made.body.id], undefined);
    assert.equal((await grid<{ notes: Record<string, unknown> }>("view")).body.notes[made.body.id], undefined);
    assert.equal((await grid("note-save", { id: made.body.id, body: "x" })).status, 404);
});

test("a card says when its session's next schedule goes out", async () => {
    const planned = await session("planned", "Planned");

    await grid("change", { ops: [{ place: "loose", put: [{ id: `s${planned}`, x: 0, y: 0 }] }] });
    await app.schedules.add(planned, { when: "in 2h", text: "check the build", by: { id: owner(app).id, name: owner(app).name } }, UPKEEP);

    const schedules = await grid<{ schedules: Record<string, { next: number; count: number; text: string }> }>("schedules");
    const mine = schedules.body.schedules[String(planned)];

    assert.equal(mine?.count, 1);
    assert.match(mine?.text ?? "", /check the build/);
    assert.ok((mine?.next ?? 0) > Date.now() + 3_600_000);
});
