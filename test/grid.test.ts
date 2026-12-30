// The Grid's pure parts (PP-701, a drop-in that comes with pi-phone): the camera, placement and lines' routes
// (`grid/geometry.js`), what moves on the app's clock (`grid/motion.js`), and what fingers and a mouse do
// (`grid/gestures.js`), and who watches it (`grid/watches.js`). Its model (moods, cards, lines, changes) is `test/grid-model.test.ts`.
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error: a browser module, without types.
import { allWithin, alongOf, CARD, cellSize, CELL_ROWS, SMALL, centredOn, clampZoom, edgeToward, elbowBetween, fitted, flightAt, lineBetween, onUnit, overlapping, pannedBy, pathOf, placeCards, snapped, spotNear, tidied, toGrid, toView, ZOOM_MAX, ZOOM_MIN, zoomedTo } from "../src/extensions-bundled/grid/geometry.js";
// @ts-expect-error: a browser module, without types.
import { blinks, flows, hops, LINE_SPEED, MOVERS, reads } from "../src/extensions-bundled/grid/motion.js";
// @ts-expect-error: a browser module, without types.
import { createGestures, LONG_PRESS_MS, SLOP } from "../src/extensions-bundled/grid/gestures.js";
import { createWatches, LEASE_MS, PING_MS } from "../src/extensions-bundled/grid/watches.js";

type Point = { x: number; y: number };
type Camera = Point & { zoom: number };
type Box = Point & { w: number; h: number };
type Action = { kind: string; card?: string | null; dx?: number; dy?: number; factor?: number; at?: Point };

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

test("a zoom keeps the grid point under the fingers where it is, and stays within its bounds", () => {
    const camera: Camera = { x: 100, y: 50, zoom: 1 };
    const at = { x: 200, y: 120 };
    const under = toGrid(camera, at);
    const zoomed: Camera = zoomedTo(camera, 1.7, at);

    assert.equal(zoomed.zoom, 1.7);
    assert.ok(near(toGrid(zoomed, at).x, under.x) && near(toGrid(zoomed, at).y, under.y));
    assert.deepEqual(toView(zoomed, under), { x: at.x, y: at.y });
    assert.equal(zoomedTo(camera, 50, at).zoom, ZOOM_MAX);
    assert.equal(zoomedTo(camera, 0.001, at).zoom, ZOOM_MIN);
    assert.equal(clampZoom(1), 1);
});

test("a pan moves what was under the finger with it, at any zoom", () => {
    const camera: Camera = { x: 10, y: 20, zoom: 0.5 };
    const grabbed = toGrid(camera, { x: 40, y: 40 });
    const panned: Camera = pannedBy(camera, 30, -10);

    assert.deepEqual(toView(panned, grabbed), { x: 70, y: 30 });
});

test("fit shows every card, never closer than 1, centred", () => {
    const boxes: Box[] = [
        { x: 0, y: 0, w: 240, h: 120 },
        { x: 1000, y: 600, w: 240, h: 120 },
    ];
    const size = { width: 390, height: 700 };
    const camera: Camera = fitted(boxes, size, 24, 1);

    for (const box of boxes) {
        const a = toView(camera, box);
        const b = toView(camera, { x: box.x + box.w, y: box.y + box.h });

        assert.ok(a.x >= 23.9 && a.y >= 0 && b.x <= size.width - 23.9 && b.y <= size.height, JSON.stringify({ a, b }));
    }

    assert.equal(fitted([{ x: 0, y: 0, w: 240, h: 120 }], size, 24, 1).zoom, 1);
});

test("lines run from edge to edge, and none between cards that overlap", () => {
    const a = { x: 0, y: 0, w: 240, h: 120 };
    const b = { x: 400, y: 0, w: 240, h: 120 };

    assert.deepEqual(lineBetween(a, b), { from: { x: 240, y: 60 }, to: { x: 400, y: 60 } });
    assert.deepEqual(edgeToward(a, { x: 120, y: 500 }), { x: 120, y: 120 });
    assert.equal(lineBetween(a, { x: 100, y: 50, w: 240, h: 120 }), undefined);
});

