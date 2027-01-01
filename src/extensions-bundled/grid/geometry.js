// The Grid's camera and placement, in grid units (PP-701): pure, so a test imports it (`test/grid-geometry.test.ts`).
// After Kurowire's `geometry.ts` (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire): the camera is the grid point
// at the view's top left and a zoom, and a zoom keeps the point under the fingers where it is. `tidied` and `spotNear`
// are ported from Kurowire ef20b2c `geometry.ts` `tidied` and `board/spots.ts` `crewSpot` (PP-737).

/** As far out as Kurowire 0.18 goes (`geometry.ts` `ZOOM_MIN`, PP-739): there a card is its colour alone (`sight.js`). */
export const ZOOM_MIN = 0.1;
export const ZOOM_MAX = 2;
/** Below this zoom a card shows its glance from far away: Kuro and its title, in letters still large enough to read. */
export const FAR = 0.5;
/** From this zoom up a card shows its ways to the cards it is linked to out of sight (PP-745). */
export const STUBS_ZOOM = 0.4;
/**
 * From this zoom up an open card shows its conversation and its message box (PP-712, Kurowire's large cards); below it,
 * down to `FAR`, the compact card (PP-701's) in letters as large as at 100 %. A phone needs more: its cards fill the screen.
 */
export const NEAR = 0.6;
export const NEAR_PHONE = 0.8;

/** The grid's unit: cards stand on its lines. */
export const UNIT = 20;
/** An agent's card, open (PP-712: Kurowire's, about 400 by 500 at 100 %), in grid units. */
export const CARD = { w: 400, h: 500 };
/** An agent's card collapsed (Kurowire's `SMALL`): it says the job, not the words, at the same top left. */
export const SMALL = { w: 300, h: 140 };
/** A note's card (PP-702). */
export const NOTE = { w: 240, h: 140 };
/** How many of a cell's members have rows; the rest are counted under them. */
export const CELL_ROWS = 6;
/**
 * How much larger a grid's main card is (PP-719): drawn at this scale, its box as much larger, so it stands out far out
 * and the cards around it keep clear of it.
 */
export const HUB_SCALE = 1.5;
/** A size as the main card has it. */
export const hubSize = (size) => ({ w: Math.round(size.w * HUB_SCALE), h: Math.round(size.h * HUB_SCALE) });

/** A cell's card (PP-712): a session's subagents, a row each (`CELL_ROWS` at most, the rest counted), its head, goal and foot. */
export const cellSize = (members) => ({ w: 360, h: 180 + Math.min(members, CELL_ROWS) * 52 + (members > CELL_ROWS ? 24 : 0) });
/** The room kept between cards placed by themselves. */
export const GAP = { x: 60, y: 40 };

export const onUnit = (value) => Math.round(value / UNIT) * UNIT;
export const clampZoom = (zoom) => Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));

/** The grid point under a point of the view (pixels from its top left). */
export const toGrid = (camera, at) => ({ x: camera.x + at.x / camera.zoom, y: camera.y + at.y / camera.zoom });
/** Where a grid point shows in the view. */
export const toView = (camera, at) => ({ x: (at.x - camera.x) * camera.zoom, y: (at.y - camera.y) * camera.zoom });

/** `camera` at `zoom`, the grid point under `at` staying there. */
export function zoomedTo(camera, zoom, at) {
    const next = clampZoom(zoom);
    const under = toGrid(camera, at);

    return { x: under.x - at.x / next, y: under.y - at.y / next, zoom: next };
}

/** `camera` moved by a drag of `dx`, `dy` view pixels: what was under the finger stays under it. */
export const pannedBy = (camera, dx, dy) => ({ x: camera.x - dx / camera.zoom, y: camera.y - dy / camera.zoom, zoom: camera.zoom });

/** What a view of `size` shows of the grid. */
export const viewOf = (camera, size) => ({ x: camera.x, y: camera.y, w: size.width / camera.zoom, h: size.height / camera.zoom });

export const overlapping = (a, b) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

/** How large a square of the grid's index is (`indexOf`), in grid units: about a card, so a part looks at little more than its cards. */
const SQUARE = 500;

