// What the Grid shows (PP-701), from what `host.sessions.list` gives (PP-706): which sessions are cards on a grid (only
// those the owner put there), how Kuro looks on each, the lines between them, and the changes to the grids' places with
// what undoes them. Pure, so a test imports it (`test/grid.test.ts`).
//
// Kuro's moods are Kurowire's (`kuro.ts`, MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire): awake (ready), works
// (at work), waits (for another agent), calls (needs you), glad (an answer not seen yet), asleep (settled, or a subagent
// done) and hurt (failed).

export const MOODS = ["awake", "works", "waits", "calls", "glad", "asleep", "hurt"];

/** The grid of the sessions in no board; each board has its own, `project:<KEY>`. */
export const LOOSE = "loose";

/** How long a finished subagent stays a card after it last did something. */
export const AGENT_SHOWN_MS = 3_600_000;
/** How long a message one session sent another draws a line between them. */
export const SEND_SHOWN_MS = 30 * 60_000;
/** How long a line says its task was answered, green, before it calms down (PP-738): Kurowire's `SHOWS` (`links/pulses.tsx`). */
export const ANSWERED_MS = 2600;

/** A grid's id: `loose`, or `project:<KEY>`. */
export const PLACE = /^(loose|project:[A-Z][A-Z0-9]{1,5})$/;
/**
 * A card: a session's (`s<id>`), a subagent's (`a<id>`), a note's (`n<n>`, PP-702), a session's subagents' cell (`c<id>`,
 * PP-712), or a cell of sessions given one goal (`g<n>`, PP-723).
 */
export const CARD_ID = /^[sancg][1-9][0-9]{0,11}$/;

export const sessionCard = (id) => `s${id}`;
export const agentCard = (id) => `a${id}`;
/** A session's subagents, as one card (PP-712). */
export const cellCard = (id) => `c${id}`;

/** The notes on a grid: those with a place there. */
export const notesOn = (spots = {}) => Object.keys(spots).filter((id) => id.startsWith("n"));

/** The grid a session belongs with: its board's, or the shared one (where "Add sessions" lists it first). */
export const placeOf = (entry) => (entry.board === undefined ? LOOSE : `project:${entry.board.key}`);

/** A board's key from its grid's id ("PP" from "project:PP"); null for the shared grid. */
export const boardOf = (place) => (place.startsWith("project:") ? place.slice("project:".length) : null);

/** The sessions on a grid: those with a place there (`spots`: that grid's places, by card). */
export const membersOf = (spots = {}) => new Set(Object.keys(spots).filter((id) => id.startsWith("s")).map((id) => Number(id.slice(1))));

/** The grid a session is on, if any (`all`: every grid's places, by grid): a session is on one grid at most. */
export const gridOf = (all, sessionId) => Object.keys(all ?? {}).find((place) => all[place]?.[sessionCard(sessionId)] !== undefined);

const sessionsOf = (entries) => entries.filter((entry) => entry.kind === "session");

/**
 * The grids there are: one for each board that has sessions or cards, by its name, then the shared one; with how many
 * sessions are on each (`all`: every grid's places; archived sessions do not count).
 */
export function placesOf(entries, all = {}) {
    const shown = new Map(sessionsOf(entries).filter((entry) => entry.state !== "archived").map((entry) => [entry.id, entry]));
    const count = (place) => [...membersOf(all[place])].filter((id) => shown.has(id)).length;
    const boards = new Map();

    for (const entry of shown.values()) {
        const place = placeOf(entry);

        if (place !== LOOSE && !boards.has(place)) {
            boards.set(place, { id: place, title: entry.board.title || entry.board.key, count: count(place) });
        }
    }

    for (const place of Object.keys(all)) {
        if (place !== LOOSE && !boards.has(place) && count(place) > 0) {
            boards.set(place, { id: place, title: boardOf(place), count: count(place) });
        }
    }

    return [...[...boards.values()].sort((a, b) => a.title.localeCompare(b.title)), { id: LOOSE, title: null, count: count(LOOSE) }];
}

const working = (entry) => entry.state === "working" || entry.state === "limited";
const waiting = (entry) => entry.state === "waiting-approval" || entry.state === "waiting-interview";

/** Whether Pi works in a session itself: a run, a request held for a limit, or its subagents. */
const atWork = (entry) => working(entry) || (entry.subagents?.working ?? 0) + (entry.subagents?.waiting ?? 0) > 0;

/**
 * The sessions that wait for sessions they started, at any depth, which are at work (`sessions.js` linkedAtWork,
 * PP-337): their Kuro waits.
 */