test("lines run at right angles out of the sides that face each other, and across at the middle of the gap", () => {
    const a = { x: 0, y: 0, w: 240, h: 140 };

    assert.deepEqual(elbowBetween(a, { x: 300, y: 0, w: 240, h: 140 }), [
        { x: 240, y: 70 },
        { x: 300, y: 70 },
    ]);
    assert.deepEqual(elbowBetween(a, { x: 340, y: 200, w: 240, h: 140 }), [
        { x: 240, y: 70 },
        { x: 290, y: 70 },
        { x: 290, y: 270 },
        { x: 340, y: 270 },
    ]);
    assert.deepEqual(elbowBetween(a, { x: -300, y: 0, w: 240, h: 140 })?.[0], { x: 0, y: 70 }, "to the left: out of the left side");
    assert.deepEqual(elbowBetween(a, { x: 40, y: 400, w: 240, h: 140 }), [
        { x: 120, y: 140 },
        { x: 120, y: 270 },
        { x: 160, y: 270 },
        { x: 160, y: 400 },
    ]);
    assert.equal(elbowBetween(a, { x: 100, y: 100, w: 240, h: 140 }), undefined);
    assert.equal(pathOf([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }]), "M0 0 L10 0 L10 5");
    assert.deepEqual(
        alongOf([{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }]).map((point: { offset: number }) => point.offset),
        [0, 0.75, 1],
    );
});

test("a line turns where it passes no other card: in the gap beside an end, or around through the gap between rows", () => {
    const box = (x: number, y: number) => ({ x, y, w: 240, h: 140 });
    // Release notes (lower right) to its starter (upper left), past four cards between and around them.
    const route = elbowBetween(box(1300, 568), box(700, 368), [box(1000, 368), box(1000, 568), box(700, 568), box(1300, 368), box(1000, 188)]);

    assert.deepEqual(route, [
        { x: 1300, y: 638 },
        { x: 1280, y: 638 },
        { x: 1280, y: 538 },
        { x: 960, y: 538 },
        { x: 960, y: 438 },
        { x: 940, y: 438 },
    ]);
    // With nothing between, the plain turn at the middle of the gap.
    assert.deepEqual(elbowBetween(box(0, 0), box(340, 200), []).length, 4);
});

test("a kept view stays only while every card is in it", () => {
    const view = { x: 0, y: 0, w: 600, h: 400 };

    assert.equal(allWithin([{ x: 10, y: 10, w: 240, h: 140 }], view), true);
    assert.equal(allWithin([{ x: 10, y: 10, w: 240, h: 140 }, { x: 500, y: 300, w: 240, h: 140 }], view), false);
});

test("new cards stand by the card they hang from, on the grid's lines, never on another card; kept ones stay", () => {
    const cards = [{ id: "s1" }, { id: "s2", parent: "s1" }, { id: "s3", parent: "s1" }, { id: "a9", parent: "s2" }, { id: "s4" }];
    const { at, placedNow } = placeCards(cards, { s1: { x: 400, y: 200 } }, (card: { parent?: string }) => card.parent);

    assert.deepEqual(at.get("s1"), { x: 400, y: 200 });
    assert.deepEqual(placedNow, ["s2", "s3", "a9", "s4"]);

    const boxes: Box[] = [...at.values()].map((spot: Point) => ({ ...spot, w: CARD.w, h: CARD.h }));

    for (const [i, box] of boxes.entries()) {
        assert.equal(box.x, onUnit(box.x));
        assert.equal(box.y, onUnit(box.y));

        for (const other of boxes.slice(i + 1)) {
            assert.equal(overlapping(box, other), false, JSON.stringify([box, other]));
        }
    }

    // Children to the right of their parent, the first level with it.
    assert.ok(at.get("s2").x > 400 && at.get("s2").y === 200);
    assert.ok(at.get("s3").x > 400);
    assert.ok(at.get("a9").x > at.get("s2").x);

    // A spot near a card is free of every card there.
    const taken = [{ x: 0, y: 0, w: 240, h: 120 }, { x: 300, y: 0, w: 240, h: 120 }];
    const spot: Point = spotNear({ x: 0, y: 0 }, taken);

    assert.ok(taken.every((box) => !overlapping({ ...spot, w: 240, h: 120 }, box)));
});

