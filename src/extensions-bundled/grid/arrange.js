// Where Pi's grid tools put cards (PP-705), after Kurowire's `place`, `line_up` and `tidy` (`tools/arranging.ts`, MIT,
// (c) 2026 Aleksandr Pasevin; third_party/kurowire). Pi does not see the grid: it names a spot by numbers, or beside
// another card, and is told what lies over what. Pure, so the server part (`grid.ts`) and a test (`test/grid-arrange.test.ts`)
// use it. Sizes are open cards' (a phone shows them collapsed, smaller, so the room stays).
import { boundsOf, CARD, cellSize, hubSize, NOTE, onUnit, overlapping, placeCards, spotLoose, spotNear, tidied } from "./geometry.js";
import { addOps, agentShown, cardsOf, cellsOf, familyOf, gridOf, hubOf, linesOf, membersOf, notesOn } from "./model.js";

/** Where beside a card another goes. */
export const SIDES = ["right", "left", "below", "above"];
/** How a group is lined up: in a row, a column, or a block of rows (as square as it goes). */
export const SHAPES = ["row", "column", "block"];
/** The room left between cards Pi puts beside another or lines up: enough for a line between them. */
export const ROOM = { x: 100, y: 60 };

/**
 * A card's size, by its id, as the server lays the grid out: a session's open card (the grid's main card, `hub`, larger:
 * PP-719), a cell by its shown subagents, a note.
 */
export function sizeFor(entries, now, hub = null) {
    return (id) =>
        id.startsWith("n")
            ? NOTE
            : id.startsWith("c")
              ? cellSize(entries.filter((entry) => entry.kind === "subagent" && entry.parent === Number(id.slice(1)) && agentShown(entry, now)).length)
              : id === hub
                ? hubSize(CARD)
                : CARD;
}

/**
 * A grid as the server lays it out (`spots`: its places, by card): every card's box (each session's, its subagents' cell,
 * each note, as the page places those not kept yet) and the lines between them. `notes`: the person's, by id, with links.
 * `main`: the card the person made the grid's main one, if any; the main card (`hub`, `hubOf`) is larger (PP-719).
 */
export function layoutOf(entries, spots = {}, { now, sends = [], routes = [], notes = {}, main = null }) {
    const members = membersOf(spots);
    const cards = cardsOf(entries, members);
    const cells = cellsOf(entries, members, { now });
    const hub = hubOf(cards, main)?.id ?? null;
    const sizeOf = sizeFor(entries, now, hub);
    const { at } = placeCards([...cards, ...cells], spots, (card) => card.parent, (card) => sizeOf(card.id));
    const noteIds = notesOn(spots).filter((id) => notes[id] !== undefined);

    for (const id of noteIds) {
        at.set(id, spots[id]);
    }

    const boxes = [...at].map(([id, spot]) => ({ id, x: spot.x, y: spot.y, ...sizeOf(id) }));
    const lines = linesOf(cards, sends, now, routes, noteIds.map((id) => ({ id, links: notes[id].links ?? [] })), cells);

    return { cards, cells, boxes, lines, sizeOf, hub };
}

/** `room` as Pi gave it (one number for both ways), or the default. */
const roomOf = (gap) => (gap === undefined ? ROOM : { x: Math.max(0, gap), y: Math.max(0, gap) });

/**
 * A spot for a card of `size` beside `target` (a box), on `side`, `gap` from it (`ROOM` when not given): where something
 * is in the way (`taken`, boxes), past it on the same side, until there is room. On the grid's lines.
 */
export function besideOf(target, size, side = "right", gap = undefined, taken = []) {
    if (!SIDES.includes(side)) {
        throw new Error(`side is ${SIDES.join(", ")}.`);
    }

    const room = roomOf(gap);
    let spot = {
        right: { x: target.x + target.w + room.x, y: target.y },
        left: { x: target.x - room.x - size.w, y: target.y },
        below: { x: target.x, y: target.y + target.h + room.y },
        above: { x: target.x, y: target.y - room.y - size.h },
    }[side];

    for (let step = 0; step < 500; step++) {
        const on = { x: onUnit(spot.x), y: onUnit(spot.y) };
        // Half the room around each, so what stands beside keeps a gap a line fits in.
        const blocker = taken.find((box) => overlapping({ ...on, ...size }, { x: box.x - room.x / 2, y: box.y - room.y / 2, w: box.w + room.x, h: box.h + room.y }));

        if (blocker === undefined) {
            return on;
        }

        spot = {
            right: { x: blocker.x + blocker.w + room.x, y: spot.y },
            left: { x: blocker.x - room.x - size.w, y: spot.y },
            below: { x: spot.x, y: blocker.y + blocker.h + room.y },
            above: { x: spot.x, y: blocker.y - room.y - size.h },
        }[side];
    }

    throw new Error("No room beside it within 500 cards.");
}

/**
 * Where each of `sizes` (`{ id, w, h }`, in order) stands lined up as `shape` (a row, a column, or a block of rows as square
 * as it goes), from 0, 0, `gap` apart (`ROOM` when not given): their top left corners, by id, on the grid's lines.
 */