/**
 * The cards' boxes by where they stand (PP-739): squares of `SQUARE` grid units, each with the boxes over it, so what is in
 * a part of the grid is found by looking at the boxes there, not at every card (a frame of a pan looks at those in sight,
 * however many cards the grid has).
 */
export function indexOf(boxes) {
    const squares = new Map();

    for (const box of boxes) {
        for (let sx = Math.floor(box.x / SQUARE); sx <= Math.floor((box.x + box.w) / SQUARE); sx++) {
            for (let sy = Math.floor(box.y / SQUARE); sy <= Math.floor((box.y + box.h) / SQUARE); sy++) {
                const key = `${sx},${sy}`;
                const list = squares.get(key);

                list === undefined ? squares.set(key, [box]) : list.push(box);
            }
        }
    }

    return squares;
}

/** The boxes of `index` over `rect`, each once, in no order; `seen` counts each box looked at. */
export function boxesIn(index, rect, seen = () => {}) {
    const looked = new Set();
    const out = [];
    const look = (list) => {
        for (const box of list) {
            if (!looked.has(box.id)) {
                looked.add(box.id);
                seen();

                if (overlapping(box, rect)) {
                    out.push(box);
                }
            }
        }
    };
    const [left, right] = [Math.floor(rect.x / SQUARE), Math.floor((rect.x + rect.w) / SQUARE)];
    const [top, bottom] = [Math.floor(rect.y / SQUARE), Math.floor((rect.y + rect.h) / SQUARE)];

    // A view with more squares than the grid has: the grid's squares, not the view's.
    if ((right - left + 1) * (bottom - top + 1) > index.size) {
        for (const list of index.values()) {
            look(list);
        }

        return out;
    }

    for (let sx = left; sx <= right; sx++) {
        for (let sy = top; sy <= bottom; sy++) {
            look(index.get(`${sx},${sy}`) ?? []);
        }
    }

    return out;
}

export function boundsOf(boxes) {
    if (boxes.length === 0) {
        return undefined;
    }

    let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];

    for (const box of boxes) {
        left = Math.min(left, box.x);
        top = Math.min(top, box.y);
        right = Math.max(right, box.x + box.w);
        bottom = Math.max(bottom, box.y + box.h);
    }

    return { x: left, y: top, w: right - left, h: bottom - top };
}

/** The camera showing all of `boxes` in a view of `size`, with `margin` pixels around, never closer than `closest`. */
export function fitted(boxes, size, margin = 24, closest = 1) {
    // A number is the same room on every side; `{ top, right, bottom, left }` keeps clear of what the page puts over the
    // grid at its edges (the chips on top, the map and the zoom below), as Kurowire's fit keeps clear of its controls.
    const room = typeof margin === "number" ? { top: margin, right: margin, bottom: margin, left: margin } : margin;
    const bounds = boundsOf(boxes);
    const [w, h] = [size.width - room.left - room.right, size.height - room.top - room.bottom];

    if (bounds === undefined || w <= 0 || h <= 0) {
        return { x: -room.left, y: -room.top, zoom: 1 };
    }

    const zoom = clampZoom(Math.min(closest, w / bounds.w, h / bounds.h));

    return {
        x: bounds.x + bounds.w / 2 - (room.left + w / 2) / zoom,
        y: bounds.y + bounds.h / 2 - (room.top + h / 2) / zoom,
        zoom,
    };
}

export const centreOf = (box) => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });

/**
 * Where the line from `box`'s middle toward `to` leaves it: lines run from edge to edge, not from middle to middle, so
 * a glow travels only the gap between two cards.
 */
export function edgeToward(box, to) {
    const middle = centreOf(box);
    const [dx, dy] = [to.x - middle.x, to.y - middle.y];

    if (dx === 0 && dy === 0) {
        return middle;
    }

    const scale = Math.min(dx === 0 ? Infinity : box.w / 2 / Math.abs(dx), dy === 0 ? Infinity : box.h / 2 / Math.abs(dy));

    return { x: middle.x + dx * scale, y: middle.y + dy * scale };
}

/** The line between two boxes, edge to edge; undefined when they overlap (no gap to draw). */
export function lineBetween(a, b) {
    if (overlapping(a, b)) {
        return undefined;
    }

    return { from: edgeToward(a, centreOf(b)), to: edgeToward(b, centreOf(a)) };
}