test("a card dragged near another aligns with its edge or middle, else with the grid's lines, and says where", () => {
    const other = { x: 300, y: 100, w: 240, h: 140 };
    const near = snapped({ x: 3, y: 104, w: 240, h: 140 }, [other], 8);

    assert.deepEqual([near.dx, near.dy], [-3, -4]);
    assert.deepEqual(near.guides.map((guide: { axis: string; at: number }) => [guide.axis, guide.at]), [["y", 100]]);
    assert.deepEqual(snapped({ x: 13, y: 507, w: 240, h: 140 }, [other], 8), { dx: 7, dy: -7, guides: [] }, "far from others: on the grid's lines");
});

test("a tidy puts what hangs together in columns from the most linked, the rest in rows below, none on another", () => {
    const boxes = ["s1", "s2", "s3", "a4", "s9"].map((id, index) => ({ id, x: index * 37, y: index * 53, w: 240, h: 140 }));
    const at = tidied(boxes, [
        { a: "s2", b: "s1" },
        { a: "s3", b: "s1" },
        { a: "a4", b: "s2" },
    ]);

    assert.equal(at.get("s1").x, 0, "the most linked starts the first column");
    assert.ok(at.get("s2").x > at.get("s1").x && at.get("s2").x === at.get("s3").x, "one link away: the next column");
    assert.ok(at.get("a4").x > at.get("s2").x);
    assert.ok(at.get("s9").y > Math.max(at.get("s1").y, at.get("s2").y, at.get("s3").y, at.get("a4").y), "what no link joins goes below");

    const placed = [...at.entries()].map(([id, spot]: [string, Point]) => ({ id, ...spot, w: 240, h: 140 }));

    for (const [i, box] of placed.entries()) {
        for (const other of placed.slice(i + 1)) {
            assert.equal(overlapping(box, other), false, JSON.stringify([box, other]));
        }
    }
});

test("a tidy puts the grid's main card in the middle, what hangs from it in columns either side, the rest below (PP-719)", () => {
    const boxes = [
        { id: "s1", x: 900, y: 900, w: 600, h: 750 },
        ...["s2", "s3", "s4", "s5", "s6", "s9"].map((id, index) => ({ id, x: index * 450, y: index * 10, w: 400, h: 500 })),
    ];
    const at = tidied(boxes, ["s2", "s3", "s4", "s5"].map((a) => ({ a, b: "s1" })).concat([{ a: "s6", b: "s2" }]), undefined, "s1");
    const [hub, s2, s3, s4, s5, s6] = ["s1", "s2", "s3", "s4", "s5", "s6"].map((id) => at.get(id));

    assert.ok(s2.x > hub.x && s4.x > hub.x, "right of it, by turns");
    assert.ok(s3.x < hub.x && s5.x < hub.x, "left of it, by turns");
    assert.ok(s6.x > s2.x, "what hangs from one on its right, farther right");
    assert.equal(s3.x + 400 + 100, hub.x, "the left column stands by its right edge, a gap from it");
    assert.ok(Math.abs(s2.y + (s4.y + 500 - s2.y) / 2 - (hub.y + 375)) <= 20, "each column centred on its middle");
    assert.ok(at.get("s9").y > Math.max(...[hub, s2, s3, s4, s5, s6].map((spot) => spot.y)) + 500, "what no line joins goes below");

    const placed = [...at.entries()].map(([id, spot]: [string, Point]) => ({ id, ...spot, w: id === "s1" ? 600 : 400, h: id === "s1" ? 750 : 500 }));

    for (const [i, box] of placed.entries()) {
        for (const other of placed.slice(i + 1)) {
            assert.equal(overlapping(box, other), false, JSON.stringify([box, other]));
        }
    }
});

