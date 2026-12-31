// Where Pi's grid tools put cards (PP-705), after Kurowire's `place`, `line_up` and `tidy` (`tools/arranging.ts`, MIT,
// (c) 2026 Aleksandr Pasevin; third_party/kurowire). Pi does not see the grid: it names a spot by numbers, or beside
// another card, and is told what lies over what. Pure, so the server part (`grid.ts`) and a test (`test/grid-arrange.test.ts`)
// use it. Sizes are open cards' (a phone shows them collapsed, smaller, so the room stays). The tidy per sector by the
// lines that stay is ported from Kurowire ef20b2c `board/arranging.ts` `tidiedUp` (PP-737).
import { boundsOf, CARD, cellSize, hubSize, NOTE, onUnit, overlapping, placeCards, spotLoose, spotNear, tidied, TIDY_GAP, UNIT } from "./geometry.js";
import { addOps, agentShown, cardsOf, cellsOf, familyOf, gridOf, hubOf, linesOf, membersOf, notesOn, SECTOR_HEAD, SECTOR_PAD } from "./model.js";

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
 * The lines a tidy goes by (PP-737, Kurowire's uplinks): those that stay, drawn by hand or Pi (`route`) or what a session
 * is to another (forked, started, a board's task, ran its task, its subagents); not a message of the last minutes
 * (`send`) nor a note's.
 */
export const TIDY_LINES = new Set(["route", "fork", "started", "task", "run", "subagent"]);

/** The cards a tidy starts a group from before the most linked (Kurowire's operators, `ROOT`): boards' leads, by card id. */
export const rootsOf = (cards) => new Set(cards.filter((card) => card.entry.board?.role === "lead").map((card) => card.id));

/**
 * Which sector of grid `place` each card is in (PP-723), by card id: its sessions' cards (`cardOf`: a session's card id,
 * its own or its cell's of sessions), and their subagents' cells (`c<id>`), which stand with them.
 */
export function sectorOfCards(sectors, place, cardOf = (session) => `s${session}`) {
    const of = new Map();

    for (const [id, sector] of Object.entries(sectors ?? {})) {
        if (sector.place !== place) {
            continue;
        }

        for (const session of sector.members) {
            of.set(cardOf(session), id);
            of.set(`c${session}`, id);
        }
    }

    return of;
}

/** `value` up onto the grid's lines. */
const upToUnit = (value) => Math.ceil(value / UNIT) * UNIT;

/**
 * Where a tidy puts `boxes` (PP-737): by the lines that stay (`TIDY_LINES`), in columns from a board's lead (`roots`) or
 * the most linked, the rest in rows below (`tidied`); the grid's main card (`hub`) in the middle of what hangs from it
 * (PP-719). With sectors (`sectorOf`, `sectorOfCards`'s), each sector is tidied on its own, as Kurowire tidies one sector
 * at a time, with only the lines within it; the sectors side by side as they stood from the left, then what is in none,
 * their frames (`SECTOR_PAD`, `SECTOR_HEAD`) clear of each other by a column's gap, in rows as wide as the grid was (or
 * its widest block), so its shape stays about as it was (a phone's view holds it far out).
 */
export function tidiedBy(boxes, lines, { hub = null, roots = new Set(), sectorOf = new Map() } = {}) {
    const links = lines.filter((line) => TIDY_LINES.has(line.kind)).map((line) => ({ a: line.from, b: line.to }));
    const of = (box) => sectorOf.get(box.id) ?? null;

    if (!boxes.some((box) => of(box) !== null)) {
        return tidied(boxes, links, TIDY_GAP, hub, roots);
    }

    // From where the frames stand now, so a second tidy leaves them be.
    const origin = boundsOf(boxes.map((box) => (of(box) === null ? box : { x: box.x - SECTOR_PAD, y: box.y - SECTOR_PAD - SECTOR_HEAD, w: box.w + 2 * SECTOR_PAD, h: box.h + 2 * SECTOR_PAD + SECTOR_HEAD })));
    const groups = new Map();

    for (const box of boxes) {
        groups.set(of(box), [...(groups.get(of(box)) ?? []), box]);
    }

    // The sectors as they stood from the left (then from the top), what is in none after them.
    const standing = (list) => boundsOf(list);
    const order = [...groups.keys()]
        .filter((key) => key !== null)
        .toSorted((a, b) => standing(groups.get(a)).x - standing(groups.get(b)).x || standing(groups.get(a)).y - standing(groups.get(b)).y);
    const blocks = (groups.has(null) ? [...order, null] : order).map((key) => {
        const list = groups.get(key);
        const ids = new Set(list.map((box) => box.id));
        const laid = tidied(
            list,
            links.filter((link) => ids.has(link.a) && ids.has(link.b)),
            TIDY_GAP,
            hub !== null && ids.has(hub) ? hub : null,
            roots,
        );
        // A sector's frame stands its pad around its cards, its name above them.
        const [side, head] = key === null ? [0, 0] : [SECTOR_PAD, SECTOR_PAD + SECTOR_HEAD];

        return { laid, inner: boundsOf(list.map((box) => ({ ...box, ...laid.get(box.id) }))), side, head };
    });
    const width = Math.max(origin.w, ...blocks.map((block) => block.inner.w + 2 * block.side));
    const at = new Map();
    let [x, y, tallest] = [origin.x, origin.y, 0];

    for (const { laid, inner, side, head } of blocks) {
        if (x > origin.x && x - origin.x + inner.w + 2 * side > width) {
            [x, y, tallest] = [origin.x, y + tallest + TIDY_GAP.y * 2, 0];
        }

        const dx = upToUnit(x + side - inner.x);
        const dy = upToUnit(y + head - inner.y);

        for (const [id, spot] of laid) {
            at.set(id, { x: spot.x + dx, y: spot.y + dy });
        }

        x = inner.x + dx + inner.w + side + TIDY_GAP.x;
        tallest = Math.max(tallest, inner.y + dy + inner.h + side - y);
    }

    return at;
}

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
 * a family brought to its session. When they make `near` the grid's main card, what it reaches over now is put by it
 * again (`moved`). Throws when `near` is not on that grid.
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

    // Made the main card by them, it is larger (PP-719): what it reaches over now (its first card, beside it as it was)
    // stands by it again first, nearest first, so its crew still stands three right, three left (PP-737).
    const centre = (box) => ({ x: box.x + box.w / 2, y: box.y + box.h / 2 });
    const away = (box) => Math.hypot(centre(box).x - centre(by).x, centre(box).y - centre(by).y);
    const under = hub === near && hub !== laid.hub ? boxes.filter((box) => box.id !== near && !ids.includes(box.id) && overlapping(box, by)).toSorted((a, b) => away(a) - away(b)) : [];
    const taken = boxes.filter((box) => !ids.includes(box.id) && !under.includes(box));
    const again = spotsBy(by, under.map((box) => box.id), sizeOf, taken);
    const put = spotsBy(by, ids, sizeOf, taken);
    const { ops, undo } = addOps(all, place, put);

    return again.length === 0
        ? { put, moved: [], ops, undo }
        : { put, moved: again, ops: [...ops, { place, put: again }], undo: [...undo, { place, put: under.map((box) => ({ id: box.id, x: box.x, y: box.y })) }] };
}