/** A run of points as an SVG path, its corners sharp (the line being drawn; the lines' own are `routing.js`'s). */
export const pathOf = (points) => points.map((point, index) => `${index === 0 ? "M" : "L"}${point.x} ${point.y}`).join(" ");

/** Each point of a run with how far along it is, 0 to 1: the keyframes of something that travels it at an even pace. */
export function alongOf(points) {
    const lengths = points.map((point, index) => (index === 0 ? 0 : Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y)));
    const total = lengths.reduce((sum, each) => sum + each, 0);
    let sum = 0;

    return points.map((point, index) => {
        sum += lengths[index];

        return { ...point, offset: total === 0 ? index / Math.max(1, points.length - 1) : sum / total };
    });
}

/** The point halfway along a route (`points`, as `routing.js` gives them): where a line's words sit. */
export function midpointOf(points) {
    const along = alongOf(points);

    for (let index = 1; index < along.length; index += 1) {
        const [a, b] = [along[index - 1], along[index]];

        if (b.offset >= 0.5) {
            const part = b.offset === a.offset ? 0 : (0.5 - a.offset) / (b.offset - a.offset);

            return { x: a.x + (b.x - a.x) * part, y: a.y + (b.y - a.y) * part };
        }
    }

    return along[0] === undefined ? { x: 0, y: 0 } : { x: along[0].x, y: along[0].y };
}

/** Of a box, by an axis: where it begins and how long it is along it, then the same across it. */
const SPANS = { x: ["x", "w", "y", "h"], y: ["y", "h", "x", "w"] };

/** Where a box can align along `axis`: its edges and its middle. */
function linesOf(box, axis) {
    const [start, long] = SPANS[axis];

    return [box[start], box[start] + box[long] / 2, box[start] + box[long]];
}

/**
 * How far a move of `box` goes on to align it (Kurowire's `snapped`): with an edge or the middle of one of `others`
 * nearer than `reach`, else with the grid's lines; and the guides to draw for what it aligned with (`{ axis, at, from, to }`).
 */
export function snapped(box, others, reach, grid = UNIT) {
    const guides = [];
    const along = (axis) => {
        const [start, , cross, wide] = SPANS[axis];
        let best;

        for (const other of others) {
            for (const at of linesOf(other, axis)) {
                for (const line of linesOf(box, axis)) {
                    const by = at - line;

                    if (Math.abs(by) <= reach && Math.abs(by) < Math.abs(best?.by ?? Infinity)) {
                        best = { by, at, other };
                    }
                }
            }
        }

        if (best === undefined) {
            return Math.round(box[start] / grid) * grid - box[start];
        }

        guides.push({
            axis,
            at: best.at,
            from: Math.min(box[cross], best.other[cross]),
            to: Math.max(box[cross] + box[wide], best.other[cross] + best.other[wide]),
        });

        return best.by;
    };
    const [dx, dy] = [along("x"), along("y")];

    return { dx, dy, guides };
}

/** The room a tidy leaves between columns and between rows (Kurowire's `tidied`, `ef20b2c`). */
export const TIDY_GAP = { x: 140, y: 60 };
/** What one of a tidy's roots counts for among the most linked: more than any number of links (Kurowire's `ROOT`). */
const ROOT = 1000;
/** How wide a tidy's row of what no link joins may at least get (Kurowire's `ROW`). */
const LOOSE_ROW = 1600;

/**
 * Where a tidy puts `boxes` (Kurowire's `tidied`, `ef20b2c`): what hangs together by `links` (`{ a, b }`), in columns by
 * how many links each stands from the first (one of `roots`, a board's lead, else the most linked), each column centred
 * on the tallest; what no link joins goes below, in rows at least `LOOSE_ROW` wide. From where the boxes are now, on the
 * grid's lines. With `hub` (the grid's main card, PP-719), its group comes first, the main card in the middle and what
 * hangs from it in columns either side (`hubbed`).
 */