export function linedUp(sizes, shape, gap = undefined) {
    if (!SHAPES.includes(shape)) {
        throw new Error(`as is ${SHAPES.join(", ")}.`);
    }

    const room = roomOf(gap);
    const across = shape === "row" ? sizes.length : shape === "column" ? 1 : Math.ceil(Math.sqrt(sizes.length));
    const widths = Array.from({ length: across }, (_, column) => Math.max(0, ...sizes.filter((_, index) => index % across === column).map((size) => size.w)));
    const at = new Map();
    let y = 0;

    for (let start = 0; start < sizes.length; start += across) {
        const row = sizes.slice(start, start + across);
        let x = 0;

        row.forEach((size, column) => {
            at.set(size.id, { x: onUnit(x), y: onUnit(y) });
            x += (shape === "row" ? size.w : widths[column]) + room.x;
        });
        y += Math.max(...row.map((size) => size.h)) + room.y;
    }

    return at;
}

/** The pairs of boxes that lie over each other, by id. */
export function overlapsOf(boxes) {
    const pairs = [];

    boxes.forEach((box, index) => {
        for (const other of boxes.slice(index + 1)) {
            if (overlapping(box, other)) {
                pairs.push([box.id, other.id]);
            }
        }
    });

    return pairs;
}

/**
 * Where a tidy puts `boxes`: what hangs together by `lines` in columns from the most linked, the rest in rows below; the
 * grid's main card (`hub`) in the middle of what hangs from it (PP-719).
 */
export const tidiedBy = (boxes, lines, hub = null) => tidied(boxes, lines.map((line) => ({ a: line.from, b: line.to })), undefined, hub);

/** The box around `boxes`, or none. */
export const boundsOfAll = (boxes) => boundsOf(boxes);

/** A free spot for a card of `size` with nothing to stand by: in rows under what is placed. */
export const spotFree = (taken, size) => spotLoose(taken, size);

/** Whether session `id` has subagents its cell shows now. */
export const hasCell = (entries, id, now) => entries.some((entry) => entry.kind === "subagent" && entry.parent === id && agentShown(entry, now));

/**
 * Spots for the cards `ids` by the box `near`, one after another, each clear of `taken` and of those placed before it
 * (`taken` grows with them): as the page puts a card by the one it hangs from. Answers `{ id, x, y }` in order.
 */
export function spotsBy(near, ids, sizeOf, taken) {
    return ids.map((id) => {
        const spot = spotNear(near, taken, sizeOf(id));

        taken.push({ id, ...spot, ...sizeOf(id) });

        return { id, ...spot };
    });
}

/**
 * What session `id`'s family (`familyOf`) brings to grid `place` (`all`: every grid's places): the cards of those on no
 * grid yet, then its subagents' cell when it shows and is not placed there (`bring`), and those on another grid, which
 * stay there (`elsewhere`: `{ id, on }`). A session is on one grid at most: moving one is asked by name.
 */
export function familyToBring(entries, all, place, id, now) {
    const bring = [];
    const elsewhere = [];

    for (const other of familyOf(entries, id)) {
        const on = gridOf(all, other);

        if (on === undefined) {
            bring.push(`s${other}`);
        } else if (on !== place) {
            elsewhere.push({ id: `s${other}`, on });
        }
    }

    if (hasCell(entries, id, now) && all?.[place]?.[`c${id}`] === undefined) {
        bring.push(`c${id}`);
    }

    return { bring, elsewhere };
}

/**
 * The grid's main card once the cards `ids` are on it too (`spots`: its places now; `main`: the person's choice, if any):
 * cards put by another may make it the main card, and larger (PP-719).
 */
export function hubAfter(entries, spots, ids, main = null) {
    const members = membersOf(spots);

    for (const id of ids) {
        if (id.startsWith("s")) {
            members.add(Number(id.slice(1)));
        }
    }

    return hubOf(cardsOf(entries, members), main)?.id ?? null;
}

/**
 * The changes that put the cards `ids` by the card `near` on grid `place`, clear of every card there, as the server lays
 * it out (`layoutOf`'s options), with the changes that undo them (`addOps`): for a session made from a card (PP-718), or
 * a family brought to its session. Throws when `near` is not on that grid.
 */
export function joinOps(entries, all, place, near, ids, options) {
    const laid = layoutOf(entries, all?.[place], options);
    // The card they join by may be the grid's main card once they are there (PP-719): they stand clear of it as large.
    const hub = hubAfter(entries, all?.[place], ids, options.main ?? null);
    const sizeOf = hub === laid.hub ? laid.sizeOf : sizeFor(entries, options.now, hub);
    const boxes = laid.boxes.map((box) => ({ ...box, ...sizeOf(box.id) }));
    const by = boxes.find((box) => box.id === near);

    if (by === undefined) {
        throw new Error(`${near} is not on ${place}.`);
    }

    const put = spotsBy(by, ids, sizeOf, boxes.filter((box) => !ids.includes(box.id)));

    return { put, ...addOps(all, place, put) };
}
