// The Grid's server part (PP-701, `src/extensions-bundled/grid.ts`), the drop-in that comes with pi-phone, turned on:
// off until then; where each person put their cards, per grid, in its own data (`host.data`); and Pi's `grid_view` and
// `grid_place`, which read the grids and put cards on one or take them off (a session on one grid at most); and (PP-705)
// how Pi arranges a grid: beside a card with its linked sessions, lined up or tidied, lines drawn and cut (never one the
// person cut), each change kept with its Undo, for the person and for Pi.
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
        /Put on loose: s\d+ at x 0 y 0, s\d+ at x 300 y 40\. It has 2 sessions on it\. Lying over each other: s\d+\/s\d+\. Your person can undo it \(change p\d+\)\./,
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

/** The change an answer of a Grid tool names, for its Undo. */
const changeIn = (text: string) => /change (p\d+)/.exec(text)?.[1] ?? assert.fail(`no change in: ${text}`);
/** Whether two cards of a grid lie over each other (open cards, 400 by 500). */
const apart = (a: { x: number; y: number }, b: { x: number; y: number }) => a.x + 400 <= b.x || b.x + 400 <= a.x || a.y + 500 <= b.y || b.y + 500 <= a.y;

test("Pi puts a session beside a card with its linked sessions, clear of the rest; the person's Undo puts back all it did (PP-705)", async () => {
    const other = await session("hello", "Other");
    const lead = await session("hello", "Linked lead");
    const { id: started } = await app.sessionControl.startLinked(lead, { cwd: work, message: "go", key: crypto.randomUUID(), title: "Linked helper" });

    await app.harness.waitForIdle(context);
    await use("grid_place", { place: "loose", remove: Object.keys(spots().loose ?? {}) });
    await use("grid_place", { place: "loose", cards: [{ card: `s${other}`, x: 0, y: 0 }] });

    const said = await use("grid_place", { place: "loose", cards: [{ card: `s${lead}`, beside: `s${other}`, linked: true }] });

    assert.match(said, new RegExp(`Put on loose: s${lead} at x 500 y 0, s${started} at x \\d+ y -?\\d+\\.`), "right of it, the room for a line between");
    assert.match(said, new RegExp(`Linked, put by it: s${started}\\.`));
    assert.match(said, /Nothing lies over anything\./);
    assert.ok(apart(spots().loose![`s${started}`]!, spots().loose![`s${other}`]!) && apart(spots().loose![`s${started}`]!, spots().loose![`s${lead}`]!), "the linked one stands clear");
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`s${started} → s${lead} \\(started\\)`), "so their line shows");

    // The person's Undo: both come off again, the card that was there stays.
    assert.deepEqual(await gridRoute("POST", "undo", { id: changeIn(said) }), { done: "the cards are back where they stood" });
    assert.deepEqual(Object.keys(spots().loose ?? {}), [`s${other}`]);
    assert.match(await use("grid_view", { place: "loose" }), /Pi's changes here, newest first \(grid_undo takes one back\): p\d+ place .{0,2}"Other/, "what is left to take back");
    await assert.rejects(gridRoute("POST", "undo", { id: changeIn(said) }), /taken back already/);

    const activity = (app.dataFor("grid").get(owner(app).id, "activity") ?? []) as { kind: string; who?: string; count?: number }[];

    assert.deepEqual(activity.slice(-2).map((entry) => [entry.kind, entry.count]), [["pi-place", 2], ["pi-undo", 2]], "in the grid's Activity");
});