export function linkedAtWork(entries) {
    const byId = new Map(sessionsOf(entries).map((entry) => [entry.id, entry]));
    const out = new Set();

    for (const entry of byId.values()) {
        if (entry.state === "archived" || !atWork(entry)) {
            continue;
        }

        for (let parent = entry.startedFrom; parent !== undefined && !out.has(parent); parent = byId.get(parent)?.startedFrom) {
            out.add(parent);
        }
    }

    return out;
}

/**
 * How Kuro looks on a card. A session, the first that holds: a call waits for you (an approval or Pi's questions), Pi at
 * work (a request held for a limit counts), its subagents or the sessions it started at work while it waits for them,
 * settled, failed, an answer you have not seen (`unseen`, this browser's), ready. A subagent: a call waits, at work,
 * failed, stopped or done (glad while its report is on its way).
 */
export function moodOf(entry, { unseen = false, linkedWork = false } = {}) {
    if (waiting(entry)) {
        return "calls";
    }

    if (working(entry)) {
        return "works";
    }

    if (entry.kind === "subagent") {
        return entry.state === "failed" ? "hurt" : entry.reporting ? "glad" : "asleep";
    }

    if ((entry.subagents?.working ?? 0) + (entry.subagents?.waiting ?? 0) > 0 || linkedWork) {
        return "waits";
    }

    if (entry.state === "settled" || entry.state === "archived") {
        return "asleep";
    }

    if (entry.state === "failed") {
        return "hurt";
    }

    return unseen ? "glad" : "awake";
}

/** Whether a subagent is still a card: at work, waiting, reporting, or within the hour after it last did something. */
export const agentShown = (entry, now) => working(entry) || waiting(entry) || entry.reporting === true || now - (entry.lastActivityAt ?? 0) < AGENT_SHOWN_MS;

/**
 * The sessions' cards on a grid: the sessions put on it (`members`, ids; archived ones are not shown), each with the card
 * it hangs from (`parent`), which it is placed near: a fork's origin, a started session's starter, a task session's board
 * main session. Their subagents are not cards: each session's are one cell (`cellsOf`, PP-712).
 */
