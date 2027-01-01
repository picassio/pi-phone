// The Grid's model (PP-701, `src/extensions-bundled/grid/model.js`), from what `host.sessions.list` gives (PP-706): Kuro's
// moods, which sessions are cards on which grid (only those put there, one grid each), the lines between them, the
// changes to the grids' places and what undoes them, and the steps, makers and parts cards show.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
    applyOps,
    cardsOf,
    cellMood,
    familyOf,
    cellsOf,
    checkOps,
    finishedOf,
    gridOf,
    hiddenOn,
    HUB_LEAST,
    hubOf,
    isHidden,
    refOf,
    LOOSE,
    linesOf,
    linkedAtWork,
    linkedOff,
    membersOf,
    MOODS,
    moodOf,
    placeOf,
    placesOf,
    STUB_FAR,
    STUBS_NAMED,
    stubsOf,
    type Entry,
    type Line,
    type Spots,
} from "../src/extensions-bundled/grid/model.js";
// @ts-expect-error: functions model.d.ts does not declare, for the browser part only.
import { addOps, agentShown, candidatesOf, foldsOf, lineOfSend, makerOf, removeOps, roleOf, SEND_SHOWN_MS, shortModel, stepOf, STUCK_MS } from "../src/extensions-bundled/grid/model.js";

const entry = (id: number, more: Partial<Entry> = {}): Entry => ({ id, kind: "session", title: `#${id}`, state: "idle", lastActivityAt: 100, createdAt: id, ...more });
const board = (role: "lead" | "task") => ({ key: "PP", title: "pi-phone", role });

const entries: Entry[] = [
    entry(1, { title: "Lead", board: board("lead") }),
    entry(2, { title: "Task", board: board("task") }),
    entry(3, { title: "Loose", subagents: { working: 1, waiting: 0, failed: 0, done: 1 } }),
    entry(4, { title: "Fork", forkOf: 3 }),
    entry(5, { title: "Started", startedFrom: 3 }),
    entry(6, { title: "Gone", state: "archived" }),
    entry(7, { title: "Settled", state: "settled", lastActivityAt: 0 }),
    { id: 30, kind: "subagent", title: "scout", parent: 3, state: "working", lastActivityAt: 0 },
    { id: 31, kind: "subagent", title: "old", parent: 3, state: "done", lastActivityAt: 0 },
];
/** Every grid's places, as the server keeps them: the shared grid holds 3, 4, 5, 6 (archived) and 7; the board's, 1 and 2. */
const all: Spots = {
    loose: { s3: { x: 0, y: 0 }, s4: { x: 300, y: 0 }, s5: { x: 300, y: 180 }, s6: { x: 0, y: 400 }, s7: { x: 600, y: 0 }, a30: { x: 600, y: 200 } },
    "project:PP": { s1: { x: 0, y: 0 }, s2: { x: 300, y: 0 } },
};
const later = 2 * 3_600_000;

test("Kuro's mood: needs you, at work, waits for another agent, asleep, failed, an answer not seen, ready; a subagent's", () => {
    assert.deepEqual(MOODS, ["awake", "works", "waits", "calls", "glad", "asleep", "hurt"]);
    assert.equal(moodOf(entry(1, { state: "waiting-approval" })), "calls");
    assert.equal(moodOf(entry(1, { state: "waiting-interview" })), "calls");
    assert.equal(moodOf(entry(1, { state: "working" })), "works");
    assert.equal(moodOf(entry(1, { state: "limited" })), "works", "a request held for a limit is at work");
    assert.equal(moodOf(entry(1, { subagents: { working: 2, waiting: 0, failed: 0, done: 0 } })), "waits", "its subagents at work");
    assert.equal(moodOf(entry(1), { linkedWork: true }), "waits", "the sessions it started at work");
    assert.equal(moodOf(entry(1, { state: "settled" }), { unseen: true }), "asleep", "settled puts it to sleep");
    assert.equal(moodOf(entry(1, { state: "failed" })), "hurt");
    assert.equal(moodOf(entry(1), { unseen: true }), "glad");
    assert.equal(moodOf(entry(1)), "awake");
    assert.equal(moodOf({ ...entry(2), kind: "subagent", state: "failed" }), "hurt");
    assert.equal(moodOf({ ...entry(2), kind: "subagent", state: "done", reporting: true }), "glad");
    assert.equal(moodOf({ ...entry(2), kind: "subagent", state: "stopped" }), "asleep");
    assert.equal(agentShown({ ...entry(2), kind: "subagent", state: "done", lastActivityAt: later - 60_000 }, later), true);
    assert.equal(agentShown({ ...entry(2), kind: "subagent", state: "done", lastActivityAt: 0 }, later), false);
});