export function tidied(boxes, links, gap = TIDY_GAP, hub = null, roots = new Set()) {
    const at = new Map();
    const origin = boundsOf(boxes);

    if (origin === undefined) {
        return at;
    }

    const byId = new Map(boxes.map((box) => [box.id, box]));
    const near = new Map(boxes.map((box) => [box.id, []]));

    for (const { a, b } of links) {
        if (byId.has(a) && byId.has(b) && a !== b) {
            near.get(a).push(byId.get(b));
            near.get(b).push(byId.get(a));
        }
    }

    const tall = (column) => column.reduce((sum, box) => sum + box.h + gap.y, -gap.y);
    const left = new Set(boxes.filter((box) => near.get(box.id).length > 0).map((box) => box.id));
    let top = origin.y;

    if (hub !== null && left.has(hub)) {
        top = hubbed(byId.get(hub), near, left, at, { x: origin.x, y: top }, gap) + gap.y * 2;
    }

    const rank = (box) => (roots.has(box.id) ? ROOT : 0) + near.get(box.id).length;

    while (left.size > 0) {
        // A root, else the most linked of those left, starts a group; the first of several, as they stood.
        const first = boxes.filter((box) => left.has(box.id)).reduce((best, box) => (rank(box) > rank(best) ? box : best));
        const columns = [];

        left.delete(first.id);

        for (let column = [first]; column.length > 0; column = column.flatMap((box) => near.get(box.id)).filter((box) => left.delete(box.id))) {
            columns.push(column);
        }

        const tallest = Math.max(...columns.map(tall));
        let x = origin.x;

        for (const column of columns) {
            let y = top + (tallest - tall(column)) / 2;

            for (const box of column.toSorted((a, b) => a.y - b.y)) {
                at.set(box.id, { x: onUnit(x), y: onUnit(y) });
                y += box.h + gap.y;
            }

            x += Math.max(...column.map((box) => box.w)) + gap.x;
        }

        top += tallest + gap.y * 2;
    }

    // Kurowire's `putRows`: `gap.y` apart both ways.
    let [x, y, tallest] = [origin.x, top, 0];
    const width = Math.max(origin.w, LOOSE_ROW);

    for (const box of boxes.filter((each) => !at.has(each.id))) {
        if (x > origin.x && x - origin.x + box.w > width) {
            [x, y, tallest] = [origin.x, y + tallest + gap.y, 0];
        }

        at.set(box.id, { x: onUnit(x), y: onUnit(y) });
        x += box.w + gap.y;
        tallest = Math.max(tallest, box.h);
    }

    return at;
}

/**
 * The main card's group as a tidy lays it out (PP-719): the main card in the middle, what hangs from it on its right and
 * on its left (taking turns, from the top as they stood), what hangs from those farther out on the same side; a long
 * column folds into several outward, about as tall as wide; each column centred on the main card's middle. Takes them out of `left` and sets `at`; answers the group's
 * bottom. From `start` (its top left).
 */
function hubbed(hub, near, left, at, start, gap) {
    // Each box's side (+1 right, -1 left) and how far out (its column), from the main card out.
    const sides = new Map([[hub.id, { side: 0, depth: 0 }]]);
    const columns = new Map([[0, [hub]]]);
    let ring = [hub];

    left.delete(hub.id);

    while (ring.length > 0) {
        const next = [];
        let turn = 0;

        for (const box of ring) {
            for (const child of near.get(box.id).toSorted((a, b) => a.y - b.y || a.x - b.x)) {
                if (!left.delete(child.id)) {
                    continue;
                }

                const from = sides.get(box.id);
                const side = from.side === 0 ? (turn++ % 2 === 0 ? 1 : -1) : from.side;
                const column = side * (from.depth + 1);

                sides.set(child.id, { side, depth: from.depth + 1 });
                columns.set(column, [...(columns.get(column) ?? []), child]);
                next.push(child);
            }
        }

        ring = next;
    }

    // A long column folds into several, side by side outward, about as tall as wide (a hub of 22 is not a tower of 11).
    const physical = [];

    for (const key of [...columns.keys()].toSorted((a, b) => a - b)) {
        const list = columns.get(key);
        const most = key === 0 ? 1 : Math.max(3, Math.ceil(Math.sqrt(list.length)));
        const chunks = [];

        for (let index = 0; index < list.length; index += most) {
            chunks.push(list.slice(index, index + most));
        }

        // Left to right: on the left, the chunk nearest the main card comes last.
        physical.push(...(key < 0 ? chunks.toReversed() : chunks).map((chunk) => ({ list: chunk, left: key < 0 })));
    }

    const tall = (column) => column.reduce((sum, box) => sum + box.h + gap.y, -gap.y);
    const middle = hub.h / 2 + Math.max(0, ...physical.map((column) => (tall(column.list) - hub.h) / 2));
    let x = start.x;
    let bottom = start.y;

    for (const column of physical) {
        const width = Math.max(...column.list.map((box) => box.w));
        let y = start.y + middle - tall(column.list) / 2;

        for (const box of column.list) {
            // Those on the left stand by their right edge, nearer the main card.
            at.set(box.id, { x: onUnit(x + (column.left ? width - box.w : 0)), y: onUnit(y) });
            y += box.h + gap.y;
        }

        x += width + gap.x;
        bottom = Math.max(bottom, y - gap.y);
    }

    return bottom;
}