test("Pi lines cards up as a row and takes it back, and a tidy leaves nothing over anything (PP-705)", async () => {
    const ids = [await session("hello", "Row one"), await session("hello", "Row two"), await session("hello", "Row three")];
    const cards = ids.map((id) => `s${id}`);

    await use("grid_place", { place: "loose", remove: Object.keys(spots().loose ?? {}) });
    await use("grid_place", { place: "loose", cards: cards.map((card) => ({ card, x: 40, y: 40 })) });
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`Lying over each other: ${cards[0]}/${cards[1]}`), "told what lies over what");

    const row = await use("grid_arrange", { place: "loose", as: "row", cards, x: 0, y: 1000 });

    assert.match(row, new RegExp(`Lined up as a row on loose: ${cards[0]} at x 0 y 1000, ${cards[1]} at x 500 y 1000, ${cards[2]} at x 1000 y 1000\\. Nothing lies over anything\\.`));
    assert.match(await use("grid_undo", { change: changeIn(row) }), /Took back p\d+ \(line-up .*\): the cards are back where they stood\./);
    assert.deepEqual(cards.map((card) => spots().loose?.[card]), cards.map(() => ({ x: 40, y: 40 })));
    assert.match(await use("grid_undo", {}), /This session changed nothing on the grids/, "a session takes back only its own, by itself");

    assert.match(await use("grid_arrange", { place: "loose", as: "tidy" }), /grid: Tidied on loose: .*Nothing lies over anything\./);
    assert.match(await use("grid_arrange", { place: "loose", as: "column", cards: [cards[0]] }), /Give two cards or more/);
    assert.match(await use("grid_arrange", { place: "loose", as: "tidy", cards }), /tidy lays out the whole grid/);
});

test("Pi draws and cuts lines; one it cut it may draw again, one the person cut only they draw again (PP-705)", async () => {
    const [a, b] = [Number(await session("hello", "Line A")), Number(await session("hello", "Line B"))];
    const lineOf = () => app.sessionRoutes.lineBetween(a, b);

    await use("grid_place", { place: "loose", cards: [{ card: `s${a}`, x: 0, y: 3000 }, { card: `s${b}`, x: 600, y: 3000 }] });

    const drawn = await use("grid_line", { a, b, replies: true });

    assert.match(drawn, new RegExp(`Drew the line l\\d+ between #${a} and #${b}: answers come back along it\\. Both are on loose: the line shows there\\.`));
    assert.equal(lineOf()?.replies, true);
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`s${a} → s${b} \\(line l\\d+: carries their messages, answers come back\\)`));

    // Pi's cut holds nobody back; the person's Undo of Pi's line cuts it too.
    assert.match(await use("grid_line", { a, b, cut: true }), new RegExp(`Cut the line l\\d+ between #${a} and #${b}\\.`));
    assert.equal(lineOf(), undefined);
    assert.equal(app.sessionRoutes.isCut(a, b), false, "a cut of Pi's own");

    const again = await use("grid_line", { a, b });

    assert.match(again, /Drew the line .*: no answers come back along it\./);
    await gridRoute("POST", "undo", { id: changeIn(again) });
    assert.equal(lineOf(), undefined, "the person took Pi's line back");
    assert.equal(app.sessionRoutes.isCut(a, b), true, "and so cut it for Pi");
    assert.match(await use("grid_line", { a, b }), /Your person cut the line between #\d+ and #\d+: only they draw it again\./);
    assert.match(await use("grid_view", { place: "loose" }), new RegExp(`Cut by your person \\(only they draw these again\\): #${a} — #${b}`));
    assert.match(await use("grid_line", { a, b, cut: true }), /There is no line between/);
});

test("what is no grid, no card, too far, or no session of theirs is refused, saying what it should be", async () => {
    const one = await session();

    assert.match(await use("grid_place", { place: "PP", cards: [{ card: `s${one}`, x: 0, y: 0 }] }), /loose .* or project:<KEY>/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `x${one}`, x: 0, y: 0 }] }), /s<session>, a<subagent>, c<session's cell> or n<note>/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `s${one}`, x: 5e6, y: 0 }] }), /within a million/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: "s999999", x: 0, y: 0 }] }), /no session or subagent s999999/);
    assert.match(await use("grid_place", { place: "loose" }), /Give cards to put, or remove/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `s${one}`, x: 0 }] }), /Give x and y both/);
    assert.match(await use("grid_place", { place: "loose", cards: [{ card: `s${one}`, beside: "s999998" }] }), /s999998 is not on loose: put it there first/);
});
