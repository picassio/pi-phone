// The Grid's pure parts (PP-701, a drop-in that comes with pi-phone): the camera and placement (`grid/geometry.js`),
// the lines' routes (`grid/routing.js`, PP-736), what moves on the app's clock (`grid/motion.js`), and what fingers and a mouse do
// (`grid/gestures.js`). Its model (moods, cards, lines, changes) is `test/grid-model.test.ts`; who has its page open,
// `test/references.test.ts` (PP-732: `web.follow` took the place of its lease).
import assert from "node:assert/strict";
import { test } from "node:test";
// @ts-expect-error: a browser module, without types.
import { allWithin, alongOf, CARD, cellSize, CELL_ROWS, SMALL, centredOn, clampZoom, edgeToward, fitted, flightAt, lineBetween, onUnit, overlapping, pannedBy, pathOf, placeCards, snapped, spotNear, tidied, toGrid, toView, ZOOM_MAX, ZOOM_MIN, zoomedTo } from "../src/extensions-bundled/grid/geometry.js";
// @ts-expect-error: a browser module, without types.
import { crosses, elbow, facing, MARGIN, portsOf, rounded, routed, Router } from "../src/extensions-bundled/grid/routing.js";
// @ts-expect-error: a browser module, without types.
import { blinks, breathes, flows, hops, MOVERS, reads, turns } from "../src/extensions-bundled/grid/motion.js";
// @ts-expect-error: a browser module, without types.
import { createGestures, LONG_PRESS_MS, SLOP } from "../src/extensions-bundled/grid/gestures.js";
// @ts-expect-error: a browser module, without types.
import { orderOf, placeIn } from "../src/extensions-bundled/grid/inside.js";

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

/** A card of the grid (PP-712's open size) at `x`, `y`. */
const cardAt = (id: string, x: number, y: number) => ({ id, x, y, w: 400, h: 500 });
/** Whether two runs at right angles meet (touching at an end counts). */
const meet = (a: Point, b: Point, c: Point, d: Point) =>
    Math.max(a.x, b.x) >= Math.min(c.x, d.x) && Math.max(c.x, d.x) >= Math.min(a.x, b.x) && Math.max(a.y, b.y) >= Math.min(c.y, d.y) && Math.max(c.y, d.y) >= Math.min(a.y, b.y);
const runsOf = (points: Point[]) => points.slice(1).map((to, index) => [points[index]!, to] as const);
/**
 * PP-736's test layout: a lead with three cards to its right (one line each out of its right side), and further down a
 * line between two cards with a third standing between them, which it must go around.
 */
const bundle = () => [cardAt("lead", 0, 0), cardAt("up", 700, -600), cardAt("level", 700, 0), cardAt("down", 700, 600), cardAt("from", 0, 3000), cardAt("wall", 700, 3000), cardAt("to", 1400, 3000)];
const bundleWires = [
    { key: "up", a: "lead", b: "up" },
    { key: "level", a: "lead", b: "level" },
    { key: "down", a: "lead", b: "down" },
    { key: "around", a: "from", b: "to" },
];

