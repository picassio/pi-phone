// The Grid's lines (PP-736): right angles only, around the cards rather than under them, the lines that share a side
// spread along it as a bundle, each corner rounded. After Kurowire's routing.ts, routing/lines.ts, routing/around.ts and
// routing/heap.ts (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire, ef20b2c). A way around the cards is searched
// on the lines the cards themselves give (A* with a cost for each turn): some milliseconds for a few dozen cards, so
// what was found is kept (`Router`) until its ends, or a card within its reach, stand elsewhere. While a card is dragged
// its lines take the direct elbow, and the others stay as they are. Pure, so a test imports it (`test/grid.test.ts`).

/** How far a line keeps from a card it passes, and how far it leaves one before it turns. */
export const MARGIN = 24;
/** A corner's radius, smaller where a run is too short for it. */
export const RADIUS = 10;
/** How far apart lines that share a side are at most, and how much of its ends they leave free. */
export const APART = 28;
const CORNERS = 40;
/** What a turn costs, in units of length: a longer line with fewer turns reads better. */
const TURN = 60;
/** How far from the way a card may stand and still count: those further off add lines, not better routes. */
const REACH = 600;

const OUT = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };

const centreOf = (box) => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
const overlapping = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const between = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

/** Whether a line leaves this side sideways. */
export const isFlat = (side) => side === "left" || side === "right";

/** Where a line that leaves at `end` (`{ side, at }`) may turn first. */
export const out = ({ side, at }) => ({ x: at.x + OUT[side].x * MARGIN, y: at.y + OUT[side].y * MARGIN });

/** The sides two boxes face each other with. */
export function facing(a, b) {
    const [from, to] = [centreOf(a), centreOf(b)];
    const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
    const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));

    // The way there is more room, sideways first: a line down between two stacked cards needs room for it.
    if (gapX >= gapY || gapX > MARGIN) {
        return to.x >= from.x ? ["right", "left"] : ["left", "right"];
    }

    return to.y >= from.y ? ["bottom", "top"] : ["top", "bottom"];
}

/**
 * Where each wire (`{ key, a, b }`, the ids of its boxes) leaves its boxes: spread along a side it shares, at most
 * `APART` apart around its middle, in the order of what is at the other end, so the lines of a side never cross.
 */
export function portsOf(boxes, wires) {
    const ports = new Map();
    const sides = new Map();

    for (const wire of wires) {
        const [a, b] = [boxes.get(wire.a), boxes.get(wire.b)];

        if (a === undefined || b === undefined) {
            continue;
        }

        const [sideA, sideB] = facing(a, b);
        const ends = [
            { side: sideA, at: centreOf(a) },
            { side: sideB, at: centreOf(b) },
        ];
        const along = (id, end, other) => {
            const key = `${id} ${end.side}`;

            sides.set(key, [...(sides.get(key) ?? []), { end, other }]);
        };

        ports.set(wire.key, ends);
        along(wire.a, ends[0], centreOf(b));
        along(wire.b, ends[1], centreOf(a));
    }

    for (const [key, ends] of sides) {
        const side = key.slice(key.lastIndexOf(" ") + 1);
        const box = boxes.get(key.slice(0, key.lastIndexOf(" ")));
        const flat = isFlat(side);

        ends.sort((p, q) => (flat ? p.other.y - q.other.y : p.other.x - q.other.x));

        const length = flat ? box.h : box.w;
        const step = Math.min(APART, (length - CORNERS) / Math.max(1, ends.length));

        ends.forEach(({ end }, index) => {
            const off = (index - (ends.length - 1) / 2) * step;

            end.at = flat
                ? { x: side === "left" ? box.x : box.x + box.w, y: Math.round(box.y + box.h / 2 + off) }
                : { x: Math.round(box.x + box.w / 2 + off), y: side === "top" ? box.y : box.y + box.h };
        });
    }

    return ports;
}