test("while cards are picked, a drag from the empty grid draws a box; a second finger pinches instead; on a card it pans (PP-719)", () => {
    assert.deepEqual(
        drive([
            ["down", { id: 1, x: 10, y: 10, t: 0, box: true }],
            ["move", { id: 1, x: 40, y: 30, t: 5 }],
            ["move", { id: 1, x: 90, y: 60, t: 900 }],
            ["up", { id: 1, x: 90, y: 60, t: 920 }],
        ]),
        [
            { kind: "box", x0: 10, y0: 10, x: 40, y: 30 },
            { kind: "box", x0: 10, y0: 10, x: 90, y: 60 },
            { kind: "boxed", x0: 10, y0: 10, x: 90, y: 60 },
        ],
    );
    assert.deepEqual(drive([["down", { id: 1, x: 10, y: 10, t: 0, card: "s1", box: true }], ["move", { id: 1, x: 60, y: 10, t: 5 }]]), [{ kind: "pan", dx: 50, dy: 0 }], "from a card it pans");

    const held = createGestures();

    held.down({ id: 1, x: 10, y: 10, t: 0, box: true });
    assert.equal(held.due(), null, "a finger held still asks for nothing while it would draw a box");
    held.move({ id: 1, x: 60, y: 10, t: 5 });
    assert.deepEqual(held.down({ id: 2, x: 200, y: 10, t: 10 }), [{ kind: "unbox" }]);
    assert.equal(held.mode, "pinch");
});

test("a flight to a card starts where the view is and ends on it, zooming by ratios", () => {
    const size = { width: 400, height: 800 };
    const from = { x: 0, y: 0, zoom: 0.5 };
    const to = centredOn({ x: 1000, y: 1000, w: 240, h: 140 }, size, 2);

    assert.deepEqual(flightAt(from, to, 0, size), from);
    assert.deepEqual(flightAt(from, to, 1, size), to);
    assert.ok(near(flightAt(from, to, 0.5, size).zoom, 1), "halfway is the middle ratio");
});

test("Kuro's motions on the clock: it reads, blinks once in a while, hops while it calls; a line with work flows slowly", () => {
    assert.equal(reads(0)["--grid-eyes-x"], "-4");
    assert.equal(reads(2.6 * 0.78)["--grid-eyes-x"], "5");
    assert.equal(blinks(1)["--grid-eyes-y"], "1", "open most of the time");
    assert.equal(blinks(6 * 0.975)["--grid-eyes-y"], "0.1", "shut for a moment");
    assert.equal(hops(2.4 * 0.12)["--grid-hop"], "-14");
    assert.equal(hops(2.4 * 0.7)["--grid-hop"], "0");
    assert.equal(flows(0.5)["--grid-flow"], String(0.5 * LINE_SPEED));
    assert.deepEqual(
        MOVERS.map((kind: { name: string }) => kind.name),
        ["grid-reads", "grid-blinks", "grid-hops", "grid-flows"],
        "a face that is ready or asleep stands still: a grid at rest keeps the clock quiet",
    );
});

/** Runs a script of pointer steps through a tracker; answers every action, in order. */
function drive(steps: [string, Record<string, unknown>][], options?: Record<string, number>): Action[] {
    const gestures = createGestures(options);
    const out: Action[] = [];

    for (const [step, args] of steps) {
        out.push(...(gestures[step](args) as Action[]));
    }

    return out;
}

