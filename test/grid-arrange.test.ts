// Where Pi's grid tools put cards (PP-705, `grid/arrange.js`), and what undoes a change (`grid/model.js` inverseOps) and
// a session's family (familyOf), what it brings to a grid and the changes that put cards by another (joinOps, which
// PP-718's auto-join reuses): pure, after Kurowire's place, line_up and tidy.
import assert from "node:assert/strict";
import { test } from "node:test";
import { besideOf, familyToBring, joinOps, layoutOf, linedUp, overlapsOf, ROOM, rootsOf, sectorOfCards, tidiedBy } from "../src/extensions-bundled/grid/arrange.js";
import { applyOps, familyOf, inverseOps, sectorFrames, type Entry, type Line, type Spots } from "../src/extensions-bundled/grid/model.js";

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

type Frame = { x: number; y: number; w: number; h: number };
const line = (from: string, to: string, kind = "route"): Line => ({ id: `${kind}:${from}:${to}`, kind, from, to }) as Line;

test("a tidy goes by the lines that stay, not a message of the last minutes or a note's, and starts from a board's lead (PP-737)", () => {
    const boxes = [box("s1", 0, 0), box("s2", 500, 0), box("s3", 1000, 0), box("s4", 1500, 0)];
    const at = tidiedBy(boxes, [line("s1", "s2", "send"), line("s3", "n1", "note"), line("s3", "s4", "fork")]);

    assert.equal(at.get("s3")!.y, at.get("s4")!.y, "a fork: one group, side by side");
    assert.ok(at.get("s1")!.y > at.get("s3")!.y + 500 && at.get("s2")!.y === at.get("s1")!.y, "a message between two: in the rows below");

    // Two link to s2, one to s5, but s5 leads its board: its group comes first, from it.
    const entries = [entry(5, { board: { key: "PP", title: "PP", role: "lead" } }), entry(2)];
    const roots = rootsOf(entries.map((each) => ({ id: `s${each.id}`, entry: each })));
    const linked = [box("s1", 0, 0), box("s2", 500, 0), box("s3", 1000, 0), box("s5", 1500, 0), box("s6", 2000, 0)];
    const ranked = tidiedBy(linked, [line("s1", "s2", "started"), line("s3", "s2", "started"), line("s6", "s5", "task")], { roots });

    assert.deepEqual([...roots], ["s5"]);
    assert.ok(ranked.get("s5")!.x < ranked.get("s6")!.x && ranked.get("s5")!.y < ranked.get("s2")!.y, "the lead's group first, from it");
});