test("lines leave by the sides that face each other, at right angles, out a margin before they turn, their corners rounded (PP-736)", () => {
    const [a, b] = [{ x: 0, y: 0, w: 240, h: 140 }, { x: 300, y: 0, w: 240, h: 140 }];

    assert.deepEqual(facing(a, b), ["right", "left"]);
    assert.deepEqual(facing(a, { x: -300, y: 0, w: 240, h: 140 }), ["left", "right"]);
    assert.deepEqual(facing(a, { x: 40, y: 400, w: 240, h: 140 }), ["bottom", "top"], "one above the other: down and in from the top");
    assert.deepEqual(elbow({ side: "right", at: { x: 240, y: 70 } }, { side: "left", at: { x: 340, y: 270 } }), [
        { x: 240, y: 70 },
        { x: 290, y: 70 },
        { x: 290, y: 270 },
        { x: 340, y: 270 },
    ]);
    assert.deepEqual(elbow({ side: "right", at: { x: 240, y: 70 } }, { side: "left", at: { x: 300, y: 70 } }), [
        { x: 240, y: 70 },
        { x: 300, y: 70 },
    ], "in line: one straight run");
    // Each corner a quadratic curve of radius 10, less where a run is short (half of it).
    assert.equal(rounded([{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }]), "M0 0 L25 0 Q30 0 30 5 L30 10");
    assert.equal(rounded([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]), "M0 0 L90 0 Q100 0 100 10 L100 100");
    assert.equal(pathOf([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 5 }]), "M0 0 L10 0 L10 5");
    assert.deepEqual(
        alongOf([{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 10 }]).map((point: { offset: number }) => point.offset),
        [0, 0.75, 1],
    );
    // No line between cards that overlap.
    assert.equal(routed([cardAt("a", 0, 0), cardAt("b", 100, 100)], [{ key: "ab", a: "a", b: "b" }]).size, 0);
});

test("three lines out of one side are a bundle: side by side, 28 apart around its middle, in the order of their other ends, never crossing; a line goes around a card in its way (PP-736)", () => {
    const cards = bundle();
    const routes = routed(cards, bundleWires);
    const [up, level, down, around] = ["up", "level", "down", "around"].map((key) => routes.get(key)!.points as Point[]) as [Point[], Point[], Point[], Point[]];

    assert.deepEqual([up, level, down].map((points) => points[0]), [
        { x: 400, y: 222 },
        { x: 400, y: 250 },
        { x: 400, y: 278 },
    ], "out of the lead's right side, the topmost to the card on top");

    for (const points of [up, level, down]) {
        assert.deepEqual(points[1], { x: points[1]!.x, y: points[0]!.y }, "each leaves level, side by side");
        assert.ok(points[1]!.x >= 400 + MARGIN, "a margin out before it turns");
    }

    // None of the three meets another.
    for (const [a, b] of [[up, level], [up, down], [level, down]] as const) {
        assert.ok(runsOf(a).every(([p, q]) => runsOf(b).every(([r, s]) => !meet(p, q, r, s))), `${JSON.stringify(a)} meets ${JSON.stringify(b)}`);
    }

    // No line goes through a card, the one with a card in its way neither: it goes around it, its corners rounded.
    assert.ok(crosses(elbow(...portsOf(new Map(cards.map((card) => [card.id, card])), bundleWires).get("around")!), cards), "the direct elbow would go through the card between");

    for (const [key, route] of routes) {
        assert.equal(crosses(route.points, cards), false, `${key} goes through a card: ${JSON.stringify(route.points)}`);
        assert.ok(runsOf(route.points).every(([p, q]) => p.x === q.x || p.y === q.y), `${key} at right angles`);
    }

    assert.ok(around.length >= 4 && around.length <= 6, `around the card with few turns: ${JSON.stringify(around)}`);
    assert.match(routes.get("around")!.path, /^M400 3250 L[^Q]+Q/, "its corners rounded");
    assert.ok(routes.get("up")!.path.includes("Q"), "the bundle's corners too");
});

