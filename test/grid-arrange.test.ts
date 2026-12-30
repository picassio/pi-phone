// Where Pi's grid tools put cards (PP-705, `grid/arrange.js`), and what undoes a change (`grid/model.js` inverseOps) and
// a session's family (familyOf), what it brings to a grid and the changes that put cards by another (joinOps, which
// PP-718's auto-join reuses): pure, after Kurowire's place, line_up and tidy.
import assert from "node:assert/strict";
import { test } from "node:test";
import { besideOf, familyToBring, joinOps, layoutOf, linedUp, overlapsOf, ROOM, tidiedBy } from "../src/extensions-bundled/grid/arrange.js";
import { applyOps, familyOf, inverseOps, type Entry, type Spots } from "../src/extensions-bundled/grid/model.js";

const entry = (id: number, more: Partial<Entry> = {}): Entry => ({ id, kind: "session", title: `#${id}`, state: "idle", lastActivityAt: 0, createdAt: id, ...more });
const box = (id: string, x: number, y: number, w = 400, h = 500) => ({ id, x, y, w, h });

test("beside a card: on the side asked, a line's room from it, past whatever stands in the way, on the grid's lines", () => {
    const target = box("s1", 0, 0);
    const size = { w: 400, h: 500 };

    assert.deepEqual(besideOf(target, size), { x: 400 + ROOM.x, y: 0 }, "right of it by default");
    assert.deepEqual(besideOf(target, size, "below"), { x: 0, y: 500 + ROOM.y });
    assert.deepEqual(besideOf(target, size, "left", 40), { x: -440, y: 0 });
    assert.deepEqual(besideOf(target, size, "above", 0), { x: 0, y: -500 });
    // Something already right of it: past that one, with the same room.
    assert.deepEqual(besideOf(target, size, "right", undefined, [target, box("s2", 500, 0)]), { x: 1000, y: 0 });
    assert.deepEqual(besideOf(target, { w: 300, h: 140 }, "right", 30), { x: 440, y: 0 }, "on the grid's lines (20)");
    assert.throws(() => besideOf(target, size, "inside"), /side is right, left, below, above/);
});

test("lined up as a row, a column or a block, in the order named, the room between them, from 0, 0", () => {
    const sizes = [
        { id: "a", w: 400, h: 500 },
        { id: "b", w: 360, h: 300 },
        { id: "c", w: 240, h: 140 },
        { id: "d", w: 400, h: 500 },
    ];

    assert.deepEqual([...linedUp(sizes, "row")], [["a", { x: 0, y: 0 }], ["b", { x: 500, y: 0 }], ["c", { x: 960, y: 0 }], ["d", { x: 1300, y: 0 }]]);
    assert.deepEqual([...linedUp(sizes, "column", 20)].map(([id, at]) => [id, at.y]), [["a", 0], ["b", 520], ["c", 840], ["d", 1000]]);
    // Two by two: each column as wide as its widest, each row as tall as its tallest.
    assert.deepEqual([...linedUp(sizes, "block")], [["a", { x: 0, y: 0 }], ["b", { x: 500, y: 0 }], ["c", { x: 0, y: 560 }], ["d", { x: 500, y: 560 }]]);
    assert.throws(() => linedUp(sizes, "circle"), /as is row, column, block/);
});

test("what lies over what, and a tidy that leaves nothing over anything", () => {
    const boxes = [box("s1", 0, 0), box("s2", 100, 100), box("s3", 2000, 0), box("n1", 2100, 100, 240, 140)];

    assert.deepEqual(overlapsOf(boxes), [["s1", "s2"], ["s3", "n1"]]);

    const at = tidiedBy(boxes, [{ id: "started:s2:s1", kind: "started", from: "s2", to: "s1" }]);

    assert.deepEqual(overlapsOf(boxes.map((each) => ({ ...each, ...at.get(each.id)! }))), []);
});