test("the sessions waiting for the sessions they started at work, at any depth", () => {
    const chain = [entry(1), entry(2, { startedFrom: 1 }), entry(3, { startedFrom: 2, state: "working" }), entry(4, { startedFrom: 1 })];

    assert.deepEqual([...linkedAtWork(chain)].sort(), [1, 2]);
});

test("one grid per board and one shared grid, each with the sessions put on it; archived ones do not count", () => {
    assert.equal(placeOf(entries[0]!), "project:PP");
    assert.equal(placeOf(entries[2]!), LOOSE);
    assert.deepEqual(placesOf(entries, all), [
        { id: "project:PP", title: "pi-phone", count: 2 },
        { id: LOOSE, title: null, count: 4 },
    ]);
    assert.deepEqual(placesOf(entries, {}), [
        { id: "project:PP", title: "pi-phone", count: 0 },
        { id: LOOSE, title: null, count: 0 },
    ], "nothing is on a grid until it is put there");
    assert.deepEqual([...membersOf(all.loose)], [3, 4, 5, 6, 7], "a subagent's place is not a member");
    assert.equal(gridOf(all, 2), "project:PP");
    assert.equal(gridOf(all, 99), undefined);
});

test("only the sessions put on a grid are its cards, each with the card it hangs from; their subagents are a cell each, unless folded", () => {
    const loose = cardsOf(entries, membersOf(all.loose));

    assert.deepEqual(
        loose.map((card) => [card.id, card.parent ?? null]),
        [
            ["s3", null],
            ["s4", "s3"],
            ["s5", "s3"],
            ["s7", null],
        ],
        "the archived one is not shown; subagents are not cards of their own (PP-712)",
    );
    assert.deepEqual(
        cellsOf(entries, membersOf(all.loose), { now: later }).map((cell) => [cell.id, cell.lead, cell.parent, cell.members.map((member) => member.id)]),
        [["c3", 3, "s3", [30]]],
        "one cell for #3, led by it, beside it; the subagent done over an hour ago is not a row",
    );
    assert.deepEqual(cellsOf(entries, membersOf(all.loose), { now: later, folded: new Set([3]) }), [], "folded behind its session");
    assert.deepEqual(cellsOf(entries, membersOf(all.loose), { now: 0 })[0]?.members.map((member) => member.id), [30, 31], "within the hour, the one done too, oldest first");
    assert.equal(cellMood(entries.filter((each) => each.kind === "subagent")), "works", "a cell is at work while one of it is");
    assert.equal(cellMood([{ ...entry(9), kind: "subagent", state: "done" }]), "asleep");
    assert.equal(cellMood([{ ...entry(9), kind: "subagent", state: "done" }, { ...entry(8), kind: "subagent", state: "waiting-approval" }]), "calls");
    assert.deepEqual([...foldsOf(entries, membersOf(all.loose), later)], [[3, { count: 1, works: 1, calls: 0, hurt: 0 }]]);
    assert.deepEqual(cardsOf(entries, new Set()), [], "an empty grid");
    assert.deepEqual(
        cardsOf(entries, membersOf(all["project:PP"])).map((card) => [card.id, card.parent ?? null]),
        [
            ["s1", null],
            ["s2", "s1"],
        ],
    );
});