/** The direct elbow from `a` to `b` (ends): out of one side, one line across, into the other. */
export function elbow(a, b) {
    const [start, end] = [out(a), out(b)];

    return straightened([a.at, start, ...cornersOf(a.side, b.side, start, end), end, b.at]);
}

function cornersOf(from, to, start, end) {
    if (isFlat(from) !== isFlat(to)) {
        return [isFlat(from) ? { x: end.x, y: start.y } : { x: start.x, y: end.y }];
    }

    const [x, y] = [(start.x + end.x) / 2, (start.y + end.y) / 2];

    return isFlat(from)
        ? [
              { x, y: start.y },
              { x, y: end.y },
          ]
        : [
              { x: start.x, y },
              { x: end.x, y },
          ];
}

/** Whether the run from `from` to `to` goes through `box` (its edges aside). */
export const cuts = (from, to, box) =>
    Math.max(from.x, to.x) > box.x + 1 && Math.min(from.x, to.x) < box.x + box.w - 1 && Math.max(from.y, to.y) > box.y + 1 && Math.min(from.y, to.y) < box.y + box.h - 1;

/** Whether a line through `points` goes through one of `boxes`. */
export const crosses = (points, boxes) => points.slice(1).some((to, index) => boxes.some((box) => cuts(points[index], to, box)));

const isSame = (a, b) => a.x === b.x && a.y === b.y;
/** Whether `at` is on a straight line with `a` and `b`. */
const isBetween = (at, a, b) => (a.x === at.x && at.x === b.x) || (a.y === at.y && at.y === b.y);

/** `points` without the ones that change nothing: doubles, and those on the way between their neighbours. */
export function straightened(points) {
    const kept = [];

    for (const point of points) {
        const [prior, last] = [kept.at(-2), kept.at(-1)];

        if (last !== undefined && isSame(last, point)) {
            continue;
        }

        if (prior !== undefined && last !== undefined && isBetween(last, prior, point)) {
            kept.pop();
        }

        kept.push(point);
    }

    return kept;
}

/** An SVG path through `points`, each corner rounded (a quadratic curve) as far as its shorter side allows. */
export function rounded(points) {
    const [first] = points;
    const last = points.at(-1);

    if (first === undefined) {
        return "";
    }

    const turns = points.slice(1, -1).map((corner, index) => cornerAt(corner, points[index], points[index + 2]));

    return `M${first.x} ${first.y}${turns.join("")}${points.length > 1 ? ` L${last.x} ${last.y}` : ""}`;
}

const round = (value) => Math.round(value * 100) / 100;

/** The part of a path around `corner`, on the way from `before` to `after`. */
function cornerAt(corner, before, after) {
    const reach = (to) => Math.hypot(to.x - corner.x, to.y - corner.y);
    const radius = Math.min(RADIUS, reach(before) / 2, reach(after) / 2);
    const toward = (to) => {
        const length = reach(to) || 1;

        return `${round(corner.x + ((to.x - corner.x) / length) * radius)} ${round(corner.y + ((to.y - corner.y) / length) * radius)}`;
    };

    return ` L${toward(before)} Q${corner.x} ${corner.y} ${toward(after)}`;
}

/** All that counts for a line between two ends: what is outside it changes nothing about its way. */
export function reachOf(a, b) {
    const { x, y, w, h } = between(out(a), out(b));

    return { x: x - REACH, y: y - REACH, w: w + 2 * REACH, h: h + 2 * REACH };
}

const STEPS = [
    { dx: 1, dy: 0 },
    { dx: -1, dy: 0 },
    { dx: 0, dy: 1 },
    { dx: 0, dy: -1 },
];

/** A state of the search is a crossing and the way it was entered: 0 sideways, 1 up or down. */
const stateOf = (crossing, way) => crossing * 2 + way;
const crossingOf = (state) => Math.floor(state / 2);
const wayOf = (state) => state % 2;
const wayFrom = (side) => (isFlat(side) ? 0 : 1);
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.y - b.y);