test("routes are kept: drawn again, none is worked out; a card moved works out its lines and those near it only; while it is dragged, its lines go straight and nothing is searched (PP-736)", () => {
    const counts: Record<string, number> = {};
    const router = new Router((name: string, n = 1) => {
        counts[name] = (counts[name] ?? 0) + n;
    });
    const since = (fn: () => void) => {
        const before = { ...counts };

        fn();

        return Object.fromEntries(Object.keys(counts).flatMap((name) => (counts[name] === (before[name] ?? 0) ? [] : [[name, counts[name]! - (before[name] ?? 0)]])));
    };
    const cards = bundle();
    const first = router.routes(cards, bundleWires);

    assert.deepEqual(counts, { route: 4, "route.search": 1, "route.kept": 0 }, "each worked out once, one searched around a card");
    assert.deepEqual(since(() => router.routes(bundle(), bundleWires)), { "route.kept": 4 }, "drawn again with nothing moved: all kept");

    // The card in the way moves down: only the line it stood in the way of is worked out again.
    const moved = bundle().map((card) => (card.id === "wall" ? { ...card, y: 3700 } : card));
    let after = new Map();

    assert.deepEqual(since(() => (after = router.routes(moved, bundleWires))), { route: 1, "route.kept": 3 });
    assert.notDeepEqual(after.get("around").points, first.get("around").points, "straight now");
    assert.equal(after.get("up"), first.get("up"), "the bundle as it was");

    // A card dragged: each frame its lines take the direct elbow, the others stay, and nothing is searched or worked out.
    for (const y of [-700, -800, -900]) {
        const frame = moved.map((card) => (card.id === "up" ? { ...card, y } : card));
        let drawn = new Map();

        assert.deepEqual(since(() => (drawn = router.routes(frame, bundleWires, new Set(["up"])))), { "route.straight": 1 }, `a drag frame at ${y}`);
        assert.equal(drawn.get("down"), after.get("down"), "the others as they were");
        assert.equal((drawn.get("up").points as Point[]).at(-1)!.y, y + 250, "its line follows it");
    }

    // Let go: its line is worked out, and those near where it stood and stands; far lines are kept.
    const dropped = moved.map((card) => (card.id === "up" ? { ...card, y: -900 } : card));
    const drop = since(() => router.routes(dropped, bundleWires));

    assert.equal(drop["route.kept"], 1, `the far line kept: ${JSON.stringify(drop)}`);
    assert.equal(drop.route, 3, `the lead's three, near it: ${JSON.stringify(drop)}`);
    assert.equal(drop["route.search"] ?? 0, 0);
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

test("seven cards by one land three right, three left, then a column farther out, centred on it, never above or below (PP-737)", () => {
    // The grid's main card, larger (PP-719), and seven it started.
    const lead = { id: "s1", x: 1000, y: 1000, w: 600, h: 750 };
    const cards = [{ id: "s1" }, ...[2, 3, 4, 5, 6, 7, 8].map((n) => ({ id: `s${n}`, parent: "s1" }))];
    const { at } = placeCards(cards, { s1: lead }, (card: { parent?: string }) => card.parent, (card: { id: string }) => (card.id === "s1" ? lead : CARD));
    const spots = [2, 3, 4, 5, 6, 7, 8].map((n) => at.get(`s${n}`));
    // Centred on it, on the grid's lines; a row as tall as the new card and half a gap.
    const top = onUnit(lead.y + (lead.h - CARD.h) / 2);
    const step = Math.ceil((CARD.h + 50) / 20) * 20;

    assert.ok(Math.abs(top + CARD.h / 2 - (lead.y + lead.h / 2)) <= 10);

    assert.deepEqual(
        spots.slice(0, 3).map((spot: Point) => spot.x),
        [1700, 1700, 1700],
        "three right, a gap of 100",
    );
    assert.deepEqual(spots.slice(0, 3).map((spot: Point) => spot.y), [top, top + step, top - step], "level, below, above");
    assert.deepEqual(spots.slice(3, 6).map((spot: Point) => spot.x), [500, 500, 500], "then three left");
    assert.deepEqual(spots.slice(3, 6).map((spot: Point) => spot.y), spots.slice(0, 3).map((spot: Point) => spot.y));
    assert.deepEqual(spots[6], { x: 1700 + CARD.w + 100, y: spots[0].y }, "the seventh: a column farther out, level with it");

    for (const spot of spots) {
        assert.ok(spot.x >= lead.x + lead.w || spot.x + CARD.w <= lead.x, "never above or below it");
        assert.equal(spot.x, onUnit(spot.x));
        assert.equal(spot.y, onUnit(spot.y));
    }

    const boxes: Box[] = [lead, ...spots.map((spot: Point) => ({ ...spot, ...CARD }))];

    for (const [i, box] of boxes.entries()) {
        for (const other of boxes.slice(i + 1)) {
            assert.equal(overlapping(box, other), false, JSON.stringify([box, other]));
        }
    }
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
    assert.equal(s3.x + 400 + 140, hub.x, "the left column stands by its right edge, a gap from it");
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

test("Kuro's motions on the clock: it reads, blinks once in a while, hops while it calls; a line with work flows and breathes, a running pill's ring turns, as Kurowire's (PP-738)", () => {
    assert.equal(reads(0)["--grid-eyes-x"], "-4");
    assert.equal(reads(2.6 * 0.78)["--grid-eyes-x"], "5");
    assert.equal(blinks(1)["--grid-eyes-y"], "1", "open most of the time");
    assert.equal(blinks(6 * 0.975)["--grid-eyes-y"], "0.1", "shut for a moment");
    assert.equal(hops(2.4 * 0.12)["--grid-hop"], "-14");
    assert.equal(hops(2.4 * 0.7)["--grid-hop"], "0");
    // Kurowire's Neon pace, `900ms steps(18)`: one period of 24 in 0.9 s, a step of 24/18 at a time.
    assert.equal(flows(0)["--grid-flow"], "0");
    assert.equal(flows(0.06)["--grid-flow"], "1.333");
    assert.equal(flows(0.45)["--grid-flow"], "12");
    assert.equal(flows(0.9)["--grid-flow"], "0");
    // Its light: 0.25 to 1 and back in 1.8 s.
    assert.equal(breathes(0)["--grid-breath"], "0.25");
    assert.equal(breathes(0.9)["--grid-breath"], "1");
    assert.equal(turns(0.45)["--grid-turn"], "0.5");
    assert.deepEqual(
        MOVERS.map((kind: { name: string }) => kind.name),
        ["grid-reads", "grid-blinks", "grid-hops", "grid-flows", "grid-breathes", "grid-turns"],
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

test("a phone swipes from card to card in the grid's order: by rows from the left, a cell's members in its place, the notes last (PP-740)", () => {
    const order: { kind: string; id: string; card: string }[] = orderOf({
        // Within 200 grid units of each other a row: s2 (y 10) stands beside s1 (y 0), left of it.
        cards: [
            { id: "s1", x: 500, y: 0 },
            { id: "s2", x: 0, y: 10 },
            { id: "s3", x: 0, y: 600 },
        ],
        cells: [{ id: "c1", x: 300, y: 50, members: ["a7", "a8"] }],
        // A note on the first row still comes after every card.
        notes: [{ id: "n1", x: 0, y: 0 }],
    });

    assert.deepEqual(
        order.map((page) => `${page.id}@${page.card}`),
        ["s2@s2", "a7@c1", "a8@c1", "s1@s1", "s3@s3", "n1@n1"],
    );
    assert.deepEqual(
        order.map((page) => page.kind),
        ["session", "session", "session", "session", "session", "note"],
    );
    assert.equal(placeIn(order, "s1"), 3, "a card's own page");
    assert.equal(placeIn(order, "c1"), 1, "a cell opens at its first member");
    assert.equal(placeIn(order, "a8"), 2);
    assert.equal(placeIn(order, "s9"), -1, "a card with no page");
    assert.deepEqual(orderOf({}), []);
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

    assert.deepEqual(at.get("c1"), { x: CARD.w + 100, y: onUnit((CARD.h - 212) / 2) }, "the cell to the right of its session, centred on it");
    assert.equal(cellSize(2).h, cellSize(0).h + 104, "a row each");
    assert.equal(cellSize(40).h, cellSize(CELL_ROWS).h + 24, "the rest counted on one line");
});