test("one finger pans, from anywhere, once past the slop; a tap without a move opens the card", () => {
    assert.deepEqual(
        drive([
            ["down", { id: 1, x: 100, y: 100, t: 0, card: "s1" }],
            ["move", { id: 1, x: 104, y: 100, t: 10 }],
            ["move", { id: 1, x: 100 + SLOP + 2, y: 100, t: 20 }],
            ["move", { id: 1, x: 130, y: 90, t: 30 }],
            ["up", { id: 1, x: 130, y: 90, t: 40 }],
        ]),
        [
            { kind: "pan", dx: SLOP + 2, dy: 0 },
            { kind: "pan", dx: 30 - (SLOP + 2), dy: -10 },
        ],
    );
    assert.deepEqual(
        drive([
            ["down", { id: 1, x: 100, y: 100, t: 0, card: "s1" }],
            ["move", { id: 1, x: 103, y: 102, t: 10 }],
            ["up", { id: 1, x: 103, y: 102, t: 50 }],
        ]),
        [{ kind: "tap", card: "s1" }],
    );
});

test("a finger held still on a card lifts it, then drags it; letting go drops it", () => {
    const gestures = createGestures();

    gestures.down({ id: 1, x: 50, y: 50, t: 1000, card: "s2" });
    assert.equal(gestures.due(), 1000 + LONG_PRESS_MS);
    assert.deepEqual(gestures.tick(1000 + LONG_PRESS_MS - 1), []);
    assert.deepEqual(gestures.tick(1000 + LONG_PRESS_MS), [{ kind: "lift", card: "s2" }]);
    assert.equal(gestures.due(), null);
    assert.deepEqual(gestures.move({ id: 1, x: 80, y: 70, t: 1500 }), [{ kind: "drag", card: "s2", dx: 30, dy: 20 }]);
    assert.deepEqual(gestures.up({ id: 1, x: 80, y: 70, t: 1600 }), [{ kind: "drop", card: "s2" }]);
    assert.equal(gestures.mode, "idle");

    // On the background, holding still asks what to make there (PP-702), and then nothing more: no tap, no pan.
    const background = createGestures();

    background.down({ id: 1, x: 50, y: 50, t: 0, card: null });
    assert.equal(background.due(), LONG_PRESS_MS);
    assert.deepEqual(background.tick(LONG_PRESS_MS), [{ kind: "hold", at: { x: 50, y: 50 } }]);
    assert.equal(background.due(), null);
    assert.deepEqual(background.move({ id: 1, x: 90, y: 90, t: 600 }), []);
    assert.deepEqual(background.up({ id: 1, x: 90, y: 90, t: 700 }), []);
    assert.equal(background.mode, "idle");

    // A mouse holds nothing: its right button asks instead.
    const mouse = createGestures();

    mouse.down({ id: 1, x: 50, y: 50, t: 0, card: null, mouse: true });
    assert.equal(mouse.due(), null);
});

test("two fingers pinch about their middle and pan with it; a second finger puts a lifted card back; the finger left pans on", () => {
    const gestures = createGestures();

    gestures.down({ id: 1, x: 100, y: 100, t: 0, card: "s1" });
    gestures.tick(LONG_PRESS_MS);
    assert.deepEqual(gestures.down({ id: 2, x: 200, y: 100, t: 500 }), [{ kind: "unlift", card: "s1" }]);
    assert.equal(gestures.mode, "pinch");

    const pinch = gestures.move({ id: 2, x: 300, y: 100, t: 510 }) as Action[];

    assert.deepEqual(pinch[0], { kind: "pan", dx: 50, dy: 0 });
    assert.equal(pinch[1]!.kind, "zoom");
    assert.ok(near(pinch[1]!.factor!, 2));
    assert.deepEqual(pinch[1]!.at, { x: 200, y: 100 });

    assert.deepEqual(gestures.up({ id: 1, x: 100, y: 100, t: 600 }), []);
    assert.equal(gestures.mode, "panning");
    assert.deepEqual(gestures.move({ id: 2, x: 310, y: 105, t: 610 }), [{ kind: "pan", dx: 10, dy: 5 }]);
    assert.deepEqual(gestures.up({ id: 2, x: 310, y: 105, t: 620 }), [], "the end of a pinch never taps");
});