/** Lines side by side and one above the other, and where they cross: each crossing by its number. */
class Crossings {
    #xs;
    #ys;

    constructor(start, goal, walls) {
        const lines = (of) => [...new Set(of)].toSorted((a, b) => a - b);

        this.#xs = lines([start.x, goal.x, (start.x + goal.x) / 2, ...walls.flatMap(({ x, w }) => [x - MARGIN, x + w + MARGIN])]);
        this.#ys = lines([start.y, goal.y, (start.y + goal.y) / 2, ...walls.flatMap(({ y, h }) => [y - MARGIN, y + h + MARGIN])]);
    }

    numberOf({ x, y }) {
        return this.#ys.indexOf(y) * this.#xs.length + this.#xs.indexOf(x);
    }

    pointAt(crossing) {
        const across = this.#xs.length;

        return { x: this.#xs[crossing % across], y: this.#ys[Math.floor(crossing / across)] };
    }

    /** Those next to it, and the way one goes there. */
    nextTo(crossing) {
        const across = this.#xs.length;
        const [column, row] = [crossing % across, Math.floor(crossing / across)];

        return STEPS.flatMap(({ dx, dy }) => {
            const [toColumn, toRow] = [column + dx, row + dy];

            return toColumn >= 0 && toColumn < across && toRow >= 0 && toRow < this.#ys.length ? [{ crossing: toRow * across + toColumn, way: dx === 0 ? 1 : 0 }] : [];
        });
    }
}

/** States of a search, the lowest rank first (a binary heap). */
class Heap {
    #items = [];

    push(state, rank) {
        const items = this.#items;
        let at = items.push({ state, rank }) - 1;

        while (at > 0) {
            const above = (at - 1) >> 1;

            if (items[above].rank <= items[at].rank) {
                break;
            }

            [items[at], items[above]] = [items[above], items[at]];
            at = above;
        }
    }

    pop() {
        const items = this.#items;
        const [first] = items;
        const last = items.pop();

        if (first === undefined) {
            return undefined;
        }

        if (items.length > 0) {
            items[0] = last;
            let at = 0;

            for (;;) {
                const [left, right] = [at * 2 + 1, at * 2 + 2];
                let lowest = at;

                if (left < items.length && items[left].rank < items[lowest].rank) {
                    lowest = left;
                }

                if (right < items.length && items[right].rank < items[lowest].rank) {
                    lowest = right;
                }

                if (lowest === at) {
                    break;
                }

                [items[at], items[lowest]] = [items[lowest], items[at]];
                at = lowest;
            }
        }

        return first.state;
    }
}

/** The shortest way between two ends around `boxes`, with the fewest turns (A*); undefined: walled in. */
export function around(a, b, boxes) {
    const [start, goal] = [out(a), out(b)];
    const reach = reachOf(a, b);
    const walls = boxes.filter((box) => overlapping(box, reach));
    const crossings = new Crossings(start, goal, walls);
    const [first, last] = [stateOf(crossings.numberOf(start), wayFrom(a.side)), crossings.numberOf(goal)];
    const cost = new Map([[first, 0]]);
    const before = new Map();
    const open = new Heap();

    open.push(first, distance(start, goal));

    for (let state = open.pop(); state !== undefined; state = open.pop()) {
        if (crossingOf(state) === last) {
            const way = [];

            for (let at = state; at !== undefined; at = before.get(at)) {
                way.push(crossings.pointAt(crossingOf(at)));
            }

            return straightened([a.at, ...way.toReversed(), b.at]);
        }

        const here = crossings.pointAt(crossingOf(state));

        for (const { crossing, way } of crossings.nextTo(crossingOf(state))) {
            const there = crossings.pointAt(crossing);
            const turns = Number(way !== wayOf(state)) + Number(crossing === last && way !== wayFrom(b.side));
            const total = cost.get(state) + distance(here, there) + turns * TURN;
            const next = stateOf(crossing, way);

            if (total < (cost.get(next) ?? Infinity) && !walls.some((box) => cuts(here, there, box))) {
                cost.set(next, total);
                before.set(next, state);
                open.push(next, total + distance(there, goal));
            }
        }
    }

    return undefined;
}

/** A route as drawn: its points (the glow travels them, the words sit at their middle) and its path, corners rounded. */
const routeOf = (key, points) => ({ key, points, path: rounded(points) });

const isSameEnd = (a, b) => a.side === b.side && a.at.x === b.at.x && a.at.y === b.at.y;
const isSameBox = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;

/** Where cards stood in `before` that stand elsewhere in `now`, and where they do; those that came and went too. */
function changedIn(before, now) {
    const isKept = (id, box, other) => {
        const there = other.get(id);

        return there !== undefined && isSameBox(box, there);
    };

    return [...[...before].filter(([id, box]) => !isKept(id, box, now)), ...[...now].filter(([id, box]) => !isKept(id, box, before))].map(([, box]) => box);
}

const NONE = new Set();

/**
 * Finds the routes of a grid's wires, and keeps them: a search around the cards is dear, and most of what happens on a
 * grid changes the way of a few. One is worked out again once its ends, or a card within its reach, stand elsewhere.
 * `count(name, n)` hears the work: `route` (a route worked out), `route.search` (a way searched around cards),
 * `route.kept` (one kept as it was), `route.straight` (the direct elbow of a card on the move).
 */
export class Router {
    #found = new Map();
    #stood = new Map();
    #count;