test("lines: a subagent to its session, a fork, a task to its board's main session, a started session, a message of the last half hour", () => {
    const now = 1_000_000_000;
    const loose = cardsOf(entries, membersOf(all.loose));
    const cells = cellsOf(entries, membersOf(all.loose), { now: later });
    const sends = [
        { from: 4, to: 5, at: now - 60_000 },
        { from: 5, to: 4, at: now - 30_000 },
        { from: 3, to: 4, at: now - 10_000 },
        { from: 3, to: 5, at: now - SEND_SHOWN_MS - 1 },
    ];
    const lines = linesOf(loose, sends, now, [], [], cells);

    assert.deepEqual(
        lines.map((line) => `${line.kind} ${line.from}→${line.to}`),
        ["subagent c3→s3", "fork s4→s3", "started s5→s3", "send s4→s5"],
        "one line a pair; a message between joined cards passes along their line",
    );
    assert.deepEqual(lineOfSend(lines, loose, { from: 3, to: 4, at: now }), { id: "fork:s4:s3", backward: true });
    assert.deepEqual(lineOfSend(lines, loose, { from: 4, to: 5, at: now }), { id: "send:s4:s5", backward: false });
    assert.equal(lineOfSend(lines, loose, { from: 1, to: 4, at: now }), undefined, "not both on this grid");
    assert.deepEqual(
        linesOf(cardsOf(entries, membersOf(all["project:PP"])), [], now).map((line) => `${line.kind} ${line.from}→${line.to}`),
        ["task s2→s1"],
    );
});

test("adding sessions lists those not on the grid, its own first; adding moves one from another grid; Undo puts all back", () => {
    assert.deepEqual(
        candidatesOf(entries, LOOSE, all).map((each: { entry: Entry; on: string | null; here: boolean }) => [each.entry.id, each.on, each.here]),
        [
            [1, "project:PP", false],
            [2, "project:PP", false],
        ],
    );
    assert.deepEqual(
        candidatesOf(entries, "project:PP", {}).map((each: { entry: Entry }) => each.entry.id),
        [1, 2, 3, 4, 5, 7],
        "the board's own first; archived never",
    );

    const { ops, undo } = addOps(all, LOOSE, [{ id: "s2", x: 900, y: 0 }]);

    assert.deepEqual(ops, [
        { place: "project:PP", remove: ["s2"] },
        { place: LOOSE, put: [{ id: "s2", x: 900, y: 0 }] },
    ]);

    const moved = applyOps(all, ops);

    assert.equal(gridOf(moved, 2), LOOSE, "on one grid at most");
    assert.deepEqual(applyOps(moved, undo), all, "one Undo puts everything back");
    assert.equal(gridOf(applyOps(all, [{ place: LOOSE, put: [{ id: "s1", x: 0, y: 900 }] }]), 1), LOOSE, "applyOps keeps it to one grid by itself");

    const removed = removeOps(all, LOOSE, ["s4", "s5", "s99"]);

    assert.deepEqual(removed.ops, [{ place: LOOSE, remove: ["s4", "s5"] }]);
    assert.deepEqual(applyOps(applyOps(all, removed.ops), removed.undo), all);
});