test("a grid as the server lays it out: the sessions on it, their subagents' cell, notes, and the lines", () => {
    const now = 10_000_000;
    const entries = [entry(1), entry(2, { startedFrom: 1 }), { ...entry(3), kind: "subagent" as const, parent: 1, state: "working", lastActivityAt: now }];
    const layout = layoutOf(entries, { s1: { x: 0, y: 0 }, s2: { x: 600, y: 0 }, n1: { x: 0, y: 800 } }, { now, notes: { n1: { links: [2] } } });

    assert.deepEqual(layout.boxes.map((each) => each.id).sort(), ["c1", "n1", "s1", "s2"]);
    assert.deepEqual(layout.boxes.find((each) => each.id === "n1"), { id: "n1", x: 0, y: 800, w: 240, h: 140 });
    assert.deepEqual(layout.lines.map((line) => line.kind).sort(), ["note", "started", "subagent"]);
    assert.deepEqual(layout.sizeOf("s9"), { w: 400, h: 500 }, "a session not on it yet: an open card");
});

test("what undoes a change puts every card it touched back, on whichever grid it was, and takes off what was on none", () => {
    const all: Spots = { loose: { s1: { x: 0, y: 0 }, s2: { x: 10, y: 10 } }, "project:PP": { s3: { x: 5, y: 5 } } };
    const ops = [
        { place: "loose", put: [{ id: "s1", x: 400, y: 0 }, { id: "s3", x: 900, y: 0 }, { id: "s4", x: 0, y: 600 }], remove: ["s2"] },
    ];
    const after = applyOps(all, ops);

    assert.equal(after["project:PP"]?.s3, undefined, "s3 left the board's grid");
    assert.deepEqual(applyOps(after, inverseOps(all, ops)), all);
    assert.deepEqual(inverseOps(all, [{ place: "loose", put: [{ id: "s1", x: 0, y: 0 }] }]), [], "nothing moved, nothing to undo");
});

test("a session's family: its forks and those it started, its origin and starter, its board's task sessions or main session", () => {
    const board = (role: "lead" | "task") => ({ key: "PP", title: "pi-phone", role });
    const entries = [
        entry(1, { board: board("lead") }),
        entry(2, { forkOf: 1 }),
        entry(3, { startedFrom: 1 }),
        entry(4, { board: board("task") }),
        entry(5, { board: board("task"), state: "archived" }),
        entry(6, { startedFrom: 3 }),
        entry(7),
    ];

    assert.deepEqual(familyOf(entries, 1), [2, 3, 4], "not the archived one, nor one started by another");
    assert.deepEqual(familyOf(entries, 3), [1, 6]);
    assert.deepEqual(familyOf(entries, 4), [1], "a task session's board main session");
    assert.deepEqual(familyOf(entries, 7), []);
    assert.deepEqual(familyOf(entries, 99), []);

    // What it brings to a grid: those on none, and its subagents' cell; one on another grid stays there.
    const now = 10_000_000;
    const withAgent = [...entries, { ...entry(8), kind: "subagent" as const, parent: 1, state: "working", lastActivityAt: now }];
    const all: Spots = { loose: { s1: { x: 0, y: 0 } }, "project:PP": { s4: { x: 0, y: 0 } } };

    assert.deepEqual(familyToBring(withAgent, all, "loose", 1, now), { bring: ["s2", "s3", "c1"], elsewhere: [{ id: "s4", on: "project:PP" }] });
});

test("the changes that put cards by another: clear of every card there, with what undoes them; none by a card not there", () => {
    const now = 10_000_000;
    const entries = [entry(1), entry(2), entry(3, { startedFrom: 1 })];
    const all: Spots = { loose: { s1: { x: 0, y: 0 }, s2: { x: 460, y: 0 } }, "project:PP": { s3: { x: 0, y: 0 } } };
    const { put, ops, undo } = joinOps(entries, all, "loose", "s1", ["s3"], { now });
    const after = applyOps(all, ops);

    assert.equal(put.length, 1);
    assert.deepEqual(overlapsOf(Object.entries(after.loose!).map(([id, spot]) => ({ id, ...spot, w: 400, h: 500 }))), [], "clear of s1 and s2");
    assert.equal(after["project:PP"]?.s3, undefined, "one grid at most");
    assert.deepEqual(applyOps(after, undo), all);
    assert.throws(() => joinOps(entries, all, "loose", "s9", ["s3"], { now }), /s9 is not on loose/);
});