test("a tidy of two sectors with a line across keeps each sector's cards in its frame, the frames clear of each other (PP-737)", () => {
    // The repro: two sectors of three cards each, one line from one to the other. Before PP-737 a tidy laid the whole grid
    // out at once, and the line pulled s4 into sector a's columns: b's frame grew over a's, s2 and s4 in the other's.
    const sector = (place: string, name: string, members: number[]) => ({ place, name, kind: "core", folder: "/p", members });
    const sectors = { k1: sector("loose", "a", [1, 2, 3]), k2: sector("loose", "b", [4, 5, 6]), k3: sector("elsewhere", "c", [7]) };
    const sectorOf = sectorOfCards(sectors, "loose");
    const boxes = [box("s1", 0, 0), box("s2", 460, 0), box("s3", 920, 0), box("s4", 1800, 0), box("s5", 2260, 0), box("s6", 2720, 0), box("s9", 0, 900), box("c4", 3200, 0, 360, 232)];
    const sizeOf = (id: string) => ({ w: boxes.find((each) => each.id === id)!.w, h: boxes.find((each) => each.id === id)!.h });
    const overlapping = (one: { x: number; y: number; w: number; h: number }, other: { x: number; y: number; w: number; h: number }) =>
        overlapsOf([
            { id: "one", ...one },
            { id: "other", ...other },
        ]).length > 0;
    const framesOf = (spots: Map<string, { x: number; y: number }>) => sectorFrames(sectors, "loose", spots, sizeOf, (session: number) => `s${session}`);
    const check = (spots: Map<string, { x: number; y: number }>) => {
        const frames = framesOf(spots);
        const placed = boxes.map((each) => ({ ...each, ...spots.get(each.id)! }));

        assert.equal(frames.length, 2);
        assert.equal(overlapping(frames[0]!, frames[1]!), false, JSON.stringify(frames));
        assert.deepEqual(overlapsOf(placed), []);

        for (const each of placed) {
            for (const frame of frames) {
                const own = sectorOf.get(each.id) === frame.id;

                if (own && each.id.startsWith("s")) {
                    assert.ok(each.x >= frame.x && each.y >= frame.y && each.x + each.w <= frame.x + frame.w && each.y + each.h <= frame.y + frame.h, `${each.id} in its frame`);
                }

                if (!own) {
                    assert.equal(overlapping(each, frame), false, `${each.id} clear of ${frame.name}'s frame`);
                }
            }
        }
    };

    assert.equal(sectorOf.get("c4"), "k2", "a subagents' cell stands with its session's sector");
    assert.equal(sectorOf.has("s7"), false, "another grid's sector");

    for (const lines of [[line("s3", "s4")], [line("s2", "s1"), line("s3", "s1"), line("s5", "s4"), line("s6", "s4"), line("s3", "s5"), line("c4", "s4", "subagent")]]) {
        const at = tidiedBy(boxes, lines, { sectorOf });
        const [a, b] = framesOf(at) as Frame[] as [Frame, Frame];

        check(at);
        assert.ok(a.x + a.w < b.x, "the sectors side by side as they stood");
        const s9 = at.get("s9")!;

        assert.ok(s9.x > b.x + b.w || s9.y > Math.max(a.y + a.h, b.y + b.h), `what is in no sector after them, in rows as wide as the grid was: ${JSON.stringify(s9)}`);

        // A second tidy leaves them where they are.
        const again = tidiedBy(boxes.map((each) => ({ ...each, ...at.get(each.id)! })), lines, { sectorOf });

        assert.deepEqual([...again], [...at]);
    }

    // A grid as narrow as a column: the blocks in rows as wide as it was, one under the other.
    const narrow = tidiedBy(
        boxes.map((each, index) => ({ ...each, x: 0, y: index * 600 })),
        [],
        { sectorOf },
    );
    const [p, q] = framesOf(narrow) as Frame[] as [Frame, Frame];

    check(narrow);
    assert.ok(q.y >= p.y + p.h && narrow.get("s9")!.y >= q.y + q.h, `one under the other: ${JSON.stringify([p, q])}`);
    assert.deepEqual([...tidiedBy(boxes, [], {})], [...tidiedBy(boxes, [], { sectorOf: new Map() })], "no sector: the whole grid at once");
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

test("sessions a card starts join three to its right, three to its left; made the main card, it puts the one it now reaches over by it again (PP-737)", () => {
    let entries = [entry(1)];
    let all: Spots = { loose: { s1: { x: 1200, y: 1400 } } };

    for (const id of [2, 3, 4, 5, 6, 7]) {
        entries = [...entries, entry(id, { startedFrom: 1 })];

        const joined = joinOps(entries, all, "loose", "s1", [`s${id}`], { now: 0 });

        // With the second it starts it is the main card (two hang from it), 600 by 750: the first stood where it reaches.
        assert.deepEqual(joined.moved.map((each) => each.id), id === 3 ? ["s2"] : []);
        assert.deepEqual(applyOps(applyOps(all, joined.ops), joined.undo), all, "Undo puts the moved one back too");
        all = applyOps(all, joined.ops);
    }

    const laid = layoutOf(entries, all.loose, { now: 0 });
    const at = (id: string) => all.loose![id]!;
    const top = 1400 + 120;

    assert.equal(laid.hub, "s1");
    assert.deepEqual(["s2", "s3", "s4"].map(at), [{ x: 1900, y: top }, { x: 1900, y: top + 560 }, { x: 1900, y: top - 560 }], "right: level, below, above");
    assert.deepEqual(["s5", "s6", "s7"].map(at), [{ x: 700, y: top }, { x: 700, y: top + 560 }, { x: 700, y: top - 560 }], "then left");
    assert.deepEqual(overlapsOf(laid.boxes), []);
});