    constructor(count = () => {}) {
        this.#count = count;
    }

    /**
     * The routes of `wires` (`{ key, a, b }`) over `placed` (boxes with their `id`), by key; a wire between boxes that
     * overlap has none. As long as cards are on the move (`moving`, their ids), their wires take the direct elbow and all
     * others stay as they are, whatever is moved over them: as they rest, each goes its way around again.
     */
    routes(placed, wires, moving = NONE) {
        const boxes = new Map(placed.map((box) => [box.id, box]));
        const drawn = wires.filter(({ a, b }) => boxes.has(a) && boxes.has(b) && !overlapping(boxes.get(a), boxes.get(b)));
        const ports = portsOf(boxes, drawn);
        const routes = new Map();

        if (moving.size > 0) {
            for (const { key, a, b } of drawn) {
                const before = moving.has(a) || moving.has(b) ? undefined : this.#found.get(key)?.route;

                if (before === undefined) {
                    this.#count("route.straight");
                }

                routes.set(key, before ?? routeOf(key, elbow(...ports.get(key))));
            }

            return routes;
        }

        const changed = changedIn(this.#stood, boxes);
        const found = new Map();
        let [kept, searched] = [0, 0];

        for (const { key } of drawn) {
            const ends = ports.get(key);
            const before = this.#found.get(key);

            if (before !== undefined && isSameEnd(before.ends[0], ends[0]) && isSameEnd(before.ends[1], ends[1]) && !changed.some((box) => overlapping(box, before.reach))) {
                kept += 1;
                found.set(key, before);
                continue;
            }

            const straight = elbow(...ends);
            const search = crosses(straight, placed);
            const points = search ? (around(...ends, placed) ?? straight) : straight;

            searched += Number(search);
            found.set(key, { ends, reach: reachOf(...ends), route: routeOf(key, points) });
        }

        this.#count("route", found.size - kept);
        this.#count("route.search", searched);
        this.#count("route.kept", kept);
        [this.#found, this.#stood] = [found, boxes];

        for (const [key, each] of found) {
            routes.set(key, each.route);
        }

        return routes;
    }
}

/** The routes of `wires` over `placed`, for once. */
export const routed = (placed, wires) => new Router().routes(placed, wires);