/**
 * The camera on its way from `from` to `to`, `t` from 0 to 1, eased in and out: a flight to a card. The zoom goes by
 * ratios (evenly to the eye), and the view's middle along a straight line.
 */
export function flightAt(from, to, t, size) {
    const ease = t < 0.5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    const zoom = from.zoom * (to.zoom / from.zoom) ** ease;
    const [a, b] = [
        { x: from.x + size.width / 2 / from.zoom, y: from.y + size.height / 2 / from.zoom },
        { x: to.x + size.width / 2 / to.zoom, y: to.y + size.height / 2 / to.zoom },
    ];
    const middle = { x: a.x + (b.x - a.x) * ease, y: a.y + (b.y - a.y) * ease };

    return { x: middle.x - size.width / 2 / zoom, y: middle.y - size.height / 2 / zoom, zoom };
}

/**
 * The camera with `box` in the middle of a view of `size`, at `zoom`; with `room` (`{ top, right, bottom, left }`), in the
 * middle of what the page's controls leave of it.
 */
export const centredOn = (box, size, zoom, room = { top: 0, right: 0, bottom: 0, left: 0 }) => ({
    x: box.x + box.w / 2 - (room.left + (size.width - room.left - room.right) / 2) / zoom,
    y: box.y + box.h / 2 - (room.top + (size.height - room.top - room.bottom) / 2) / zoom,
    zoom,
});

/** Whether every box is within the view (a kept view stays only while it shows every card, as Kurowire's does). */
export const allWithin = (boxes, view) =>
    boxes.every((box) => box.x >= view.x && box.y >= view.y && box.x + box.w <= view.x + view.w && box.y + box.h <= view.y + view.h);

const free = (spot, size, taken) => !taken.some((box) => overlapping({ ...spot, w: size.w, h: size.h }, { x: box.x - GAP.x / 2, y: box.y - GAP.y / 2, w: box.w + GAP.x, h: box.h + GAP.y }));

/** Room between a crew's cards (Kurowire's `spots.ts` `GAP`, `ef20b2c`). */
const CREW_GAP = 100;
/** How many rings of cards a crew may have around who leads it before the next goes where there is room. */
const RINGS = 40;
/**
 * Which rows of a side each ring fills, the nearest first: three beside who leads, then a column farther out, then rows
 * up and down too. Kurowire's second ring fills rows 2 and -2 of the first column; pi-phone's cards are taller (500, its
 * crew's 340), so a second column comes first (PP-737).
 */
const ROWS = [
    [0, 1, -1],
    [0, 1, -1],
];
const FURTHER = [0, 1, -1, 2, -2];
/** Whether a card of `size` at `spot` keeps `gap` clear of every one of `boxes` (Kurowire's `isClear`). */
const isClear = (boxes, size, spot, gap = UNIT) =>
    boxes.every((box) => !(spot.x < box.x + box.w + gap && spot.x + size.w + gap > box.x && spot.y < box.y + box.h + gap && spot.y + size.h + gap > box.y));

/**
 * The places for a card of `size` around `lead` (Kurowire's `aroundLead`, `ef20b2c`): its right, then its left, the rows
 * centred on it and a step as tall as the new card; never right above or below it, so its line has no card to go round.
 */