test("a mouse drags a card at once and pans from the background; a cancelled pointer puts the card back", () => {
    assert.deepEqual(
        drive([
            ["down", { id: 1, x: 10, y: 10, t: 0, card: "a5", mouse: true }],
            ["move", { id: 1, x: 30, y: 10, t: 5 }],
            ["move", { id: 1, x: 40, y: 15, t: 10 }],
            ["up", { id: 1, x: 40, y: 15, t: 20 }],
        ]),
        [
            { kind: "lift", card: "a5" },
            { kind: "drag", card: "a5", dx: 20, dy: 0 },
            { kind: "drag", card: "a5", dx: 30, dy: 5 },
            { kind: "drop", card: "a5" },
        ],
    );
    assert.deepEqual(
        drive([
            ["down", { id: 1, x: 10, y: 10, t: 0, card: null, mouse: true }],
            ["move", { id: 1, x: 30, y: 10, t: 5 }],
            ["up", { id: 1, x: 30, y: 10, t: 10 }],
        ]),
        [{ kind: "pan", dx: 20, dy: 0 }],
    );
    assert.deepEqual(
        drive([
            ["down", { id: 1, x: 10, y: 10, t: 0, card: "s1", mouse: true }],
            ["move", { id: 1, x: 40, y: 10, t: 5 }],
            ["cancel", { id: 1 }],
        ]).map((action) => action.kind),
        ["lift", "drag", "unlift"],
    );
});

test("a finger in a card's conversation scrolls it up and down and flings it, pans sideways, and holds nothing (PP-712)", () => {
    const scrolled = drive([
        ["down", { id: 1, x: 100, y: 200, t: 0, card: "s1", scroll: true }],
        ["move", { id: 1, x: 101, y: 200 - SLOP - 2, t: 16 }],
        ["move", { id: 1, x: 101, y: 150, t: 32 }],
        ["up", { id: 1, x: 101, y: 150, t: 40 }],
    ]);

    assert.deepEqual(scrolled.slice(0, 2), [
        { kind: "scroll", card: "s1", dy: -SLOP - 2 },
        { kind: "scroll", card: "s1", dy: 150 - (200 - SLOP - 2) },
    ]);
    assert.equal(scrolled[2]!.kind, "fling");
    assert.ok((scrolled[2] as unknown as { v: number }).v < 0, "it goes on the way the finger went");
    assert.deepEqual(
        drive([
            ["down", { id: 1, x: 100, y: 200, t: 0, card: "s1", scroll: true }],
            ["move", { id: 1, x: 140, y: 205, t: 16 }],
        ]),
        [{ kind: "pan", dx: 40, dy: 5 }],
        "sideways, it pans the grid",
    );

    const still = createGestures();

    still.down({ id: 1, x: 100, y: 200, t: 0, card: "s1", scroll: true });
    assert.equal(still.due(), null, "a finger held in a conversation lifts nothing");
    assert.deepEqual(still.up({ id: 1, x: 100, y: 200, t: 900 }), [{ kind: "tap", card: "s1" }]);
});

test("from a card's dot a drag draws a line to where it is let go; a tap on a dot starts one; a second finger drops it (PP-712)", () => {
    assert.deepEqual(
        drive([
            ["down", { id: 1, x: 10, y: 10, t: 0, card: "s1", port: "right" }],
            ["move", { id: 1, x: 40, y: 10, t: 5 }],
            ["move", { id: 1, x: 90, y: 60, t: 10 }],
            ["up", { id: 1, x: 90, y: 60, t: 20 }],
        ]),
        [
            { kind: "link", card: "s1", side: "right", x: 40, y: 10 },
            { kind: "link", card: "s1", side: "right", x: 90, y: 60 },
            { kind: "linked", card: "s1", side: "right", x: 90, y: 60 },
        ],
    );
    assert.deepEqual(
        drive([
            ["down", { id: 1, x: 10, y: 10, t: 0, card: "s1", port: "top" }],
            ["up", { id: 1, x: 11, y: 10, t: 900 }],
        ]),
        [{ kind: "tap", card: "s1", port: "top" }],
        "a dot held holds nothing; let go, it taps",
    );

    const two = createGestures();

    two.down({ id: 1, x: 10, y: 10, t: 0, card: "s1", port: "left" });
    two.move({ id: 1, x: 60, y: 10, t: 5 });
    assert.deepEqual(two.down({ id: 2, x: 200, y: 10, t: 10 }), [{ kind: "unlink", card: "s1" }]);
    assert.equal(two.mode, "pinch");
});