export function cardsOf(entries, members) {
    const mine = sessionsOf(entries).filter((entry) => entry.state !== "archived" && members.has(entry.id));
    const ids = new Set(mine.map((entry) => entry.id));
    const leads = new Map(mine.filter((entry) => entry.board?.role === "lead").map((entry) => [entry.board.key, entry.id]));
    const toCard = (id) => (ids.has(id) ? sessionCard(id) : undefined);
    const cards = [];

    // Oldest first, so what came first is placed first and the rest stand by it.
    for (const entry of mine.toSorted((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id - b.id)) {
        const lead = entry.board?.role === "task" ? leads.get(entry.board.key) : undefined;
        const parent =
            (entry.forkOf === undefined ? undefined : toCard(entry.forkOf)) ??
            (entry.startedFrom === undefined ? undefined : toCard(entry.startedFrom)) ??
            (entry.ranBy === undefined ? undefined : toCard(entry.ranBy)) ??
            (lead !== undefined && lead !== entry.id ? sessionCard(lead) : undefined);

        cards.push({ id: sessionCard(entry.id), entry, ...(parent === undefined ? {} : { parent }) });
    }

    return cards;
}

/**
 * Each session's subagents on a grid as one cell (PP-712, Kurowire's cells): led by its session, a row for each subagent
 * still shown (`agentShown`), oldest first; none for a session whose subagents are folded behind it (`folded`, session
 * ids). By the order of the sessions' cards. `now`: the server's clock.
 */
export function cellsOf(entries, members, { now, folded = new Set() }) {
    const byLead = new Map();

    for (const entry of entries) {
        if (entry.kind === "subagent" && members.has(entry.parent) && !folded.has(entry.parent) && agentShown(entry, now)) {
            byLead.set(entry.parent, [...(byLead.get(entry.parent) ?? []), entry]);
        }
    }

    return cardsOf(entries, members)
        .filter((card) => byLead.has(card.entry.id))
        .map((card) => ({
            id: cellCard(card.entry.id),
            lead: card.entry.id,
            parent: card.id,
            members: byLead.get(card.entry.id).toSorted((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id - b.id),
        }));
}

/** How a cell does, from its members: one calls for you, at work, failed, glad of a report, else all asleep. */
export function cellMood(members) {
    const moods = new Set(members.map((entry) => moodOf(entry)));

    return ["calls", "works", "hurt", "glad"].find((mood) => moods.has(mood)) ?? "asleep";
}

/**
 * What a session's card says of the subagents folded behind it, or that could be: how many there are as cards would
 * show them, and how many of them work, call for you, or failed (marks on its fold button). By session id.
 */
export function foldsOf(entries, members, now) {
    const folds = new Map();

    for (const entry of entries) {
        if (entry.kind !== "subagent" || !members.has(entry.parent) || !agentShown(entry, now)) {
            continue;
        }

        const fold = folds.get(entry.parent) ?? { count: 0, works: 0, calls: 0, hurt: 0 };
        const mood = moodOf(entry);

        fold.count += 1;
        fold[mood] = (fold[mood] ?? 0) + 1;
        folds.set(entry.parent, fold);
    }

    return folds;
}

/**
 * The lines between `cards`: one a person drew between two sessions, which carries their messages (`routes`: the app's
 * lines, `{ id, a, b, replies }`, PP-702), a subagent to its session, a fork to its origin, a task session to its board's
 * main session, a task session to the session that ran its task (`run`, PP-718), a session to the one that started it, and a session to one it sent a message in the last half hour
 * (`sends`: `{ from, to, at }`, server times). One line per pair of cards, the first of these that holds; a message
 * between two cards already joined passes along their line. Then a note to each session joined to it (`notes`: the
 * notes on this grid, `{ id, links }`). A session's cell hangs from it by a subagent's line (`cells`, `cellsOf`, PP-712).
 * `alias` (PP-723): sessions drawn as a row of another card (a cell of sessions, `g<n>`), by session id: their lines go to
 * that card, and none goes between two of its rows.
 */
export function linesOf(cards, sends = [], now = Date.now(), routes = [], notes = [], cells = [], alias = new Map()) {
    const byId = new Map([...cards.map((card) => [card.entry.id, card.id]), ...alias]);
    const lines = [];
    const pairs = new Set();
    const add = (kind, from, to, more = {}) => {
        if (from === undefined || to === undefined || from === to) {
            return;
        }

        const pair = [from, to].sort().join("|");

        if (!pairs.has(pair)) {
            pairs.add(pair);
            lines.push({ id: `${kind}:${from}:${to}`, kind, from, to, ...more });
        }
    };
    const leads = new Map(cards.filter((card) => card.entry.board?.role === "lead").map((card) => [card.entry.board.key, byId.get(card.entry.id)]));

    for (const route of routes) {
        add("route", byId.get(route.a), byId.get(route.b), { line: route.id, replies: route.replies === true, a: route.a, b: route.b });
    }

    for (const cell of cells) {
        add("subagent", cell.id, cell.parent);
    }

    for (const card of cards) {
        if (card.entry.forkOf !== undefined) {
            add("fork", byId.get(card.entry.id), byId.get(card.entry.forkOf));
        }
    }

    for (const card of cards) {
        if (card.entry.board?.role === "task") {
            add("task", byId.get(card.entry.id), leads.get(card.entry.board.key));
        }
    }

    // A task session to the session that ran its task and hears its reports (PP-718), when that is not its board's lead.
    for (const card of cards) {
        if (card.entry.ranBy !== undefined) {
            add("run", byId.get(card.entry.id), byId.get(card.entry.ranBy));
        }
    }

    for (const card of cards) {
        if (card.entry.startedFrom !== undefined) {
            add("started", byId.get(card.entry.id), byId.get(card.entry.startedFrom));
        }
    }

    for (const send of sends) {
        if (now - send.at < SEND_SHOWN_MS) {
            add("send", byId.get(send.from), byId.get(send.to));
        }
    }

    for (const note of notes) {
        for (const session of note.links ?? []) {
            add("note", note.id, byId.get(session), { session });
        }
    }

    return lines;
}

/** Whether a message went between two sessions, either way. */
export const between = (message, a, b) => (message.from === a && message.to === b) || (message.from === b && message.to === a);

/**
 * A line's words (PP-702, Kurowire's labels): the newest message along a drawn line, as the line shows it: one on its way
 * or at work (blue, outgoing), answered lately (green, "Answered"), or one that ended without an answer. `messages`: the
 * app's, oldest first. Null when nothing went along it. A line cut and drawn again keeps what went between the two.
 */
export function labelOf(line, messages) {
    if (line.kind !== "route") {
        return null;
    }

    const along = messages.filter((message) => between(message, line.a, line.b));
    const last = along.at(-1);

    if (last === undefined) {
        return null;
    }

    const out = along.filter((message) => ["waiting", "delivering", "delivered"].includes(message.state));
    const tone = last.state === "answered" ? "answered" : ["waiting", "delivering", "delivered"].includes(last.state) ? "out" : ["failed", "stopped"].includes(last.state) ? "ended" : "sent";

    return { tone, message: last, waiting: out.filter((message) => message.state === "waiting").length, from: last.from, to: last.to };
}

/** The line a message from one session to another passes along, if both are cards here: its id, and whether it runs backward. */
export function lineOfSend(lines, cards, send) {
    const from = cards.find((card) => card.entry.id === send.from)?.id;
    const to = cards.find((card) => card.entry.id === send.to)?.id;
    const line = lines.find((each) => (each.from === from && each.to === to) || (each.from === to && each.to === from));

    return line === undefined || from === undefined || to === undefined ? undefined : { id: line.id, backward: line.from !== from };
}

/**
 * The sessions one may add to a grid ("Add sessions you have…"): every session not archived and not on it already, those
 * of the grid's own board (or of no board, for the shared grid) first, then the newest; each saying the grid it is on
 * now, if another (adding it moves it: a session is on one grid at most).
 */
export function candidatesOf(entries, place, all) {
    return sessionsOf(entries)
        .filter((entry) => entry.state !== "archived" && all?.[place]?.[sessionCard(entry.id)] === undefined)
        .map((entry) => ({ entry, on: gridOf(all, entry.id) ?? null, here: placeOf(entry) === place }))
        .sort((a, b) => Number(b.here) - Number(a.here) || (b.entry.lastActivityAt ?? 0) - (a.entry.lastActivityAt ?? 0));
}

/**
 * Changes to the grids' places, as the server takes them: `{ place, put: [{ id, x, y }] }` or `{ place, remove: [id] }`.
 * Putting sessions on `place` (`adds`: their cards and spots) takes them off any other grid first; the answer has the
 * changes, and the ones that undo them, to keep for Undo.
 */
export function addOps(all, place, adds) {
    const ops = [];
    const undo = [{ place, remove: adds.map((add) => add.id) }];
    const elsewhere = new Map();

    for (const add of adds) {
        for (const [other, spots] of Object.entries(all ?? {})) {
            if (other !== place && spots[add.id] !== undefined) {
                elsewhere.set(other, [...(elsewhere.get(other) ?? []), { id: add.id, ...spots[add.id] }]);
            }
        }
    }

    for (const [other, was] of elsewhere) {
        ops.push({ place: other, remove: was.map((each) => each.id) });
        undo.push({ place: other, put: was });
    }

    ops.push({ place, put: adds });

    return { ops, undo };
}

/** Taking cards off `place`: the changes, and the ones that put them back where they stood. */
export function removeOps(all, place, ids) {
    const spots = all?.[place] ?? {};
    const was = ids.filter((id) => spots[id] !== undefined).map((id) => ({ id, x: spots[id].x, y: spots[id].y }));

    return { ops: [{ place, remove: was.map((each) => each.id) }], undo: [{ place, put: was }] };
}

/**
 * The grids' places after `ops` (`applyOps`): what this device shows at once, and what the server keeps. A session put on
 * a grid leaves every other grid (one grid at most), whatever the ops say.
 */
export function applyOps(all, ops) {
    const next = { ...(all ?? {}) };

    for (const op of ops) {
        const spots = { ...(next[op.place] ?? {}) };

        for (const id of op.remove ?? []) {
            delete spots[id];
        }

        for (const put of op.put ?? []) {
            spots[put.id] = { x: put.x, y: put.y };

            if (put.id.startsWith("s") || put.id.startsWith("n")) {
                for (const [other, theirs] of Object.entries(next)) {
                    if (other !== op.place && theirs[put.id] !== undefined) {
                        const { [put.id]: _gone, ...rest } = theirs;

                        next[other] = rest;
                    }
                }
            }
        }

        next[op.place] = spots;
    }

    return next;
}

/**
 * The changes that undo `ops` on the grids' places `all` (PP-705: what Pi changed, kept for the person's Undo): each card
 * they touched goes back where it stood, on whichever grid that was, and one that stood nowhere comes off again. Taking
 * off comes first, so a session put back on its old grid is on that one only.
 */
export function inverseOps(all, ops) {
    const before = all ?? {};
    const after = applyOps(before, ops);
    const touched = [...new Set(ops.flatMap((op) => [...(op.put ?? []).map((put) => put.id), ...(op.remove ?? [])]))];
    const places = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    const removes = [];
    const puts = [];

    for (const place of places) {
        const [was, now] = [before[place] ?? {}, after[place] ?? {}];
        const remove = touched.filter((id) => now[id] !== undefined && was[id] === undefined);
        const put = touched.filter((id) => was[id] !== undefined && (now[id] === undefined || now[id].x !== was[id].x || now[id].y !== was[id].y)).map((id) => ({ id, ...was[id] }));

        if (remove.length > 0) {
            removes.push({ place, remove });
        }

        if (put.length > 0) {
            puts.push({ place, put });
        }
    }

    return [...removes, ...puts];
}

/**
 * Session `id`'s family (PP-705, the owner's 2026-12-30: one call puts them on the grid, so their lines show; PP-718's
 * auto-join and its count on a card read it too): its forks and the sessions it started, the one it was forked from or
 * started by, the task sessions it ran (task_run) and the session that ran its task (PP-718, `ranBy`), and, for a board's
 * main session, the board's task sessions (for a task session, its board's main session). The same relations its lines
 * are drawn from (`cardsOf`, `linesOf`). None archived; oldest first.
 */
export function familyOf(entries, id) {
    const sessions = sessionsOf(entries).filter((entry) => entry.state !== "archived");
    const me = sessions.find((entry) => entry.id === id);

    if (me === undefined) {
        return [];
    }

    const key = me.board?.key;
    const family = sessions.filter(
        (entry) =>
            entry.id !== id &&
            (entry.forkOf === id ||
                entry.startedFrom === id ||
                entry.id === me.forkOf ||
                entry.id === me.startedFrom ||
                entry.ranBy === id ||
                entry.id === me.ranBy ||
                (key !== undefined && entry.board?.key === key && ((me.board.role === "lead" && entry.board.role === "task") || (me.board.role === "task" && entry.board.role === "lead")))),
    );

    return family.toSorted((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id - b.id).map((entry) => entry.id);
}

/**
 * Why a session is linked to another (`linkedOff`): its fork or origin, one it started or its starter, a task session it
 * ran or the session that ran its task (PP-718), its board's task session or main session, a message lately.
 */
export const LINKS = ["fork", "origin", "started", "starter", "ran", "runner", "task", "lead", "sent"];

/**
 * The sessions linked to each session on grid `place` that are not on it (PP-718, a card's "+N linked"): its family as
 * `familyOf` has it (forks and origin, the sessions it started and its starter, its board's task sessions or main
 * session), then those it messaged or was messaged by in the last half hour (`sends`, server times), none archived. By
 * session id, only those with some: `{ id, why, on }`, oldest first and those only messaged last, `why` one of `LINKS`
 * (the first that holds) and `on` the grid it is on now (putting it here moves it) or null. Each relation is read once,
 * not once a card.
 */
export function linkedOff(entries, all, place, sends = [], now = Date.now()) {
    const sessions = sessionsOf(entries).filter((entry) => entry.state !== "archived");
    const byId = new Map(sessions.map((entry) => [entry.id, entry]));
    const members = membersOf(all?.[place]);
    const found = new Map();
    const add = (from, to, why) => {
        if (from === to || !members.has(from) || members.has(to) || !byId.has(from) || !byId.has(to)) {
            return;
        }

        const links = found.get(from) ?? new Map();

        if (!links.has(to)) {
            links.set(to, why);
        }

        found.set(from, links);
    };
    const boards = new Map();

    for (const entry of sessions.toSorted((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0) || a.id - b.id)) {
        if (entry.forkOf !== undefined) {
            add(entry.forkOf, entry.id, "fork");
            add(entry.id, entry.forkOf, "origin");
        }

        if (entry.startedFrom !== undefined) {
            add(entry.startedFrom, entry.id, "started");
            add(entry.id, entry.startedFrom, "starter");
        }

        if (entry.ranBy !== undefined) {
            add(entry.ranBy, entry.id, "ran");
            add(entry.id, entry.ranBy, "runner");
        }

        if (entry.board !== undefined) {
            const board = boards.get(entry.board.key) ?? { leads: [], tasks: [] };

            (entry.board.role === "lead" ? board.leads : board.tasks).push(entry.id);
            boards.set(entry.board.key, board);
        }
    }

    for (const { leads, tasks } of boards.values()) {
        for (const lead of leads) {
            for (const task of tasks) {
                add(lead, task, "task");
                add(task, lead, "lead");
            }
        }
    }

    for (const send of sends) {
        if (now - send.at < SEND_SHOWN_MS) {
            add(send.from, send.to, "sent");
            add(send.to, send.from, "sent");
        }
    }

    return new Map(
        [...found].map(([id, links]) => [
            id,
            [...links]
                .toSorted(([a, whyA], [b, whyB]) => Number(whyA === "sent") - Number(whyB === "sent") || (byId.get(a).createdAt ?? 0) - (byId.get(b).createdAt ?? 0) || a - b)
                .map(([other, why]) => ({ id: other, why, on: gridOf(all, other) ?? null })),
        ]),
    );
}

/** How many of a card's ways elsewhere are named under it before a "+N" (Kurowire's `NAMED`, `cards/stubs.tsx`). */
export const STUBS_NAMED = 4;
/**
 * How far, in grid units, a linked card in the same sector stands from a card, edge to edge, to count as beyond its
 * neighbourhood (PP-745): more than the width of a view at near zoom on a laptop, so it is never in sight with it.
 */
export const STUB_FAR = 1600;
/** The lines that make a way there: every line a card has for good, not a message's for half an hour, nor a note's. */
const STUB_KINDS = new Set(["route", "subagent", "fork", "task", "run", "started"]);

/**
 * Each card's ways to the cards it is linked to out of sight (PP-745), ported from Kurowire ef20b2c `cards/stubs.tsx`
 * `stubsOf` (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire), which names the agents and cells in other sectors:
 * here the grid's sectors are frames on one map, so also a card hidden on the grid and one in the same sector farther
 * than `far` (edge to edge). `lines`: `linesOf`'s over every card, hidden ones too; `sectorOf`: a card's sector, if any;
 * `hidden`: whether a card does not show; `boxOf`: a card's box. By card, only those with some, in the lines' order:
 * `{ id, why, sector }`, `why` `hidden` (a tap shows it), `sector` (another sector, or none while it is in one) or
 * `far`, and `sector` the other card's sector or null. No ways from a card that does not show.
 */
export function stubsOf(lines, { sectorOf, hidden, boxOf, far = STUB_FAR }) {
    const found = new Map();
    const gap = (a, b) => Math.hypot(Math.max(0, b.x - (a.x + a.w), a.x - (b.x + b.w)), Math.max(0, b.y - (a.y + a.h), a.y - (b.y + b.h)));
    const add = (from, to) => {
        if (hidden(from) || found.get(from)?.some((each) => each.id === to)) {
            return;
        }

        const [mine, theirs] = [sectorOf(from) ?? null, sectorOf(to) ?? null];
        const [a, b] = [boxOf(from), boxOf(to)];
        const why = hidden(to) ? "hidden" : mine !== theirs ? "sector" : a !== undefined && b !== undefined && gap(a, b) > far ? "far" : undefined;

        if (why !== undefined) {
            found.set(from, [...(found.get(from) ?? []), { id: to, why, sector: theirs }]);
        }
    };

    for (const line of lines) {
        if (STUB_KINDS.has(line.kind)) {
            add(line.from, line.to);
            add(line.to, line.from);
        }
    }

    return found;
}

/**
 * The cards hidden on grid `place` (PP-718: the person keeps them there, with their places, but does not see them or
 * their lines; `hidden` theirs, by grid): those still on it.
 */
export const hiddenOn = (hidden, all, place) => new Set((hidden?.[place] ?? []).filter((id) => all?.[place]?.[id] !== undefined));

/** Whether a card is hidden (`hidden`, `hiddenOn`'s): a session's card that is, and its subagents' cell with it. */
export const isHidden = (hidden, card) => hidden.has(card.id) || (card.id.startsWith("c") && hidden.has(card.parent));

/**
 * Ops as a browser sent them, checked (`grid.ts` takes only these): a list of 1 to 50 of `{ place, put?, remove? }`, each
 * place a grid's id, each card's id `s<n>`, `a<n>`, `c<n>` or `n<n>`, each spot whole numbers within a million of the middle. Answers
 * them clean, or throws saying what is wrong.
 */
export function checkOps(ops) {
    if (!Array.isArray(ops) || ops.length === 0 || ops.length > 50) {
        throw new Error("Give 1 to 50 changes: { place, put: [{ id, x, y }] } or { place, remove: [id] }.");
    }

    return ops.map((op) => {
        if (typeof op?.place !== "string" || !PLACE.test(op.place)) {
            throw new Error("A grid is loose (the sessions in no board) or project:<KEY> (a board's).");
        }

        const put = (op.put ?? []).map((each) => {
            const [x, y] = [Number(each?.x), Number(each?.y)];

            if (!CARD_ID.test(String(each?.id)) || !Number.isFinite(x) || !Number.isFinite(y) || Math.abs(x) > 1e6 || Math.abs(y) > 1e6) {
                throw new Error("A card put on a grid is { id: s<session>, a<subagent>, c<session's cell>, g<cell> or n<note>, x, y } within a million of the middle.");
            }

            return { id: String(each.id), x: Math.round(x), y: Math.round(y) };
        });
        const remove = (op.remove ?? []).map((id) => {
            if (!CARD_ID.test(String(id))) {
                throw new Error("A card taken off a grid is s<session>, a<subagent>, c<session's cell>, g<cell> or n<note>.");
            }

            return String(id);
        });

        if (put.length + remove.length > 500) {
            throw new Error("At most 500 cards a change.");
        }

        return { place: op.place, ...(put.length === 0 ? {} : { put }), ...(remove.length === 0 ? {} : { remove }) };
    });
}

/** How long a step goes before its card says how long it takes (Kurowire: one that hangs shows its time). */
export const STUCK_MS = 60_000;

/**
 * The step a card is at (a subagent's own `step`, server times), and since when, and whether it has gone on past a
 * minute (`stuck`). `now`, `toLocal`: the clock and how a server time becomes this device's.
 */
export function stepOf(entry, now, toLocal = (ms) => ms) {
    if (!working(entry) || entry.step?.text === undefined) {
        return null;
    }

    const since = entry.step.at === undefined ? undefined : toLocal(entry.step.at);

    return { text: entry.step.text, since, stuck: since !== undefined && now - since > STUCK_MS };
}

/** How long a plan all done shows once its session is through (PP-742, Kurowire's `LINGERS`, `glance/plans.ts`). */
export const PLAN_LINGERS = 6000;
/** The moods of one still on its work: it works, waits on another, or asks the person. */
const ON_IT = new Set(["works", "waits", "calls"]);

/**
 * Whether a session said that there is more to do than it did, and nothing since (PP-742, Kurowire's `isPartly`): its
 * pill says Answered, not Done, once it has answered.
 */
export const isPartly = (plan) => plan !== null && plan !== undefined && plan.done < plan.steps.length;

/**
 * How a session's plan stands (PP-742, ported from Kurowire ef20b2c's `standingOf`, `glance/plans.ts`; MIT, (c) 2026
 * Aleksandr Pasevin): never more than Pi said of it. `entry.plan` as the server keeps it (`{ steps, done, at }`, server
 * times), `mood` its card's (`moodOf`). Answers null without a plan, else `{ steps, done, at, until, look }`: `look`
 * `goes` (it is at the next step), `waits` (on another, or on the person), `done` (all are), `old` (so it was when it
 * last said, and it is through: grey, with how long ago); `until` when it goes (Infinity: nothing says so), a plan all
 * done `PLAN_LINGERS` after its session is through. `toLocal` makes a server time this device's.
 */
export function planOf(entry, mood, toLocal = (ms) => ms) {
    const plan = entry.plan;

    if (plan === undefined || plan === null || !Array.isArray(plan.steps) || plan.steps.length === 0) {
        return null;
    }

    const busy = ON_IT.has(mood);
    const done = Math.min(plan.done, plan.steps.length);
    const isDone = done >= plan.steps.length;
    const at = toLocal(plan.at);
    const answeredAt = entry.endedAt ?? entry.answeredAt;
    const until = isDone && !busy ? Math.max(at, answeredAt === undefined ? 0 : toLocal(answeredAt)) + PLAN_LINGERS : Number.POSITIVE_INFINITY;
    const look = isDone ? "done" : !busy ? "old" : mood === "works" ? "goes" : "waits";

    return { steps: plan.steps, done, at, until, look };
}

/** The step a plan is at, as its line says it (Kurowire's `stepOf`): all done, or the next one. */
export const planStep = (plan) => (plan.look === "done" ? null : (plan.steps[plan.done] ?? ""));

/** Who makes a model, by its id: its mark beside a card's name (Kurowire shows the maker of each agent's model). */
export function makerOf(model) {
    const id = String(model ?? "").toLowerCase();
    const makers = [
        ["anthropic", /claude|opus|sonnet|haiku|anthropic/],
        ["openai", /gpt|codex|\bo[1-9]\b|o[1-9]-|openai|chatgpt/],
        ["google", /gemini|gemma|google/],
        ["xai", /grok|xai/],
        ["deepseek", /deepseek/],
        ["qwen", /qwen/],
        ["moonshot", /kimi|moonshot/],
        ["zhipu", /glm|zhipu/],
        ["mistral", /mistral|codestral|devstral/],
        ["meta", /llama|meta/],
    ];

    return makers.find(([, test]) => test.test(id))?.[0] ?? null;
}

/**
 * A model's name as a card's head says it (PP-712, Kurowire's "Opus 5.6"): without its provider, its maker's family name
 * or its date, numbers joined with dots ("claude-opus-4-5-20251101" is "Opus 4.5").
 */
export function shortModel(model) {
    const name = String(model ?? "")
        .replace(/^[^/:]{1,24}[/:]\s*/, "")
        .replace(/[-_]\d{8}$/, "")
        .replace(/^(?:anthropic[\s-]+)?claude[\s-]+/i, "");
    const words = [];

    for (const word of name.split(/[\s_-]+/).filter(Boolean)) {
        const last = words.at(-1);

        if (/^\d{1,2}$/.test(word) && last !== undefined && /\d$/.test(last)) {
            words[words.length - 1] = `${last}.${word}`;
        } else {
            words.push(/^gpt$/i.test(word) ? "GPT" : /^\d/.test(word) ? word : word[0].toUpperCase() + word.slice(1));
        }
    }

    return words.join(" ");
}

/** How many sessions must hang from a card (forks, sessions it started or ran a task for) before it is a grid's main card by itself. */
export const HUB_LEAST = 2;

/**
 * A grid's main card (PP-719, the owner's 2026-12-30: "how do I tell the main session"): the one the person made main
 * (`main`, a card's id, when it is on the grid), else its board's main session (the oldest, if more), else the card the
 * most of the others hang from (their origin, starter, or the session that ran their task), at least `HUB_LEAST`, the
 * oldest of equals; else none. `cards`: `cardsOf`'s, oldest first. Answers `{ id, why }` (`why`: mark, lead or lines) or null.
 */
export function hubOf(cards, main = null) {
    if (main !== null && main !== undefined && cards.some((card) => card.id === main)) {
        return { id: main, why: "mark" };
    }

    const lead = cards.find((card) => card.entry.board?.role === "lead");

    if (lead !== undefined) {
        return { id: lead.id, why: "lead" };
    }

    const ids = new Set(cards.map((card) => card.entry.id));
    const counts = new Map();

    for (const { entry } of cards) {
        for (const to of new Set([entry.forkOf, entry.startedFrom, entry.ranBy])) {
            if (to !== undefined && to !== entry.id && ids.has(to)) {
                counts.set(to, (counts.get(to) ?? 0) + 1);
            }
        }
    }

    let best = null;

    for (const card of cards) {
        const count = counts.get(card.entry.id) ?? 0;

        if (count >= HUB_LEAST && count > (best?.count ?? 0)) {
            best = { id: card.id, count };
        }
    }

    return best === null ? null : { id: best.id, why: "lines" };
}

/** Whether a session's card steps back (PP-719): it is done for now (settled, Kuro asleep), not at work, asking, failed or with an answer unseen. */
export const finished = (mood) => mood === "asleep";

/**
 * The session cards on a grid that are done for now (`finished`), but its main card (`hub`, an id or null): those
 * "Hide finished sessions" hides. `linked`: `linkedAtWork`'s (a session waiting on the ones it started is not done).
 */
export const finishedOf = (cards, linked, hub = null) =>
    cards.filter((card) => card.entry.kind === "session" && card.id !== hub && finished(moodOf(card.entry, { linkedWork: linked.has(card.entry.id) }))).map((card) => card.id);

/** A ticket's or task's short ref in a title: PP-712, RV-1. */
const REF = /\b[A-Z][A-Z0-9]{1,5}-[0-9]{1,6}\b/;

/**
 * A card's name far out (PP-719): its short ref, large (the first ticket ref in its title, PP-712, else its number,
 * #993), and the rest of its title, without the ref and what joined it ("PP-704 · Grid: background" is PP-704 and
 * "Grid: background").
 */
export function refOf(entry) {
    const title = String(entry.title ?? "");
    const found = REF.exec(title);

    if (found === null) {
        return { ref: `#${entry.id}`, words: title };
    }

    const words = `${title.slice(0, found.index)} ${title.slice(found.index + found[0].length)}`
        .replace(/\s+/g, " ")
        .replace(/^[\s·:\-–—|]+/, "")
        .trim();

    return { ref: found[0], words };
}

/** How far a sector's frame stands around its cards, and the room on top for its name (PP-723). */
export const SECTOR_PAD = 32;
export const SECTOR_HEAD = 24;

/**
 * Each sector of grid `place` as a frame around the cards of its sessions (PP-723): `sectors` the person's, by id;
 * `spots` where each card stands (a Map); `sizeOf` a card's size; `cardOf` the card a session shows as (its own, a cell's,
 * or none when it does not show). A sector none of whose sessions shows has no frame. Worked out with the model, once.
 */
export function sectorFrames(sectors, place, spots, sizeOf, cardOf) {
    return Object.entries(sectors ?? {})
        .filter(([, sector]) => sector.place === place)
        .flatMap(([id, sector]) => {
            const cards = [...new Set(sector.members.map(cardOf).filter((card) => card !== undefined))];
            const boxes = cards.flatMap((card) => {
                const at = spots.get(card);

                return at === undefined ? [] : [{ ...at, ...sizeOf(card) }];
            });

            if (boxes.length === 0) {
                return [];
            }

            const x = Math.min(...boxes.map((box) => box.x)) - SECTOR_PAD;
            const y = Math.min(...boxes.map((box) => box.y)) - SECTOR_PAD - SECTOR_HEAD;
            const right = Math.max(...boxes.map((box) => box.x + box.w)) + SECTOR_PAD;
            const bottom = Math.max(...boxes.map((box) => box.y + box.h)) + SECTOR_PAD;

            return [{ id, name: sector.name, kind: sector.kind, branch: sector.branch ?? null, folder: sector.folder, cards, x, y, w: right - x, h: bottom - y }];
        });
}

/** A card's part: a board's main session (it leads), a task session, a subagent, or a session. */
export const roleOf = (entry) => (entry.kind === "subagent" ? "subagent" : entry.board?.role === "lead" ? "lead" : entry.board?.role === "task" ? "task" : "session");