function* aroundLead(lead, size) {
    const level = onUnit(lead.y + ((lead.h ?? 0) - size.h) / 2);
    const step = Math.ceil((size.h + CREW_GAP / 2) / UNIT) * UNIT;

    for (let ring = 0; ring < RINGS; ring++) {
        const out = CREW_GAP + ring * (size.w + CREW_GAP);

        for (const x of [lead.x + (lead.w ?? 0) + out, lead.x - size.w - out]) {
            for (const row of ROWS[ring] ?? FURTHER) {
                yield { x: onUnit(x), y: level + row * step };
            }
        }
    }
}

/** How many cards `freeSpot` puts in a column before the next one (Kurowire's `COLUMN`). */
const COLUMN = 6;

/** A free spot of `size` right of `near`, down that column (level with it, then below and above by turns), then the next (Kurowire's `freeSpot`). */
function freeSpot(near, taken, size) {
    for (let column = 0; ; column++) {
        const x = onUnit(near.x + (near.w ?? 0) + CREW_GAP + column * (size.w + CREW_GAP));

        for (let row = 0; row < COLUMN; row++) {
            const step = Math.ceil(row / 2) * (row % 2 === 1 ? 1 : -1);
            const spot = { x, y: onUnit(near.y + step * (size.h + CREW_GAP / 2)) };

            if (isClear(taken, size, spot)) {
                return spot;
            }
        }
    }
}

/**
 * A free spot for a card of `size` by `near` (the card it hangs from, or where a card was wanted), on the grid's lines
 * (Kurowire's `crewSpot`, `ef20b2c`): three to its right (level, below, above), three to its left, then a column farther
 * out each side, each centred on it, so each is as near as it can be and its line has no card to go round. Past `RINGS`,
 * right of it down a column (`freeSpot`).
 */
export function spotNear(near, taken, size = CARD) {
    for (const spot of aroundLead(near, size)) {
        if (isClear(taken, size, spot)) {
            return spot;
        }
    }

    return freeSpot(near, taken, size);
}

/** How many cards a row of loose ones holds before the next row. */
const ROW = 4;

/** A free spot for a card with nothing to stand by: rows under what is placed, from the grid's left. */
export function spotLoose(taken, size = CARD) {
    const bounds = boundsOf(taken);
    const left = bounds === undefined ? 0 : onUnit(bounds.x);
    const top = bounds === undefined ? 0 : onUnit(bounds.y);

    for (let row = 0; row < 400; row++) {
        for (let column = 0; column < ROW; column++) {
            const spot = { x: left + column * (size.w + GAP.x), y: top + row * (size.h + GAP.y) };

            if (free(spot, size, taken)) {
                return spot;
            }
        }
    }

    return { x: left, y: top + (bounds?.h ?? 0) + GAP.y };
}

/**
 * Where each card stands: where the person put it (`kept`, by card id), else near the card it hangs from (`parentOf`:
 * its parent's id, placed first), else in a row under the rest. Answers every card's spot, and which of them were
 * placed now (to keep, so they stay where they first showed). `size`: every card's, or a function of the card.
 */
export function placeCards(cards, kept, parentOf = () => undefined, size = CARD) {
    const at = new Map();
    const taken = [];
    const placedNow = [];
    const sizeOf = typeof size === "function" ? size : () => size;

    for (const card of cards) {
        const spot = kept[card.id];

        if (spot !== undefined) {
            at.set(card.id, { x: spot.x, y: spot.y });
            taken.push({ x: spot.x, y: spot.y, ...sizeOf(card) });
        }
    }

    const byId = new Map(cards.map((card) => [card.id, card]));
    const place = (card, depth = 0) => {
        if (at.has(card.id)) {
            return at.get(card.id);
        }

        const parent = parentOf(card);
        const own = sizeOf(card);
        // A parent first, so its children stand by it; a loop of parents (never meant to happen) stops at the depth.
        const near = parent !== undefined && byId.has(parent) && depth < 16 ? { ...place(byId.get(parent), depth + 1), ...sizeOf(byId.get(parent)) } : undefined;
        const spot = near === undefined ? spotLoose(taken, own) : spotNear(near, taken, own);

        at.set(card.id, spot);
        taken.push({ ...spot, ...own });
        placedNow.push(card.id);

        return spot;
    };

    for (const card of cards) {
        place(card);
    }

    return { at, placedNow };
}