test("changes from a browser are checked: grids, cards, places within a million of the middle, at most 50 changes", () => {
    assert.deepEqual(checkOps([{ place: "loose", put: [{ id: "s3", x: 10.4, y: -20.6 }], remove: ["a30"] }]), [
        { place: "loose", put: [{ id: "s3", x: 10, y: -21 }], remove: ["a30"] },
    ]);
    assert.throws(() => checkOps([]), /1 to 50 changes/);
    assert.throws(() => checkOps([{ place: "PP", put: [] }]), /loose .* or project:<KEY>/);
    assert.throws(() => checkOps([{ place: "loose", put: [{ id: "x3", x: 0, y: 0 }] }]), /s<session>, a<subagent>, c<session's cell>, g<cell> or n<note>/);
    assert.throws(() => checkOps([{ place: "loose", put: [{ id: "s3", x: 5e6, y: 0 }] }]), /within a million/);
    assert.throws(() => checkOps([{ place: "loose", remove: ["../x"] }]), /s<session>, a<subagent>, c<session's cell>, g<cell> or n<note>/);
    assert.deepEqual(checkOps([{ place: "loose", put: [{ id: "c3", x: 1.4, y: 2 }] }]), [{ place: "loose", put: [{ id: "c3", x: 1, y: 2 }] }], "a session's cell has a place (PP-712)");
});

test("a card's step, and a step that has gone on past a minute; who makes its model; its part", () => {
    const now = 1_000_000;
    const agent = (more: Partial<Entry>): Entry => ({ ...entry(9), kind: "subagent", parent: 1, ...more });

    assert.equal(stepOf(agent({ state: "done", step: { text: "tests", at: now } }), now), null);
    assert.deepEqual(stepOf(agent({ state: "working", step: { text: "npm test", at: now - 30_000 } }), now), { text: "npm test", since: now - 30_000, stuck: false });
    assert.equal(stepOf(agent({ state: "working", step: { text: "npm test", at: now - STUCK_MS - 1 } }), now)?.stuck, true);
    assert.equal(stepOf(agent({ state: "working" }), now), null);
    assert.equal(makerOf("claude-opus-5-6"), "anthropic");
    assert.equal(makerOf("gpt-6.2-sol"), "openai");
    assert.equal(makerOf("gemini-3-pro"), "google");
    assert.equal(makerOf("grok-5"), "xai");
    assert.equal(makerOf("faux-1"), null);
    assert.equal(shortModel("claude-opus-4-5-20251101"), "Opus 4.5", "Kurowire's short name, numbers with dots");
    assert.equal(shortModel("anthropic/claude-sonnet-5"), "Sonnet 5");
    assert.equal(shortModel("Claude Opus 5.6"), "Opus 5.6");
    assert.equal(shortModel("gpt-5.2-codex"), "GPT 5.2 Codex");
    assert.equal(shortModel(undefined), "");
    assert.equal(roleOf(entries[0]), "lead");
    assert.equal(roleOf(entries[1]), "task");
    assert.equal(roleOf(entries[2]), "session");
    assert.equal(roleOf(entries[7]), "subagent");
});

test("a card's linked sessions off its grid (PP-718): its board's, its forks and started ones, those messaged lately; none archived, none on it", () => {
    const now = 1_000_000_000;
    const linked: Entry[] = [
        entry(1, { title: "Lead", board: board("lead") }),
        entry(2, { title: "Task", board: board("task") }),
        entry(3, { title: "Task elsewhere", board: board("task") }),
        entry(4, { title: "Fork", forkOf: 1 }),
        entry(5, { title: "Started, archived", startedFrom: 1, state: "archived" }),
        entry(6, { title: "Started by the fork", startedFrom: 4 }),
        entry(7, { title: "Talks" }),
        entry(8, { title: "Told" }),
        entry(9, { title: "Told long ago" }),
        entry(10, { title: "Started, on the grid", startedFrom: 1 }),
        { id: 40, kind: "subagent", title: "scout", parent: 1, state: "working", lastActivityAt: now },
    ];
    const spots: Spots = { loose: { s1: { x: 0, y: 0 }, s7: { x: 500, y: 0 }, s10: { x: 0, y: 600 } }, "project:PP": { s3: { x: 0, y: 0 } } };
    const sends = [
        { from: 7, to: 8, at: now - 60_000 },
        { from: 9, to: 1, at: now - SEND_SHOWN_MS - 1 },
        { from: 1, to: 4, at: now - 1000 },
    ];
    const off = linkedOff(linked, spots, LOOSE, sends, now);

    assert.deepEqual(Object.fromEntries(off), {
        1: [
            { id: 2, why: "task", on: null },
            { id: 3, why: "task", on: "project:PP" },
            { id: 4, why: "fork", on: null },
        ],
        7: [{ id: 8, why: "sent", on: null }],
    }, "oldest first; a fork it messaged is its fork; not the archived, nor the one on the grid, nor one its fork started, nor a message of long ago");
    assert.deepEqual(Object.fromEntries(linkedOff(linked, spots, "project:PP", [], now)), { 3: [{ id: 1, why: "lead", on: LOOSE }] }, "a task session's board main session");
    assert.equal(linkedOff(linked, {}, LOOSE, sends, now).size, 0, "nothing on the grid, nothing linked off it");
});

test("a task session and the session that ran its task (task_run, PP-718): a run line, one family, by it on the grid, +N both ways", () => {
    const now = 1_000_000_000;
    const ran: Entry[] = [
        entry(1, { title: "Board main", board: board("lead") }),
        entry(2, { title: "pi-phone dev" }),
        entry(3, { title: "PP-712 · a task", board: board("task"), ranBy: 2 }),
        entry(4, { title: "Run by the main", board: board("task"), ranBy: 1 }),
    ];
    const both: Spots = { loose: { s2: { x: 0, y: 0 }, s3: { x: 600, y: 0 } } };

    assert.deepEqual(
        linesOf(cardsOf(ran, membersOf(both.loose)), [], now).map((line) => `${line.kind} ${line.from}→${line.to}`),
        ["run s3→s2"],
        "the line the owner missed on #993's grid",
    );
    assert.equal(cardsOf(ran, new Set([2, 3])).find((card) => card.id === "s3")?.parent, "s2", "placed by the session that ran it");
    assert.deepEqual(
        linesOf(cardsOf(ran, new Set([1, 4])), [], now).map((line) => `${line.kind} ${line.from}→${line.to}`),
        ["task s4→s1"],
        "run by its board's main session: one line, the task's",
    );
    assert.deepEqual(familyOf(ran, 2), [3], "the task session it ran");
    assert.deepEqual(familyOf(ran, 3), [1, 2], "its board's main session and the session that ran it");
    assert.deepEqual(Object.fromEntries(linkedOff(ran, { loose: { s2: { x: 0, y: 0 } } }, LOOSE, [], now)), { 2: [{ id: 3, why: "ran", on: null }] });
    assert.deepEqual(Object.fromEntries(linkedOff(ran, { loose: { s3: { x: 0, y: 0 } } }, LOOSE, [], now)), {
        3: [
            { id: 1, why: "lead", on: null },
            { id: 2, why: "runner", on: null },
        ],
    });
});

test("hidden cards (PP-718): those still on the grid; a session's cell hides with it, and every line of theirs goes", () => {
    const hidden = hiddenOn({ loose: ["s3", "s99"], "project:PP": ["s1"] }, all, LOOSE);

    assert.deepEqual([...hidden], ["s3"], "one taken off the grid is not hidden there");
    assert.equal(hiddenOn(undefined, all, LOOSE).size, 0);

    const members = membersOf(all.loose);
    const cards = cardsOf(entries, members);
    const cells = cellsOf(entries, members, { now: later });
    const shownCards = cards.filter((card) => !isHidden(hidden, card));
    const shownCells = cells.filter((card) => !isHidden(hidden, card));
    const now = 1_000_000_000;

    assert.deepEqual(shownCards.map((card) => card.id), ["s4", "s5", "s7"]);
    assert.deepEqual(shownCells, [], "its subagents' cell with it");
    assert.deepEqual(
        linesOf(shownCards, [{ from: 3, to: 4, at: now }, { from: 4, to: 5, at: now }], now, [{ id: "r1", a: 3, b: 7, replies: false }], [{ id: "n1", links: [3, 7] }], shownCells).map((line) => `${line.kind} ${line.from}→${line.to}`),
        ["send s4→s5", "note n1→s7"],
        "no fork, started, drawn, message or note line of the hidden card",
    );
});

test("a grid's main card (PP-719): the one the person made main, else its board's main session, else the card most hang from, at least two", () => {
    const hub = [
        entry(10, { title: "pi-phone dev" }),
        entry(11, { startedFrom: 10 }),
        entry(12, { ranBy: 10 }),
        entry(13, { forkOf: 10, startedFrom: 10 }),
        entry(14, { startedFrom: 11 }),
        entry(15),
    ];
    const cards = cardsOf(hub, new Set([10, 11, 12, 13, 14, 15]));

    assert.deepEqual(hubOf(cards), { id: "s10", why: "lines" }, "three hang from it (a fork that it also started counts once)");
    assert.deepEqual(hubOf(cards, "s15"), { id: "s15", why: "mark" }, "the person's choice first");
    assert.deepEqual(hubOf(cards, "s99"), { id: "s10", why: "lines" }, "a mark of a card not on the grid is no choice");
    assert.equal(hubOf(cardsOf(hub, new Set([11, 14, 15]))), null, `one hanging from it is fewer than ${HUB_LEAST}`);
    assert.equal(hubOf([]), null);

    // A board's grid: its main session, however many hang from another.
    const onBoard = cardsOf([...hub, ...entries], new Set([1, 2, 10, 11, 12, 13]));

    assert.deepEqual(hubOf(onBoard), { id: "s1", why: "lead" });
    assert.deepEqual(hubOf(onBoard, "s10"), { id: "s10", why: "mark" });
});

test("finished cards step back (PP-719): settled ones, not at work, asking, failed, waiting on what they started, nor the main card", () => {
    const some = [
        entry(20, { state: "settled" }),
        entry(21, { state: "settled" }),
        entry(22, { state: "working" }),
        entry(23, { state: "failed" }),
        entry(24, { state: "waiting-interview" }),
        entry(25, { state: "settled", subagents: { working: 1, waiting: 0, failed: 0, done: 0 } }),
        entry(26, { state: "settled" }),
        entry(27, { state: "working", startedFrom: 26 }),
        entry(28),
    ];
    const cards = cardsOf(some, new Set([20, 21, 22, 23, 24, 25, 26, 27, 28]));

    assert.deepEqual(finishedOf(cards, linkedAtWork(some), "s21"), ["s20"]);
    assert.deepEqual(finishedOf(cards, linkedAtWork(some)), ["s20", "s21"]);
});

test("far out a card says its short ref large and the rest of its title (PP-719)", () => {
    assert.deepEqual(refOf({ id: 2190634, title: "PP-704 · Grid: background…" }), { ref: "PP-704", words: "Grid: background…" });
    assert.deepEqual(refOf({ id: 5, title: "RV-1 - Add average(numbers)" }), { ref: "RV-1", words: "Add average(numbers)" });
    assert.deepEqual(refOf({ id: 6, title: "Review PP-97 before it ships" }), { ref: "PP-97", words: "Review before it ships" });
    assert.deepEqual(refOf({ id: 993, title: "pi-phone dev" }), { ref: "#993", words: "pi-phone dev" });
    assert.deepEqual(refOf({ id: 7, title: "Use utf-8 everywhere" }), { ref: "#7", words: "Use utf-8 everywhere" }, "lower-case is no ref");
});

test("a card's ways to the cards it is linked to out of sight (PP-745, Kurowire's stubs): another sector, hidden, far off; none while in sight", () => {
    const line = (kind: Line["kind"], from: string, to: string): Line => ({ id: `${kind}:${from}:${to}`, kind, from, to });
    const lines = [
        line("route", "s1", "s2"),
        line("started", "s3", "s1"),
        line("fork", "s4", "s1"),
        line("task", "s5", "s1"),
        line("send", "s6", "s1"),
        line("note", "n1", "s1"),
        line("route", "s1", "s2"),
        line("started", "s7", "s1"),
    ];
    const sectors: Record<string, string> = { s1: "a", s2: "b", s3: "a", s4: "a", s5: "a", s6: "b", s7: "a" };
    const boxes: Record<string, { x: number; y: number; w: number; h: number }> = {
        s1: { x: 0, y: 0, w: 400, h: 500 },
        s2: { x: 460, y: 0, w: 400, h: 500 },
        s3: { x: 0, y: 540, w: 400, h: 500 },
        s4: { x: 460 + STUB_FAR, y: 0, w: 400, h: 500 },
        s5: { x: 400 + STUB_FAR, y: 0, w: 400, h: 500 },
        s7: { x: 0, y: 540, w: 400, h: 500 },
    };
    const hidden = new Set(["s7"]);
    const stubs = stubsOf(lines, { sectorOf: (id) => sectors[id], hidden: (id) => hidden.has(id), boxOf: (id) => boxes[id] });

    assert.deepEqual(stubs.get("s1"), [
        { id: "s2", why: "sector", sector: "b" },
        { id: "s4", why: "far", sector: "a" },
        { id: "s7", why: "hidden", sector: "a" },
    ], "a message's line and a note's make no way; s3 is by it; s5 stands exactly as far as it counts, no farther");
    assert.deepEqual(stubs.get("s2"), [{ id: "s1", why: "sector", sector: "a" }], "both ways");
    assert.equal(stubs.has("s7"), false, "a hidden card has none: it does not show");
    assert.equal(stubs.has("s3"), false);

    const inNone = stubsOf([line("route", "s1", "s9")], { sectorOf: (id) => sectors[id], hidden: () => false, boxOf: (id) => boxes[id] });

    assert.deepEqual(inNone.get("s1"), [{ id: "s9", why: "sector", sector: null }], "one in no sector, from one in a sector");
    assert.deepEqual(inNone.get("s9"), [{ id: "s1", why: "sector", sector: "a" }]);
    assert.equal(STUBS_NAMED, 4, "Kurowire's NAMED");
});