test("a small card or a cell placed by a large one stands clear of it (PP-712)", () => {
    const cards = [{ id: "s1" }, { id: "c1", parent: "s1" }, { id: "s2", parent: "s1" }];
    const sizes: Record<string, { w: number; h: number }> = { s1: CARD, c1: { w: 360, h: 212 }, s2: SMALL };
    const { at } = placeCards(cards, { s1: { x: 0, y: 0 } }, (card: { parent?: string }) => card.parent, (card: { id: string }) => sizes[card.id]);
    const boxes: Box[] = [...at.entries()].map(([id, spot]: [string, Point]) => ({ ...spot, ...sizes[id]! }));

    for (const [i, box] of boxes.entries()) {
        for (const other of boxes.slice(i + 1)) {
            assert.equal(overlapping(box, other), false, JSON.stringify([box, other]));
        }
    }

    assert.deepEqual(at.get("c1"), { x: CARD.w + 60, y: 0 }, "the cell to the right of its session, level with it");
    assert.equal(cellSize(2).h, cellSize(0).h + 104, "a row each");
    assert.equal(cellSize(40).h, cellSize(CELL_ROWS).h + 24, "the rest counted on one line");
});

test("the server hears a person's sessions only while a tab of theirs shows the Grid (PP-711)", () => {
    const timers = new Map<number, { run: () => void; at: number }>();
    let clock = 0;
    let next = 0;
    const fake = {
        set: (run: () => void, ms: number) => (timers.set(++next, { run, at: clock + ms }), next),
        clear: (handle: number) => void timers.delete(handle),
    };
    const pass = (ms: number) => {
        clock += ms;

        for (const [handle, timer] of [...timers].filter(([, each]) => each.at <= clock)) {
            timers.delete(handle);
            timer.run();
        }
    };
    let started = 0;
    let stopped = 0;
    const watches = createWatches(() => (started++, [() => stopped++, () => stopped++]), fake);

    assert.deepEqual(watches.watch("ann", "tab-one"), { fresh: true });
    assert.deepEqual(watches.watch("ann", "tab-two"), { fresh: true }, "another tab: it reads its own view");
    assert.equal(started, 1, "one person's listeners start once, however many tabs");
    watches.unwatch("ann", "tab-one");
    assert.equal(stopped, 0, "another tab still shows it");

    // An open page says so every PING_MS: kept. Its last word too long ago: let go, and its listeners stop.
    for (let n = 0; n < 5; n++) {
        pass(PING_MS);
        assert.deepEqual(watches.watch("ann", "tab-two"), { fresh: false });
    }

    assert.equal(stopped, 0);
    pass(LEASE_MS);
    assert.equal(stopped, 2, "a tab that went without a word is let go");
    assert.equal(watches.watching("ann"), false);
    assert.equal(timers.size, 0);

    // It comes back (awake again): fresh, so the page reads its view again.
    assert.deepEqual(watches.watch("ann", "tab-two"), { fresh: true });
    assert.equal(started, 2);
    watches.unwatch("ann", "tab-two");
    assert.equal(stopped, 4, "the last tab to close stops them");
    assert.equal(timers.size, 0);
    watches.unwatch("ann", "tab-two");
    assert.equal(stopped, 4, "a second unwatch does nothing");

    watches.watch("ann", "tab-one");
    watches.watch("bob", "tab-three");
    watches.close();
    assert.equal(stopped, 8, "everything stops as the drop-in goes");
    assert.equal(timers.size, 0);
});
