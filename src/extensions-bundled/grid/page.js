// The Grid (PP-701, epic PP-700): the sessions the owner puts on it, as cards on an endless plane, with their subagents;
// after Kurowire's grid (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire). One grid per board and one more for
// the rest (the owner's choice, 2026-12-29); nothing is on a grid until it is put there ("Add sessions you have…", Tick
// all, one Undo), and a session is on one grid at most. Each card has Kuro's face, which says how its session does;
// lines join a subagent to its session, a fork to its origin, a task session to its board's main session, a started
// session to its starter, and two sessions that messaged each other lately, and a message passing travels its line.
//
// One finger pans, two pinch to zoom, a finger held on a card lifts it to drag (it aligns with its neighbours), a tap
// opens it; a mouse pans from the background, drags a card at once, and its wheel pans (zooms with Ctrl). On top: how
// many need you (a press flies to the next), how many run, a search that flies to a card; below: the small map, the zoom,
// Fit, Tidy, and open or collapsed cards (collapsed on a phone at first). Far out, cards show a glance. Where cards stand
// is kept per grid for each person (`host.data`, on the server); the view, the collapsed cards and the folded subagents on
// this device. The camera moves the plane by one transform without a redraw; what moves on its own goes on the app's
// clock (`motion.js`, `pocket.tick`). A drop-in (PP-706's API): everything of the app's comes through `pocket`.
//
// Ported from Kurowire ef20b2c (MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire, PP-738): a line as drawn
// (`links/line.tsx` `Line`), the work's name on it and what was just said (`links.tsx` `FlowLabels`, `links/pulses.tsx`),
// which way work flows (`links/wires.ts`), whom a card waits on (`kurowire.ts` `doing`), and its pill's word (`pillOf`).
// PP-739, from Kurowire ef20b2c's 300 agents (0.18.0): what is on each card by how large it is on the screen and whether
// it is in sight, decided as the view rests (`stores/sight.ts`, `sight.js`), the cards in a part of the grid found by
// where they stand (`geometry.js` `indexOf`), and the most conversations at once (`stores/awake.ts` `MOST`).
// PP-740, from Kurowire ef20b2c's phone (0.18.0, `phone/`): on a phone a tap opens a card over the whole screen, a swipe
// goes to the next in the grid's order, and back leads to the map where it was (`inside.js`). PP-741, from the same
// (`phone/line.tsx`, `phone/phone.tsx` `useRound`, `sheets/`): "N for you" at the thumb's foot goes into the first who
// has something for you and round the others, and every box is a sheet from below (`sheet.js`).
// PP-724, from Kurowire ef20b2c (`rail/`, `merged.ts`, `grid/git.ts`, `controls/sector-bar.tsx`, `dialogs/merge.tsx`):
// the sectors as a list of cards (a column on a desktop, chips on a phone) saying who works on what, whom they wait on,
// what needs you, what is ready and how far, with how each branch stands (`rail.js`, `story.js`), read from git when the
// grid opens, when a session there is done, and now and then; Merge… with what it would bring; a card dropped into
// another sector's frame moves there (asked first while it works).
// PP-745, from Kurowire ef20b2c (`cards/stubs.tsx`, `cards/stubs.module.css`, `grid/view.ts` `show`): under a card, a
// way to each card it is linked to out of sight (another sector, hidden, far off), four named and "+N" for the rest; a
// press flies there (a hidden one shows first, with Undo). Drawn from 40 % up.
import {
    allWithin,
    boundsOf,
    boxesIn,
    CARD,
    cellSize,
    CELL_ROWS,
    centredOn,
    FAR,
    fitted,
    flightAt,
    HUB_SCALE,
    hubSize,
    indexOf,
    midpointOf,
    NEAR,
    NEAR_PHONE,
    NOTE,
    overlapping,
    pannedBy,
    pathOf,
    placeCards,
    SMALL,
    snapped,
    spotNear,
    STUBS_ZOOM,
    toGrid,
    toView,
    viewOf,
    ZOOM_MIN,
    zoomedTo,
} from "./geometry.js";
import { levelAt, sight, SLOW, SOON } from "./sight.js";
import { insidePartsOf, orderOf, placeIn } from "./inside.js";
import { hubAfter, rootsOf, sectorOfCards, spotsBy, tidiedBy } from "./arrange.js";
import { Router, routed } from "./routing.js";
import { createGestures } from "./gestures.js";
import {
    addOps,
    ANSWERED_MS,
    applyOps,
    boardOf,
    agentCard,
    candidatesOf,
    cardsOf,
    cellMood,
    cellsOf,
    finished,
    finishedOf,
    foldsOf,
    gridOf,
    hiddenOn,
    hubOf,
    isHidden,
    isPartly,
    labelOf,
    LOOSE,
    lineOfSend,
    linesOf,
    linkedAtWork,
    linkedOff,
    makerOf,
    membersOf,
    moodOf,
    notesOn,
    PLACE,
    placeOf,
    placesOf,
    planOf,
    refOf,
    removeOps,
    roleOf,
    sectorFrames,
    sessionCard,
    shortModel,
    stepOf,
    stubsOf,
} from "./model.js";
import { railPartsOf, useFresh } from "./rail.js";
import { gitFacts, storyOf } from "./story.js";
import { countWork } from "./work.js";

/** Whether the sectors' column of a desktop is folded to its icons, on this device (PP-724). */
const RAIL_FOLDED_KEY = "pi-phone.grid.rail-folded";
/** The cards whose plan shows all its steps, on this device (PP-742). */
const PLANS_OPEN_KEY = "pi-phone.grid.plans-open";
/** How long after a session there stopped working its sector's git is read (its last files may be on their way), and how often anyway (Kurowire's `AFTER`, `EVERY`). */
const GIT_AFTER_MS = 600;
const GIT_EVERY_MS = 20_000;
/** The room the sectors' column takes at a desktop's left, when it shows (PP-724): a fit keeps the cards clear of it. */
let railRoom = 0;
/** The grid this device showed last. */
export const PLACE_KEY = "pi-phone.grid.place";
/** No lines drawn yet. */
const NO_ROUTES = { lines: [], cuts: [], messages: [], held: [] };
/** No sectors or cells yet: the same object each draw, so the model is not worked out again for it. */
const NO_ITEMS = {};
/** Where the camera was on each grid, on this device. */
const cameraKey = (place) => `pi-phone.grid.camera.${place}`;
/**
 * Which cards are collapsed, on this device: every one or none (`all`), but those turned the other way (`but`), as
 * Kurowire keeps them (PP-712; PP-701 kept one switch for all, collapsed on a phone at first, under another key).
 */
const COLLAPSED_KEY = "pi-phone.grid.collapsed.2";
/**
 * The most cards that show their conversation at once, those nearest the view's middle: 3, on a phone 1 (PP-739,
 * Kurowire's `MOST`, `stores/awake.ts`); every other card near shows what it did last, its state anew each beat. The
 * server allows `MAX_TALKS`.
 */
const talksAtOnce = () => (phone.matches ? 1 : 3);
/** How far past the view, as a part of it, a card counts as in sight for its conversation: it is there as it comes. */
const TALK_MARGIN = 0.25;
/** The sessions whose subagents are folded behind them, on this device. */
const FOLDED_KEY = "pi-phone.grid.folded";
/** Whether the cards hidden on a grid show faded (PP-718: the toolbar's More › Show hidden cards), on this device. */
const SHOW_HIDDEN_KEY = "pi-phone.grid.show-hidden";
/** How much a turn of the wheel zooms with Ctrl (a pinch on a touchpad comes so), and the most one event does. */
const WHEEL = { by: 0.01, most: 60 };
/** How far past the view a card still counts as in sight (its last line is read), in view pixels. */
const MARGIN = 80;
/** How often it is looked who comes into sight while the view goes slowly (PP-739, Kurowire's `LOOK_MS`). */
const LOOK_MS = 120;
/** How long a message takes to travel its line, and a flight to a card. */
const GLOW_MS = 1100;
const FLIGHT_MS = 450;
/** How long the map is seen beside a card that grows over it, and a little (PP-740, Kurowire's `GROWN`). */
const GROWN_MS = 400;
/**
 * How long cards glide to where a change put them (PP-705): one of Pi's, another tab's, a tidy, an Undo; a card dragged
 * here stays where it was let go. Once, on the compositor (transform and opacity), never a loop.
 */
const GLIDE_MS = 420;
const GLIDE_EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** The most cards that glide at once; past that, the rest stand where they are put. */
const GLIDE_MOST = 200;
/** How near, in view pixels, a dragged card aligns with another's edge or middle. */
const SNAP = 8;

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const phone = matchMedia("(max-width: 699px)");
/**
 * What a fit keeps clear of: the chips on top, the toolbar below; on a phone, the map and the zoom over the toolbar too
 * (on a wide screen they stand at the lower right, beside it).
 */
// With the sectors' column at a desktop's left the cards go right, so a fit keeps them above the small map there too.
const room = () => (phone.matches ? { top: 64 + railRoom, right: 16, bottom: 136, left: 16 } : { top: 64, right: 32, bottom: railRoom === 0 ? 88 : 168, left: 32 + railRoom });
/** From what zoom an open card shows its conversation here. */
const nearZoom = () => (phone.matches ? NEAR_PHONE : NEAR);
/** Kept collapses as this device had them: PP-701's one switch, or Kurowire's all-but. */
const keptCollapses = () => {
    const value = kept(COLLAPSED_KEY, null);

    return { all: value?.all === true, but: new Set(Array.isArray(value?.but) ? value.but.filter((id) => typeof id === "string") : []) };
};

const kept = (key, fallback) => {
    try {
        const value = JSON.parse(localStorage.getItem(key) ?? "null");

        return value ?? fallback;
    } catch {
        return fallback;
    }
};

/** The grid to show: one asked for, else the open session's, else one with cards, else the shared one. */
function resolvePlace(id, places, entries, open) {
    if (typeof id === "string" && PLACE.test(id)) {
        return id;
    }

    const here = entries.get(open);

    return here === undefined || here.kind !== "session" ? (places.find((place) => place.count > 0)?.id ?? LOOSE) : placeOf(here);
}

/**
 * The Grid's page, of the app's Preact (`pocket`), in the Grid's own words (`say`, `sayN`), with its pieces (`parts.js`):
 * `GridPage({ close, place?, focus? })`, `place` a grid to show and `focus` a session to fly to ("See on the grid").
 */
export function gridPageOf(pocket, say, sayN, parts, act, large, sectorParts) {
    const { html, Icon, Choice, useEffect, useLayoutEffect, useMemo, useRef, useState } = pocket;
    const { AddPanel, CardMenu, Find, HiddenPanel, Kuro, LinkedPanel, PickBar, Toast, Welcome, roleWords } = parts;
    const { AgentCard, CellCard, GroupCard, Glyph, Toolbar } = large;
    const { Inside } = insidePartsOf(pocket, say, sayN, large);
    const { SectorFrame, SectorDialog, CellDialog, GuardSheet, RunningSheet } = sectorParts;
    const { SectorRail, SectorSheet, MergeSheet } = railPartsOf(pocket, say, sayN);
    const { PressMenu, NewSession, SendDialog, Confirm, LineSheet, Activity, NoteCard, ConnectBar, LineLabel, tellWords, piToast } = act;
    const t = say;
    const tn = sayN;
    const serverNow = () => pocket.serverNow();
    /** A time of the server's as this device's clock has it. */
    const toLocal = (ms) => ms - (pocket.serverNow() - Date.now());
    const failed = (error) => pocket.notify("error", error.message);

/** Kuro's mood in words, as a card says it beside the face. */
const moodWords = (mood, agent) =>
    ({
        awake: t("Ready"),
        works: t("At work"),
        waits: t("Waiting for another agent"),
        calls: t("Needs you"),
        glad: t("Answer not seen"),
        asleep: agent ? t("Done") : t("Asleep"),
        hurt: t("Failed"),
    })[mood];

/** Kuro's mood in a word or two, as a card's head says it in its pill (Kurowire's Ready, Waiting, Running, Done). */
const pillWords = (mood) =>
    ({
        awake: t("Ready"),
        works: t("Running"),
        waits: t("Waiting"),
        calls: t("Needs you"),
        // An answer not seen yet is Done with a dot (Kurowire's `pillOf`: answered).
        glad: t("Done"),
        asleep: t("Done"),
        hurt: t("Failed"),
    })[mood];

/** The lines that join kin (PP-738): what runs at one end is a task of the other's, and its title goes on the line. */
const KIN = new Set(["subagent", "fork", "task", "run", "started", "send"]);
/** The moods of one at work on a task: its line is lit and says the task. */
const AT_WORK = new Set(["works", "waits", "calls"]);
/** What has something for the person, the most urgent first (PP-741, Kurowire's `URGENT`): asks, failed, answered. */
const URGENT = ["calls", "hurt", "glad"];
/** The card at work on a line: a message's receiver; else the end that hangs off the other (a subagent, a fork, …). */
const workerOf = (line) => (line.kind === "send" ? line.to : line.from);

/** The subagent cards whose places were sent to keep, so each is sent once. */
const keeping = new Set();
/** Sessions whose last line was asked for, so each is asked once a page load. */
const asked = new Set();

/**
 * Each entry's face as last worked out, with what it was worked out from: an entry that did not change (the server sends
 * a new object only for one that did) keeps its face (PP-715: one session's change works out one face, not all).
 */
const faces = new WeakMap();
/** When the soonest plan shown goes (PP-742), as the last draw found it: a draw then takes it off. */
const plans = { next: Number.POSITIVE_INFINITY };

/** What a card says, worked out again only as its entry, its mood, its last line or its session's title changed. */
function faceFor(entry, { mood, lines, parent }) {
    const line = entry.lastLine ?? lines[entry.id];
    const key = `${mood}\0${line ?? ""}\0${parent?.title ?? ""}\0${pocket.language()}`;
    const kept = faces.get(entry);

    if (kept?.key === key) {
        return kept.face;
    }

    const face = faceOf(entry, { mood, line, parent });

    faces.set(entry, { key, face });

    return face;
}

/**
 * A card's time, worked out at each draw: the step it is at, whether it went on past a minute, and how long it works or
 * since when it rests (a step's time once it has gone on past a minute).
 */
function timeOf(entry, now) {
    const busy = entry.state === "working" || entry.state === "limited";
    const step = stepOf(entry, now, toLocal);

    return {
        step: step === null ? undefined : step.text,
        stuck: step?.stuck === true,
        time:
            step?.stuck === true
                ? pocket.formatDuration(now - step.since)
                : busy && entry.startedAt !== undefined
                  ? pocket.formatDuration(Math.max(0, now - toLocal(entry.startedAt)))
                  : entry.lastActivityAt === undefined
                    ? ""
                    : pocket.formatAgo(toLocal(entry.lastActivityAt)),
    };
}

/**
 * A card's plan as it shows now (PP-742, `planOf`): null without one, or once its time is up; with `ago`, how long
 * since it last said how far it is, once that is a minute (Kurowire's `ago`: "12m ago").
 */
function planFor(entry, mood, now) {
    const plan = planOf(entry, mood, toLocal);

    if (plan === null || plan.until <= now) {
        return null;
    }

    plans.next = Math.min(plans.next, plan.until);

    return { ...plan, ago: now - plan.at < 60_000 ? "" : pocket.formatAgo(plan.at) };
}

/**
 * Its pill's word and its state's, Answered where its plan has more to do (PP-742, Kurowire's `pillOf` `partly`): through,
 * its answer seen (Ready) or not (Done, new), as Kurowire's idle `answered`.
 */
const saidOf = (mood, plan, face) => (plan !== null && isPartly(plan) && (mood === "glad" || mood === "asleep" || mood === "awake") ? { pill: t("Answered"), label: t("Answered, with more of its plan to do") } : { pill: face.pill, label: face.label });

/** What a card says: its title, where it works, its model and last line; at a glance its job. */
function faceOf(entry, { mood, line, parent }) {
    countWork("face");
    const busy = entry.state === "working" || entry.state === "limited";
    const waitsFor =
        entry.state === "waiting-interview"
            ? t("Asks: {title}", { title: entry.waitingFor ?? "" })
            : entry.state === "waiting-approval"
              ? entry.waitingFor === undefined
                  ? t("Waiting for approval")
                  : t("Approve: {what}", { what: entry.waitingFor })
              : null;
    const failure = entry.state === "failed" ? (entry.failure ? t("Run failed: {why}", { why: entry.failure }) : t("The run failed")) : null;
    const agent = entry.kind === "subagent";
    // Far out, its short ref large and the rest of its title under it (PP-719).
    const { ref: short, words } = refOf(entry);

    return {
        title: entry.title,
        short,
        words,
        where: agent ? t("Subagent of {title}", { title: parent?.title ?? "" }) : [entry.machine, entry.folder].filter(Boolean).join(" · "),
        model: shortModel(entry.model),
        // Its part, as Kurowire's role badges: a board's main session or a task session, with the board's key.
        badges: entry.board === undefined ? [] : [entry.board.key, roleWords(entry.board.role)],
        maker: makerOf(entry.model),
        last: waitsFor ?? (busy ? (agent ? (entry.step?.text ?? t("Working…")) : (line ?? t("Working…"))) : (failure ?? (agent ? (entry.asked ?? "") : (line ?? "")))),
        job: waitsFor ?? failure ?? (busy ? t("Working…") : agent ? (entry.asked ?? "") : [entry.machine, entry.folder].filter(Boolean).join(" · ")),
        label: moodWords(mood, agent),
        pill: pillWords(mood, agent),
        // What its commands left running (PP-704): how many, and the first port, on a chip that opens Running now.
        ...(entry.processes === undefined
            ? {}
            : {
                  // Its first port when it has one (the count is in its label), else the count: the chip fits beside the longest state.
                  left: entry.processes.ports.length > 0 ? `:${entry.processes.ports[0]}` : String(entry.processes.count),
                  leftLabel:
                      entry.processes.ports.length > 0
                          ? tn(entry.processes.count, "{n} process left running, on {ports}: Running now", "{n} processes left running, on {ports}: Running now", { ports: entry.processes.ports.map((port) => `:${port}`).join(" ") })
                          : tn(entry.processes.count, "{n} process left running: Running now", "{n} processes left running: Running now"),
              }),
    };
}

/**
 * One line, as Kurowire's `Line` (`links/line.tsx`, ef20b2c): its light under it (a wider, fainter line, cheaper than a
 * blur), the line, and while work goes over it a dashed line flowing toward who does the work (`back`: from its end to its
 * start). The flow steps on the app's clock (`motion.js` flows), not a looping CSS animation. Made again only as what it
 * shows changes (`lineNode`, PP-738): a session's change draws its card and its own lines, a pan none.
 */
function GridLine({ id, kind, d, live, back, faded, dim }) {
    countWork("line");

    return html`<path class=${`grid-line-glow ${live ? "live" : ""} ${faded ? "faded" : ""} ${dim ? "dim" : ""}`} d=${d} /><path
            data-line=${id}
            class=${`grid-line ${kind} ${live ? "live" : ""} ${faded ? "faded" : ""} ${dim ? "dim" : ""}`}
            d=${d}
        />${live && html`<path class=${`grid-line-flow ${faded ? "faded" : ""}`} data-back=${back ? "" : undefined} d=${d} />`}`;
}

/**
 * A sector's merge (PP-724): its sheet, with the sector's branch read from git anew as it opens and while it is open
 * (with the files and commits it would bring), and the merge only once that was read.
 */
function MergeFlow({ place, id, sector, members, busy, onMerge, onClose }) {
    const [state, setState] = useState(null);
    const fresh = useFresh(pocket, () =>
        pocket.api(`sector-git?place=${encodeURIComponent(place)}&sector=${encodeURIComponent(id)}&full=1`).then(
            (answer) => {
                const next = answer.states[id] ?? null;

                setState((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
            },
            // Said where its facts would be; the button stays off.
            (error) => setState({ error: error.message }),
        ),
    );

    return html`<${MergeSheet} sector=${{ id, name: sector.name, branch: sector.branch ?? "" }} state=${state} fresh=${fresh} busy=${busy} members=${members} onMerge=${onMerge} onClose=${onClose} />`;
}

function GridPage({ close, place: wanted, focus }) {
    countWork("page");
    // What the server says (`view`): every session and subagent this person may see, by id, where they put the cards of
    // each grid, and the messages of the last half hour; then kept up by its events.
    const [view, setView] = useState(null);
    const [lastLines, setLastLines] = useState({});
    const entries = view?.entries ?? new Map();
    const all = view?.spots ?? {};
    const sends = view?.sends ?? [];
    // The lines a person drew, which carry messages (PP-702), with what went along them; the notes; each card's schedules.
    const routes = view?.routes ?? NO_ROUTES;
    const notes = view?.notes ?? {};
    // The cards the person hides on each grid, and how each grid is set: whether made sessions join it (PP-718).
    const hiddenAll = view?.hidden ?? {};
    const gridSettings = view?.settings ?? {};
    // PP-723: the person's sectors and cells of sessions, by id.
    const sectorsAll = view?.sectors ?? NO_ITEMS;
    const groupsAll = view?.cells ?? NO_ITEMS;
    const [showHidden, setShowHidden] = useState(() => kept(SHOW_HIDDEN_KEY, false) === true);
    const [schedules, setSchedules] = useState({});
    const list = useMemo(() => [...entries.values()], [entries]);
    const places = useMemo(() => placesOf(list, all), [list, all]);
    const [chosen, setChosen] = useState(() => wanted ?? localStorage.getItem(PLACE_KEY));
    const place = resolvePlace(chosen, places, entries, pocket.conversationId());
    const steers = pocket.me()?.role !== "viewer";
    const [drag, setDrag] = useState(null);
    const [guides, setGuides] = useState([]);
    const [collapses, setCollapses] = useState(keptCollapses);
    const [folded, setFolded] = useState(() => new Set(kept(FOLDED_KEY, [])));
    // PP-742: the cards whose plan shows all its steps (Kurowire's `openPlan`, `collapsed.ts`), on this device.
    const [plansOpen, setPlansOpen] = useState(() => new Set(kept(PLANS_OPEN_KEY, [])));
    const [togglePlan] = useState(() => (id) =>
        setPlansOpen((was) => {
            const next = new Set(was);

            next.has(id) ? next.delete(id) : next.add(id);
            localStorage.setItem(PLANS_OPEN_KEY, JSON.stringify([...next].slice(-500)));

            return next;
        }),
    );
    // PP-712: the card pressed last (its ring, and what the toolbar's line starts from), the toolbar's tool, the cards
    // whose conversation shows (in sight, near enough to read), a line drawn from a card's dot, a menu of the toolbar's.
    const [selected, setSelected] = useState(null);
    const [tool, setTool] = useState("select");
    const [talking, setTalking] = useState(() => new Set());
    const [drawing, setDrawing] = useState(null);
    const [popup, setPopup] = useState(null);
    /** What was written in each card's message box and not sent yet. */
    const drafts = useRef(new Map()).current;
    const [adding, setAdding] = useState(false);
    const [finding, setFinding] = useState(false);
    const [menu, setMenu] = useState(null);
    const [toast, setToast] = useState(null);
    // Acting (PP-702): the menu where a finger was held, the box open over the grid, a line being drawn, the Activity.
    const [pressMenu, setPressMenu] = useState(null);
    const [dialog, setDialog] = useState(null);
    const [connecting, setConnecting] = useState(null);
    const [busy, setBusy] = useState(false);
    const [activity, setActivity] = useState(null);
    // PP-718: the list of a card's linked sessions off this grid (its card's id), and the list of the hidden cards.
    const [linkedFor, setLinkedFor] = useState(null);
    const [hiddenOpen, setHiddenOpen] = useState(false);
    // PP-719: the session cards picked to hide or take off at once (null: not picking), and the box drawn around some.
    const [picked, setPicked] = useState(null);
    const pickBox = useRef(null);
    // PP-740: the card open over the whole screen on a phone (`at`, a page of `orderOf`), and whether it goes back into its
    // card; null on the map. Back closes it first, and the map is where it was.
    const [inside, setInside] = useState(null);
    // PP-724: how each worktree sector's branch stands (the owner's, read from git), whether a desktop's column of them is
    // folded, and the sector whose sheet is open on a phone.
    const [gitStates, setGitStates] = useState(NO_ITEMS);
    const [railFolded, setRailFolded] = useState(() => kept(RAIL_FOLDED_KEY, false) === true);
    const [sectorSheet, setSectorSheet] = useState(null);
    const owner = pocket.me()?.role === "owner";
    /** The list's element as last drawn, with the text of what it shows: the same element while that is the same. */
    const railNode = useRef({ key: "", node: null });
    /** How many sessions of the worktree sectors worked at the last draw. */
    const wasWorking = useRef(0);
    const [onRailFold] = useState(() => () => setRailFolded((was) => !was));
    /** A press on a sector's card: the grid shows its frame (on a phone, its sheet closes first). */
    const [onRailShow] = useState(() => (id) => {
        const frame = geometry.current.model.sectors.find((each) => each.id === id);

        setSectorSheet(null);

        if (frame !== undefined) {
            geometry.current.fitTo([{ id: frame.id, x: frame.x, y: frame.y, w: frame.w, h: frame.h }]);
        }
    });
    const [onRailMerge] = useState(() => (id) => {
        setSectorSheet(null);
        setDialog({ kind: "merge", sector: id });
    });

    useEffect(() => {
        localStorage.setItem(PLACE_KEY, place);
    }, [place]);
    useEffect(() => localStorage.setItem(RAIL_FOLDED_KEY, JSON.stringify(railFolded)), [railFolded]);

    // PP-724: the worktree sectors' git (Kurowire's `GitReader`), read when the grid opens or its sectors change, a moment
    // after one of their sessions stopped working (below), and every 20 s while the page is in sight: files change
    // outside Pi too. One look at a time, and one after it when asked meanwhile. A look that fails leaves what was shown,
    // and the next tries again; a sector whose git answers with an error says it on its card.
    const gitSectors = Object.entries(sectorsAll)
        .filter(([, sector]) => sector.place === place && sector.kind === "worktree")
        .map(([id, sector]) => `${id}:${sector.folder}`)
        .join(" ");
    const readGit = useRef(null);

    useEffect(() => {
        if (!owner || gitSectors === "") {
            setGitStates(NO_ITEMS);
            readGit.current = null;

            return undefined;
        }

        let over = false;
        let going = null;
        let again = false;
        const look = () => {
            if (going !== null) {
                again = true;

                return going;
            }

            going = pocket
                .api(`sector-git?place=${encodeURIComponent(place)}`)
                .then(
                    (answer) => !over && setGitStates((was) => (JSON.stringify(was) === JSON.stringify(answer.states) ? was : answer.states)),
                    () => undefined,
                )
                .finally(() => {
                    going = null;

                    if (again && !over) {
                        again = false;
                        void look();
                    }
                });

            return going;
        };

        readGit.current = look;
        void look();

        const timer = setInterval(() => !document.hidden && void look(), GIT_EVERY_MS);

        return () => {
            over = true;
            clearInterval(timer);
            readGit.current = null;
        };
    }, [owner, place, gitSectors]);
    useEffect(() => localStorage.setItem(SHOW_HIDDEN_KEY, JSON.stringify(showHidden)), [showHidden]);

    /** Whether a card is collapsed: every one is, or none, but those turned the other way. */
    const isCollapsed = (id) => collapses.all !== collapses.but.has(id);
    const keepCollapses = (next) => {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify({ all: next.all, but: [...next.but].slice(-2000) }));
        setCollapses(next);
    };
    /** Collapse or open every card (C): kept on this device. */
    const collapse = (all) => keepCollapses({ all, but: new Set() });
    /** Collapse one card, or open it. */
    const [toggleCard] = useState(() => (id) =>
        setCollapses((was) => {
            const but = new Set(was.but);

            but.has(id) ? but.delete(id) : but.add(id);
            localStorage.setItem(COLLAPSED_KEY, JSON.stringify({ all: was.all, but: [...but].slice(-2000) }));

            return { all: was.all, but };
        }),
    );
    /** Most cards collapsed: what C and the toolbar's menu turn. */
    const collapsed = collapses.all;
    useEffect(() => localStorage.setItem(FOLDED_KEY, JSON.stringify([...folded])), [folded]);

    // Once a page: the view, then its changes as the server hears them, only while the page is open (PP-711): the app
    // tells the server which page this tab shows (PP-732), and the view is read again once its link came back after it
    // dropped (asleep, a network change, the server restarted), as what changed meanwhile did not reach it.
    useEffect(() => {
        const read = () =>
            pocket.api("view").then(
                (answer) =>
                    setView({
                        entries: new Map(answer.entries.map((entry) => [entry.id, entry])),
                        spots: answer.spots,
                        sends: answer.sends,
                        routes: answer.routes,
                        notes: answer.notes,
                        hidden: answer.hidden,
                        settings: answer.settings,
                        sectors: answer.sectors ?? {},
                        cells: answer.cells ?? {},
                    }),
                failed,
            );
        read();

        const connected = pocket.onConnect(read);

        // Each card's schedules: when it next goes out (again as the page comes back into sight).
        const readSchedules = () => !document.hidden && pocket.api("schedules").then((answer) => setSchedules(answer.schedules), () => {});

        readSchedules();
        document.addEventListener("visibilitychange", readSchedules);

        const stops = [
            pocket.on("changed", (entry) => setView((was) => (was === null ? was : { ...was, entries: new Map(was.entries).set(entry.id, entry) }))),
            pocket.on("removed", ({ id }) =>
                setView((was) => {
                    if (was === null) {
                        return was;
                    }

                    const next = new Map(was.entries);

                    next.delete(id);

                    return { ...was, entries: next };
                }),
            ),
            // Places changed elsewhere (Pi, another tab, an Undo): the cards glide there.
            pocket.on("spots", (spots) => {
                glide.current = true;
                setView((was) => (was === null ? was : { ...was, spots }));
            }),
            // A change of Pi's (PP-705): said on a toast, with Undo, while this grid shows; one taken back takes its toast.
            pocket.on("pi-change", (change) => {
                if (change.undone !== undefined) {
                    setToast((was) => (was?.change === change.undone ? null : was));

                    if (change.by === null) {
                        return;
                    }
                }

                if (change.place !== null && change.place !== geometry.current.place) {
                    return;
                }

                const undo =
                    change.undone === undefined && geometry.current.steers
                        ? () => {
                              setToast(null);
                              glide.current = true;
                              void call("undo", { id: change.id });
                          }
                        : undefined;

                // Its session's title and the cards' are cut to fit, so the toast keeps to one line (PP-717).
                setToast({ change: change.id, ...piToast(change), undo });
            }),
            pocket.on("notes", (next) => setView((was) => (was === null ? was : { ...was, notes: next }))),
            pocket.on("hidden", (hidden) => setView((was) => (was === null ? was : { ...was, hidden }))),
            pocket.on("settings", (settings) => setView((was) => (was === null ? was : { ...was, settings }))),
            pocket.on("sectors", (sectors) => setView((was) => (was === null ? was : { ...was, sectors }))),
            pocket.on("cells", (cells) => setView((was) => (was === null ? was : { ...was, cells }))),
            pocket.on("activity", (entry) => setActivity((was) => (was === null ? was : { ...was, activity: [...was.activity, entry] }))),
            // The lines as they change, and each message along them: one leaving travels its line blue, its answer back green.
            pocket.on("routes", (routed) => {
                if (routed.kind === "lines") {
                    setView((was) => (was === null ? was : { ...was, routes: { ...was.routes, lines: routed.lines, cuts: routed.cuts, held: routed.held } }));

                    return;
                }

                const message = routed.message;
                const before = geometry.current.routes?.messages.find((each) => each.id === message.id);

                setView((was) => {
                    if (was === null) {
                        return was;
                    }

                    const known = was.routes.messages.some((each) => each.id === message.id);
                    const messages = known ? was.routes.messages.map((each) => (each.id === message.id ? message : each)) : [...was.routes.messages, message].slice(-300);

                    return { ...was, routes: { ...was.routes, messages } };
                });
                setActivity((was) => (was === null ? was : { ...was, messages: [...was.messages.filter((each) => each.id !== message.id), message] }));

                const leaving = (message.state === "delivered" || message.state === "sent") && before?.state !== message.state && before?.state !== "delivered";
                const answered = message.state === "answered" && before?.state !== "answered";

                if (leaving || answered) {
                    requestAnimationFrame(() => {
                        const { model: now, boxOf: at } = geometry.current;
                        const send = answered ? { from: message.to, to: message.from, at: serverNow() } : { from: message.from, to: message.to, at: serverNow() };

                        glow(lineOfSend(now.lines, now.cards, send), now, at, send, answered ? "answer" : "out");
                    });
                }
            }),
            pocket.on("sent", (send) => {
                setView((was) => (was === null ? was : { ...was, sends: [...was.sends.filter((each) => serverNow() - each.at < 30 * 60_000), send] }));
                requestAnimationFrame(() => {
                    const { model: now, boxOf: at } = geometry.current;

                    glow(lineOfSend([...now.lines, ...linesOf(now.cards, [send], serverNow())], now.cards, send), now, at, send);
                });
            }),
        ];

        return () => {
            connected.remove();
            stops.forEach((stop) => stop());
            document.removeEventListener("visibilitychange", readSchedules);
        };
    }, []);

    // Everything on this grid, worked out again only as what it rests on changes.
    const model = useMemo(() => {
        countWork("model");
        const at = serverNow();
        const members = membersOf(all[place]);
        const allCards = cardsOf(list, members);
        // Each session's subagents as one cell, beside it (PP-712).
        const allCells = cellsOf(list, members, { now: at, folded });
        const cellIds = new Map(allCells.map((cell) => [cell.id, cell]));
        // PP-723: cells of sessions given one goal, each one card (`g<n>`) with a row for each of its sessions on the grid;
        // those sessions show as its rows, not as cards of their own (`grouped`: session id to its cell's card).
        const byEntry = new Map(allCards.map((card) => [card.entry.id, card]));
        const groups = Object.entries(groupsAll)
            .filter(([id, group]) => group.place === place && all[place]?.[id] !== undefined)
            .map(([id, group]) => ({ id, goal: group.goal, lead: group.lead, members: group.members.filter((member) => byEntry.has(member)).map((member) => byEntry.get(member).entry) }));
        const grouped = new Map(groups.flatMap((group) => group.members.map((entry) => [entry.id, group.id])));
        const groupIds = new Map(groups.map((group) => [group.id, group]));
        // The grid's main card (PP-719): the one the person made main, its board's main session, or the one most hang from.
        const main = hubOf(allCards, gridSettings[place]?.main ?? null);
        const hub = main === null || grouped.has(Number(main.id.slice(1))) ? null : main.id;
        const own = (id) =>
            id.startsWith("n")
                ? NOTE
                : id.startsWith("c")
                  ? cellSize(cellIds.get(id)?.members.length ?? 0)
                  : id.startsWith("g")
                    ? cellSize(groupIds.get(id)?.members.length ?? 0)
                    : collapses.all !== collapses.but.has(id)
                      ? SMALL
                      : CARD;
        // Its box is as much larger as it is drawn (`HUB_SCALE`).
        const sizeOf = (id) => (id === hub ? hubSize(own(id)) : own(id));
        // Hidden cards keep their places (PP-718): every card is placed, and what is hidden is left out after.
        const { at: spots, placedNow } = placeCards([...allCards, ...allCells], all[place] ?? {}, (card) => card.parent, (card) => sizeOf(card.id));
        const hidden = hiddenOn(hiddenAll, all, place);
        const shows = (card) => showHidden || !isHidden(hidden, card);
        const cards = allCards.filter((card) => shows(card) && !grouped.has(card.entry.id));
        const cells = allCells.filter(shows);
        const hiddenCards = allCards.filter((card) => hidden.has(card.id));
        // The cards whose cell or card shows faded: hidden ones, while the person asked to see them.
        const faded = new Set([...cards, ...cells].filter((card) => isHidden(hidden, card)).map((card) => card.id));
        // Notes stand where they were put (each is made at a point).
        const noteIds = notesOn(all[place]).filter((id) => notes[id] !== undefined);

        for (const id of noteIds) {
            spots.set(id, all[place][id]);
        }

        // A cell of sessions stands where it was put (where its lead stood).
        for (const group of groups) {
            spots.set(group.id, all[place][group.id]);
        }

        // Its sessions' lines go to the cell's card; none between two of its rows.
        const lines = linesOf(
            [...cards, ...allCards.filter((card) => grouped.has(card.entry.id))],
            sends,
            at,
            routes.lines,
            noteIds.map((id) => ({ id, links: notes[id].links })),
            cells,
            grouped,
        );
        // PP-723: each sector's frame around its sessions' cards (or their cell's), worked out once with the model.
        const showing = new Set(cards.map((card) => card.entry.id));
        const sectors = sectorFrames(sectorsAll, place, spots, sizeOf, (session) => grouped.get(session) ?? (showing.has(session) ? sessionCard(session) : undefined));
        // Which sector each card is in, hidden ones too, for a tidy one sector at a time (PP-737).
        const sectorOf = sectorOfCards(sectorsAll, place, (session) => grouped.get(session) ?? sessionCard(session));
        // Each session's linked sessions not on this grid: its card's "+N linked" (PP-718).
        const offGrid = linkedOff(list, all, place, sends, at);
        // PP-745: each card's ways to the cards it is linked to out of sight, over every card's lines, hidden ones' too.
        const everyCell = new Map(allCells.map((cell) => [cell.id, cell]));
        const notShown = (id) => !showHidden && (hidden.has(id) || (id.startsWith("c") && hidden.has(everyCell.get(id)?.parent)));
        const stubs = stubsOf(linesOf(allCards, [], at, routes.lines, [], allCells, grouped), {
            sectorOf: (id) => sectorOf.get(id),
            hidden: notShown,
            boxOf: (id) => (spots.has(id) ? { ...spots.get(id), ...sizeOf(id) } : undefined),
        });

        return {
            cards,
            cells,
            allCards,
            allCells,
            hidden,
            hiddenCards,
            faded,
            offGrid,
            stubs,
            cellIds,
            sizeOf,
            own,
            hub,
            hubWhy: main?.why ?? null,
            // Finished cards step back unless the person turned it off for this grid (PP-719).
            dim: gridSettings[place]?.dim !== false,
            spots,
            placedNow,
            linked: linkedAtWork(list),
            members,
            folds: foldsOf(list, members, at),
            lines,
            noteIds,
            groups,
            grouped,
            sectors,
            sectorOf,
            roots: rootsOf(allCards),
        };
    }, [list, all, place, folded, sends, routes.lines, notes, collapses, hiddenAll, showHidden, gridSettings, sectorsAll, groupsAll]);

    // Every card a menu can be for: the sessions', and each subagent of a cell (`a<id>`, its row's menu).
    const byId = useMemo(
        () =>
            new Map([
                ...model.cards.map((card) => [card.id, card]),
                ...model.cells.flatMap((cell) => cell.members.map((entry) => [agentCard(entry.id), { id: agentCard(entry.id), entry, parent: cell.parent }])),
                // A cell's sessions (PP-723): a row's menu is its session's.
                ...model.groups.flatMap((group) => group.members.map((entry) => [sessionCard(entry.id), { id: sessionCard(entry.id), entry, group: group.id }])),
            ]),
        [model.cards, model.cells, model.groups],
    );
    // PP-740: the pages a phone swipes through, in the grid's order (Kurowire's `orderOf`): the cards by rows, a cell's
    // subagents and a cell's sessions (its lead first) in its place, then the notes.
    const order = useMemo(() => {
        const at = (id) => model.spots.get(id);
        const placed = (list) => list.filter((each) => at(each.id) !== undefined);

        return orderOf({
            cards: placed(model.cards).map((card) => ({ id: card.id, ...at(card.id) })),
            cells: [
                ...placed(model.cells).map((cell) => ({ id: cell.id, ...at(cell.id), members: cell.members.map((entry) => agentCard(entry.id)) })),
                ...placed(model.groups).map((group) => ({
                    id: group.id,
                    ...at(group.id),
                    members: group.members.toSorted((a, b) => Number(b.id === group.lead) - Number(a.id === group.lead)).map((entry) => sessionCard(entry.id)),
                })),
            ],
            notes: model.noteIds.filter((id) => at(id) !== undefined).map((id) => ({ id, ...at(id) })),
        });
    }, [model]);
    const spotOf = (id) => (drag?.card === id ? drag : model.spots.get(id));
    /**
     * Each card's box as worked out for this model (PP-715): a frame of a pan or a pinch reads them, and works out none
     * again; the card being dragged is worked out where it is now.
     */
    const boxCache = useMemo(() => new Map(), [model]);
    /** A card's box on the grid: where it stands, as large as it is now. */
    const boxOf = (id) => {
        if (drag?.card !== id && boxCache.has(id)) {
            return boxCache.get(id);
        }

        countWork("box");
        const spot = spotOf(id);
        const box = spot === undefined ? undefined : { x: spot.x, y: spot.y, ...model.sizeOf(id), id };

        if (drag?.card !== id) {
            boxCache.set(id, box);
        }

        return box;
    };
    /**
     * The cards' and cells' boxes by where they stand (PP-739, `indexOf`), made once a model as it is first asked for: a frame
     * of a pan looks at the cards in sight, not at all of them. The card carried is not in it (the page keeps it whole).
     */
    const indexCache = useMemo(() => ({ index: null }), [model]);
    const placed = () =>
        (indexCache.index ??= indexOf([...model.cards, ...model.cells, ...model.groups].flatMap((card) => (boxOf(card.id) === undefined ? [] : [boxOf(card.id)]))));

    // Cells, new on the grid, are kept where they first stood (beside their session).
    useEffect(() => {
        if (view === null || !steers) {
            return;
        }

        const fresh = model.placedNow.filter((id) => id.startsWith("c") && !keeping.has(`${place}|${id}`));

        if (fresh.length === 0) {
            return;
        }

        for (const id of fresh) {
            keeping.add(`${place}|${id}`);
        }

        pocket.api("change", { ops: [{ place, put: fresh.slice(0, 500).map((id) => ({ id, ...model.spots.get(id) })) }] }).catch(() => {
            for (const id of fresh) {
                keeping.delete(`${place}|${id}`);
            }
        });
    }, [model, view, place]);

    const stage = useRef(null);
    /** The page itself: a card open over the whole screen (PP-740) lies over all of it. */
    const pageRoot = useRef(null);
    const world = useRef(null);
    /** The layer the pulses of messages run on (PP-738): a line's own, not drawn by Preact, so a draw keeps them. */
    const pulses = useRef(null);
    /** The lines' layer: how thick they are drawn (`--grid-thick`) is set on it alone, as the camera rests. */
    const linesLayer = useRef(null);
    /** The lines' routes, kept until a card near one moves (PP-736, Kurowire's `Router`). */
    const router = useRef(null);
    const camera = useRef(null);
    const size = useRef({ width: 0, height: 0 });
    const frame = useRef(0);
    const geometry = useRef({});
    const saveTimer = useRef(0);
    const settleTimer = useRef(0);
    const lastCalled = useRef(null);
    const flight = useRef(0);
    /** The view was fitted by itself and nobody moved it since. */
    const fitting = useRef(false);
    /** The stage or the visual viewport changed size: the card written in is kept in view at the next paint. */
    const keepWriting = useRef(false);
    const dots = useRef(null);
    const zoomWords = useRef(null);
    const mapView = useRef(null);
    /** The part of the grid the small map draws: every card, with room around. */
    const mapFrame = useRef(null);
    /** What the last paint set, so a frame that changes nothing of it sets nothing. */
    const painted = useRef({ unit: 0, unzoom: "", label: "", thick: "", resting: "" });
    /** The camera moves (a pan, a pinch, a flight): what is sized as it rests waits (`thicken`). */
    const moving = useRef(false);
    /** It moves slowly, and not in or out (PP-739, Kurowire's `isSlow`): what comes in sight is filled under way. */
    const slow = useRef(false);
    /** The camera as the last frame drew it, and when. */
    const lastPaint = useRef(null);
    /** When it was looked last what each card has on it. */
    const lookedAt = useRef(0);

    // A new page: nothing on its cards until it has looked where they are (PP-739, `sight.js`).
    useState(() => sight.reset({ moving: () => moving.current, slow: () => slow.current }));
    useEffect(() => () => sight.stop(), []);
    /** Each card's element as last made, with what it showed (`cardNode`). */
    const cards = useRef(new Map());
    /** Each line's element as last made, with what it showed (`lineNode`, PP-738). */
    const lineNodes = useRef(new Map());
    /** The task on each line as last drawn while it ran (PP-738): its words, so its answer says them a while after. */
    const ran = useRef(new Map());
    /** The lines whose task was answered lately: their words, how it ended and until when it says so. */
    const answered = useRef(new Map());
    /** Draws the page again once an answer's words have been on their line long enough (`ANSWERED_MS`). */
    const [, setCalmed] = useState(0);
    /** The next change of places glides (PP-705): one that came from elsewhere, a tidy, an Undo; not a drag let go here. */
    const glide = useRef(false);
    /** Where each card stood as last drawn, on which grid: where a glide starts. */
    const drawnAt = useRef({ place: null, spots: new Map() });

    // Cards a change moved glide from where they stood, and new ones come in; the lines fade back in once they stand.
    useLayoutEffect(() => {
        const was = drawnAt.current;

        drawnAt.current = { place, spots: new Map(model.spots) };

        if (!glide.current) {
            return;
        }

        glide.current = false;

        if (was.place !== place || was.spots.size === 0 || reduced.matches || document.hidden || world.current === null) {
            return;
        }

        const nodes = new Map([...world.current.querySelectorAll(":scope > [data-card]")].map((node) => [node.dataset.card, node]));
        let moved = 0;

        for (const [id, spot] of model.spots) {
            const node = nodes.get(id);
            const from = was.spots.get(id);

            if (node === undefined || drag?.card === id || (from !== undefined && from.x === spot.x && from.y === spot.y)) {
                continue;
            }

            // The main card keeps its scale as it glides (PP-719).
            const scale = id === model.hub ? ` scale(${HUB_SCALE})` : "";
            const to = `translate(${spot.x}px,${spot.y}px)${scale}`;

            node.animate(
                from === undefined
                    ? [{ opacity: 0, transform: `translate(${spot.x}px,${spot.y + 24}px)${scale}` }, { opacity: 1, transform: to }]
                    : [{ transform: `translate(${from.x}px,${from.y}px)${scale}` }, { transform: to }],
                { duration: GLIDE_MS, easing: GLIDE_EASE },
            );

            if (++moved >= GLIDE_MOST) {
                break;
            }
        }

        if (moved > 0) {
            world.current.querySelector(".grid-lines")?.animate([{ opacity: 0 }, { opacity: 0, offset: 0.7 }, { opacity: 1 }], { duration: GLIDE_MS + 120 });
            countWork("glide");
        }
    }, [model, place]);

    geometry.current = { ...geometry.current, model, spotOf, boxOf, placed, drag, byId, place, all, steers, entries, collapsed, isCollapsed, routes, connecting, tool, talking, selected, picked, sectorsAll, order, inside };

    // ─── Changes to the grid, each with its Undo ───
    /** Send changes to the server, showing them here at once; a failure says so, and the server's places come back. */
    const send = (ops) => {
        setView((was) => (was === null ? was : { ...was, spots: applyOps(was.spots, ops) }));

        return pocket.api("change", { ops }).then(
            (answer) => setView((was) => (was === null ? was : { ...was, spots: answer.spots })),
            failed,
        );
    };
    /** Do changes and say so, with an Undo that sends their inverse (`titles` as the Toast takes them; the cards glide back). */
    const change = ({ ops, undo }, text, titles) => {
        void send(ops);
        setToast({ text, titles, undo: () => ((glide.current = true), void send(undo), setToast(null)) });
    };
    /**
     * Card sizes as they will be once `cards` are on this grid too (PP-719): with them, another card may be the main one,
     * and larger, so what is put by it stands clear of it as large.
     */
    const sizesAfter = (cards) => {
        const { model: now, place: here, all: spots, entries: known } = geometry.current;
        const after = hubAfter([...known.values()], spots[here], cards, view?.settings?.[here]?.main ?? null);

        return after === now.hub ? now.sizeOf : (id) => (id === after ? hubSize(now.own(id)) : now.own(id));
    };
    const addSessions = (ids) => {
        const { model: was, place: here, all: spots } = geometry.current;
        const now = { ...was, sizeOf: sizesAfter(ids.map((id) => `s${id}`)) };
        // Hidden cards keep their places: the new ones stand clear of them too.
        const cards = [...now.allCards.map((card) => ({ id: card.id })), ...ids.map((id) => ({ id: `s${id}` }))];
        const placedSpots = { ...(spots[here] ?? {}) };

        for (const [id, spot] of now.spots) {
            placedSpots[id] = spot;
        }

        // The new ones side by side, under what is there, or by the card they hang from when it is on the grid.
        const parents = new Map(
            [...geometry.current.entries.values()].map((entry) => [
                `s${entry.id}`,
                entry.forkOf !== undefined ? `s${entry.forkOf}` : entry.startedFrom !== undefined ? `s${entry.startedFrom}` : entry.ranBy !== undefined ? `s${entry.ranBy}` : undefined,
            ]),
        );
        const { at } = placeCards(cards, placedSpots, (card) => parents.get(card.id), (card) => now.sizeOf(card.id));
        const adds = ids.map((id) => ({ id: `s${id}`, ...at.get(`s${id}`) }));

        setAdding(false);
        change(addOps(spots, here, adds), tn(adds.length, "Added {n} session to the grid", "Added {n} sessions to the grid"));
        requestAnimationFrame(() => fitTo([...adds.map((add) => ({ ...add, ...now.sizeOf(add.id) })), ...boxes()]));
    };
    const removeCard = (id) => {
        const { place: here, all: spots } = geometry.current;
        const title = byId.get(id)?.entry.title ?? "";

        setMenu(null);
        change(removeOps(spots, here, [id]), t("Took {title} off the grid"), { title });
    };
    const tidy = () => {
        const { model: now, place: here, all: spots } = geometry.current;
        // Hidden cards too, so none stands over one once it shows again.
        // The main card in the middle of what hangs from it (PP-719); each sector on its own, by the lines that stay (PP-737).
        const at = tidiedBy(boxes(true), now.lines, { hub: now.hub, roots: now.roots, sectorOf: now.sectorOf });
        const put = [...at].map(([id, spot]) => ({ id, ...spot }));
        const was = put.map(({ id }) => ({ id, ...(spots[here]?.[id] ?? now.spots.get(id)) }));

        glide.current = true;
        change({ ops: [{ place: here, put }], undo: [{ place: here, put: was }] }, t("Tidied up the grid"));
        requestAnimationFrame(() => fitTo(put.map((each) => ({ ...each, ...now.sizeOf(each.id) }))));
    };
    const undoLast = () => toast?.undo?.();
    /**
     * Hide session cards on this grid, or show them again (PP-718): at once here, kept for the person on the server. They
     * keep their places; with `say`, a toast says so, with Undo (`words`: its own words, as the Toast takes them).
     */
    const hideCards = (ids, hidden, say = true, words = undefined) => {
        const here = geometry.current.place;

        setMenu(null);
        setView((was) => {
            if (was === null) {
                return was;
            }

            const now = new Set(was.hidden?.[here] ?? []);

            for (const id of ids) {
                hidden ? now.add(id) : now.delete(id);
            }

            return { ...was, hidden: { ...was.hidden, [here]: [...now] } };
        });
        pocket.api("hide", { place: here, cards: ids, hidden }).then((answer) => setView((was) => (was === null ? was : { ...was, hidden: answer.hidden })), failed);

        if (!say) {
            return;
        }

        const one = ids.length === 1 ? titleOfId(ids[0].slice(1)) : undefined;
        const undo = () => (setToast(null), hideCards(ids, !hidden, false));

        setToast(
            words !== undefined
                ? { ...words, undo }
                : hidden
                ? one === undefined
                    ? { text: tn(ids.length, "Hid {n} card; it stays on the grid", "Hid {n} cards; they stay on the grid"), undo }
                    : { text: t("Hid {title}; it stays on the grid"), titles: { title: one }, undo }
                : one === undefined
                  ? { text: tn(ids.length, "Showed {n} hidden card", "Showed {n} hidden cards"), undo }
                  : { text: t("Showed {title}"), titles: { title: one }, undo },
        );
    };
    /** The session cards that show and are done for now, but the main card (PP-719): what "Hide finished sessions" hides. */
    const finishedNow = () => {
        const { model: now } = geometry.current;

        return finishedOf(
            now.cards.filter((card) => !now.faded.has(card.id)),
            now.linked,
            now.hub,
        );
    };
    /** Hide every finished session's card on this grid at once (PP-719), saying how many, with Undo. */
    const hideFinished = () => {
        const ids = finishedNow();

        if (ids.length > 0) {
            hideCards(ids, true, true, { text: tn(ids.length, "Hid {n} finished session; it stays on the grid", "Hid {n} finished sessions; they stay on the grid") });
        }
    };
    /** Make a card this grid's main one, or let the grid choose again (`card` null): kept for the person (PP-719). */
    const makeMain = (card) => {
        const here = geometry.current.place;

        setMenu(null);
        setView((was) => {
            if (was === null) {
                return was;
            }

            const { main: _was, ...rest } = was.settings?.[here] ?? {};

            return { ...was, settings: { ...was.settings, [here]: card === null ? rest : { ...rest, main: card } } };
        });
        pocket.api("look", { place: here, main: card }).then((answer) => setView((was) => (was === null ? was : { ...was, settings: answer.settings })), failed);

        if (card !== null) {
            // Larger now, it may stand over its neighbours: a tidy puts it in the middle of what hangs from it.
            setToast({ text: t("{title} is the main card"), titles: { title: titleOfId(card.slice(1)) }, action: { label: t("Tidy up"), run: () => (setToast(null), tidy()) } });
        }
    };
    /** Whether finished cards step back on this grid (PP-719): kept for the person. */
    const setDim = (dim) => {
        const here = geometry.current.place;

        setView((was) => (was === null ? was : { ...was, settings: { ...was.settings, [here]: { ...was.settings?.[here], dim } } }));
        pocket.api("look", { place: here, dim }).then((answer) => setView((was) => (was === null ? was : { ...was, settings: answer.settings })), failed);
    };
    /** Pick a card, or let it go, while picking several (PP-719); only sessions' cards are picked. */
    const togglePick = (card) =>
        card.startsWith("s") &&
        setPicked((was) => {
            const next = new Set(was ?? []);

            next.has(card) ? next.delete(card) : next.add(card);

            return next;
        });
    /** Take the picked cards off this grid at once (PP-719), with Undo. */
    const takeOffPicked = (ids) => {
        const { place: here, all: spots } = geometry.current;

        setPicked(null);
        glide.current = true;
        change(removeOps(spots, here, ids), tn(ids.length, "Took {n} card off the grid", "Took {n} cards off the grid"));
    };
    /** Put a card's linked sessions (`ids`) on this grid by it, clear of every card, hidden ones too (PP-718); Undo takes them off. */
    const putLinked = (card, ids) => {
        const { model: was, place: here, all: spots, boxOf: box } = geometry.current;
        const now = { ...was, sizeOf: sizesAfter(ids.map((id) => sessionCard(id))) };
        const at = (id) => (box(id) === undefined ? undefined : { ...box(id), ...now.sizeOf(id) });
        const near = at(card);

        setLinkedFor(null);

        if (near === undefined || ids.length === 0) {
            return;
        }

        const taken = [...boxes(true).map((each) => ({ ...each, ...now.sizeOf(each.id) })), ...now.noteIds.flatMap((id) => (box(id) === undefined ? [] : [box(id)]))];
        const put = spotsBy(near, ids.map((id) => sessionCard(id)), now.sizeOf, taken);

        glide.current = true;
        change(addOps(spots, here, put), tn(put.length, "Put {n} linked session on the grid", "Put {n} linked sessions on the grid"));
        requestAnimationFrame(() => fitTo([near, ...put.map((each) => ({ ...each, ...now.sizeOf(each.id) }))]));
    };

    // ─── Acting on sessions, lines and notes (PP-702) ───
    const titleOfId = (id) => geometry.current.entries.get(Number(id))?.title ?? `#${id}`;
    /** Ask the server to do something; a refusal says why, and nothing changes here. */
    const call = async (path, body) => {
        setBusy(true);

        try {
            return await pocket.api(path, body);
        } catch (error) {
            failed(error);

            return undefined;
        } finally {
            setBusy(false);
        }
    };
    /** Where on the grid a point of the stage is; the view's middle without one. */
    const pointOf = (at) => toGrid(camera.current, at ?? { x: size.current.width / 2, y: size.current.height / 2 });
    const openToast = (text, id) => setToast({ text, action: { label: t("Open"), run: () => (setToast(null), pocket.openConversation(id)) } });
    /** Where a new card goes: centred where the finger was, or beside it when another card stands there. */
    const placeFor = (point) => {
        const want = { x: Math.round(point.x - CARD.w / 2), y: Math.round(point.y - CARD.h / 2), w: CARD.w, h: CARD.h };
        const { model: now, boxOf: box } = geometry.current;
        const taken = [...boxes(true), ...now.noteIds.flatMap((id) => (box(id) === undefined ? [] : [box(id)]))];

        return taken.some((box) => overlapping(want, box)) ? spotNear(want, taken) : { x: want.x, y: want.y };
    };
    /** A new session on this grid, its card where the finger was held (or in the middle): with its first message, as the person's. */
    const startAt = async (point, { message, title, cwd, sector }) => {
        const answer = await call("start", { place, ...placeFor(point), message, title, cwd, ...(sector === undefined ? {} : { sector }) });

        if (answer !== undefined) {
            setDialog(null);
            openToast(t("Started a session"), answer.id);
        }
    };
    const noteAt = async (point) => {
        setPressMenu(null);
        await call("note", { place, ...placeFor(point), tell: "linked" });
    };
    /**
     * Ask before something ends (Kurowire 0.15): what it ends, as the server names it, then the person's yes; Cancel is
     * the default. `run` does it once they say yes.
     */
    const ask = (request) => {
        setMenu(null);
        setDialog({ kind: "confirm", ...request, loading: request.what !== undefined, items: request.items ?? [] });

        if (request.what !== undefined) {
            pocket.api(`loss?id=${request.id}&what=${request.what}`).then(
                (loss) => setDialog((was) => (was?.kind === "confirm" && was.run === request.run ? { ...was, loading: false, items: loss.items } : was)),
                (error) => (setDialog(null), failed(error)),
            );
        }
    };
    const stopSession = (id) =>
        ask({
            id,
            what: "stop",
            title: t("Stop {title}?", { title: titleOfId(id) }),
            yes: t("Stop"),
            danger: true,
            run: async () => {
                if ((await call("stop", { id })) !== undefined) {
                    setDialog(null);
                    setToast({ text: t("Stopped {title}"), titles: { title: titleOfId(id) } });
                }
            },
        });
    const archiveSession = (id) =>
        ask({
            id,
            what: "archive",
            title: t("Archive {title}?", { title: titleOfId(id) }),
            yes: t("Archive"),
            danger: true,
            run: async () => {
                const title = titleOfId(id);
                const answer = await call("archive", { id, archived: true });

                if (answer !== undefined) {
                    setDialog(null);
                    setToast({
                        text: answer.repeating > 0 ? tn(answer.repeating, "Archived {title}; its {n} repeating schedule goes on", "Archived {title}; its {n} repeating schedules go on") : t("Archived {title}"),
                        titles: { title },
                        undo: () => (setToast(null), void call("archive", { id, archived: false })),
                    });
                }
            },
        });
    const askRemove = (card) =>
        ask({
            id: Number(card.slice(1)),
            what: "remove",
            title: t("Take {title} off the grid?", { title: byId.get(card)?.entry.title ?? "" }),
            yes: t("Take off"),
            note: t("The session stays as it is; only its card leaves the grid."),
            run: () => (setDialog(null), removeCard(card)),
        });
    const forkCard = async (card) => {
        const spot = geometry.current.spotOf(card);
        const entry = byId.get(card)?.entry;
        const answer = entry === undefined ? undefined : await call("fork", { id: entry.id, place, x: (spot?.x ?? 0) + CARD.w + 60, y: spot?.y ?? 0 });

        if (answer !== undefined) {
            openToast(entry.kind === "subagent" ? t("Made a session of it") : t("Forked it"), answer.id);
        }
    };
    const sendTo = async (id, text, done) => {
        if ((await call("send", { id, text })) !== undefined) {
            done();
            setDialog(null);
            setToast({ text: t("Sent to {title}"), titles: { title: titleOfId(id) } });
        }
    };
    /** Draw a line from a card ("Connect to…"): the next session tapped is joined to it; answers come back unless turned off. */
    const startConnect = (card) => {
        setMenu(null);
        setConnecting({ from: card, replies: true });
    };
    const connectTo = async (target, drawn = geometry.current.connecting) => {
        const { from, replies } = drawn;

        if (target === from) {
            return;
        }

        if (!target.startsWith("s") && !(target.startsWith("n") && from.startsWith("s"))) {
            setToast({ text: t("A line joins two sessions, or a note and a session") });

            return;
        }

        setConnecting(null);

        if (from.startsWith("n") || target.startsWith("n")) {
            const [note, session] = from.startsWith("n") ? [from, target] : [target, from];

            if ((await call("note-link", { id: note, session: Number(session.slice(1)), on: true })) !== undefined) {
                navigator.vibrate?.(12);
                setToast({ text: t("{title} is told of the note"), titles: { title: titleOfId(session.slice(1)) }, undo: () => (setToast(null), void call("note-link", { id: note, session: Number(session.slice(1)), on: false })) });
            }

            return;
        }

        const [a, b] = [Number(from.slice(1)), Number(target.slice(1))];
        const answer = await call("connect", { a, b, replies });

        if (answer !== undefined) {
            navigator.vibrate?.(12);
            setToast({
                text: t("Joined {a} and {b}"),
                titles: { a: titleOfId(a), b: titleOfId(b) },
                undo: () => (setToast(null), void call("cut", { line: answer.line.id })),
            });
        }
    };
    const cutLine = async (line) => {
        if ((await call("cut", { line: line.id })) !== undefined) {
            setDialog(null);
            setToast({ text: t("Cut the line; Pi does not draw it again"), undo: () => (setToast(null), void call("connect", { a: line.a, b: line.b, replies: line.replies })) });
        }
    };
    const unlinkNote = async (note, session) => {
        if ((await call("note-link", { id: note, session, on: false })) !== undefined) {
            setToast({ text: t("{title} is no longer told of the note"), titles: { title: titleOfId(session) }, undo: () => (setToast(null), void call("note-link", { id: note, session, on: true })) });
        }
    };
    const openActivity = async () => {
        const answer = await call("activity");

        if (answer !== undefined) {
            setActivity(answer);
            setDialog({ kind: "activity" });
        }
    };
    const goToSession = (target) => {
        const card = typeof target === "string" ? target : sessionCard(target);

        setDialog(null);

        if (geometry.current.spotOf(card) !== undefined) {
            goTo(card);
        }
    };
    // ─── Sectors, cells, guardrails, Freeze and Kill (PP-723) ───
    /** The sector of this grid a session is in, as `[id, sector]`, if any. */
    const sectorOf = (session) => Object.entries(geometry.current.sectorsAll).find(([, sector]) => sector.place === geometry.current.place && sector.members.includes(session));
    /** The sectors of this grid, as `[id, sector]`. */
    const sectorsHere = () => Object.entries(geometry.current.sectorsAll).filter(([, sector]) => sector.place === geometry.current.place);
    const makeSector = async (cards, request) => {
        const answer = await call("sector", { place: geometry.current.place, action: "make", cards, ...request });

        if (answer !== undefined) {
            setDialog(null);
            setPicked(null);
            setToast({ text: t("Made the sector {name}"), titles: { name: request.name } });
        }
    };
    const moveSector = async (id, cards, out) => {
        const answer = await call("sector", { place: geometry.current.place, action: out ? "out" : "move", sector: id, cards });

        if (answer !== undefined) {
            setPicked(null);
            setToast({ text: out ? tn(cards.length, "Took {n} session out of the sector", "Took {n} sessions out of the sector") : tn(cards.length, "Moved {n} session into the sector: it works in its folder", "Moved {n} sessions into the sector: they work in its folder") });
        }
    };
    const closeSector = (id) => {
        const sector = geometry.current.sectorsAll[id];

        ask({
            title: t("Close the sector {name}?", { name: sector?.name ?? "" }),
            yes: t("Close"),
            items: [],
            note:
                sector?.kind === "worktree"
                    ? t("Its worktree's folder goes; its branch {branch} stays, with what was committed on it. Its sessions work in the project's folder again. One with uncommitted changes is not closed.", { branch: sector.branch })
                    : t("Its sessions stay in the project's folder."),
            run: async () => {
                if ((await call("sector", { place: geometry.current.place, action: "close", sector: id })) !== undefined) {
                    setDialog(null);
                    setToast({ text: t("Closed the sector {name}"), titles: { name: sector?.name ?? "" } });
                }
            },
        });
    };
    /** Merge a sector's branch (PP-724), as its sheet was set: the sector closes after unless that was switched off. */
    const mergeSector = async (id, request) => {
        const sector = geometry.current.sectorsAll[id];
        const answer = await call("sector", { place: geometry.current.place, action: "merge", sector: id, ...request });

        if (answer !== undefined) {
            setDialog(null);
            setToast({ text: answer.closed ? t("Merged and closed the sector {name}") : t("Merged the sector {name}"), titles: { name: sector?.name ?? "" } });
            void readGit.current?.();
        }
    };
    /** A card dropped into another sector's frame moves there (PP-724); one at work is asked about first. */
    geometry.current.dropped = (card, spot) => {
        if (!card.startsWith("s") || !geometry.current.steers) {
            return;
        }

        const size = geometry.current.model.sizeOf(card);
        const [x, y] = [spot.x + size.w / 2, spot.y + size.h / 2];
        const frame = geometry.current.model.sectors.find((each) => !each.cards.includes(card) && x >= each.x && x <= each.x + each.w && y >= each.y && y <= each.y + each.h);

        if (frame === undefined) {
            return;
        }

        if (AT_WORK.has(geometry.current.moods?.get(card))) {
            ask({
                title: t("Move {title} into the sector {name}?", { title: titleOfId(card.slice(1)), name: frame.name }),
                yes: t("Move"),
                items: [],
                note: t("It is at work: it goes on in the sector's folder ({folder}) from its next step.", { folder: frame.folder }),
                run: async () => {
                    await moveSector(frame.id, [card], false);
                    setDialog(null);
                },
            });
        } else {
            void moveSector(frame.id, [card], false);
        }
    };
    /** A sector's menu, at its label: a new session in it, the selected card into it, merge it, close it. */
    const [onSectorMenu] = useState(() => (id, button) => {
        const sector = geometry.current.sectorsAll[id];
        const chosen = geometry.current.selected;
        const may = geometry.current.steers;
        const frame = geometry.current.model.sectors.find((each) => each.id === id);
        // A new one stands by its sessions, inside the frame's foot (or beside, where that is taken).
        const point = frame === undefined ? pointOf() : { x: frame.x + frame.w / 2, y: frame.y + frame.h - CARD.h / 2 };

        geometry.current.popupAt(button, sector?.name ?? t("Sector"), [
            ...(may ? [{ label: t("New session in it…"), small: sector?.folder, part: "grid-sector-start", run: () => setDialog({ kind: "new", point, sector: id, folder: sector?.folder }) }] : []),
            ...(may && chosen?.startsWith("s") && !sector?.members.includes(Number(chosen.slice(1)))
                ? [{ label: t("Move {title} into it", { title: titleOfId(chosen.slice(1)) }), part: "grid-sector-move", run: () => void moveSector(id, [chosen], false) }]
                : []),
            ...(may && sector?.kind === "worktree" && pocket.me()?.role === "owner"
                ? [{ label: t("Merge…"), small: t("into the project's branch"), part: "grid-sector-merge", run: () => setDialog({ kind: "merge", sector: id }) }]
                : []),
            ...(may ? [{ label: t("Close the sector"), small: sector?.kind === "worktree" ? t("its branch stays") : undefined, part: "grid-sector-close", danger: true, run: () => closeSector(id) }] : []),
        ]);
    });
    const makeCell = async (cards, request) => {
        const answer = await call("cell", { place: geometry.current.place, action: "make", cards, ...request });

        if (answer !== undefined) {
            setDialog(null);
            setPicked(null);
            setToast({ text: tn(cards.length, "Made a cell of {n} session", "Made a cell of {n} sessions") });
        }
    };
    const tellCell = async (id, text, done) => {
        const answer = await call("cell", { action: "tell", id, text, key: crypto.getRandomValues(new Uint32Array(4)).join("-") });

        if (answer !== undefined) {
            done();
            setDialog(null);
            setToast({ text: tn(answer.told.length, "Told {n} session", "Told {n} sessions") });
        }
    };
    const [onTell] = useState(() => (id) => (setMenu(null), setDialog({ kind: "tell", id })));
    const setGuard = (asked) => {
        const here = geometry.current.place;

        setView((was) => (was === null ? was : { ...was, settings: { ...was.settings, [here]: { ...was.settings?.[here], guard: { ...was.settings?.[here]?.guard, ...asked } } } }));
        void call("guard", { place: here, ...asked });
    };
    /** Behind "N running": the sheet with Freeze and the kill switch, with what the kill switch ends named (read now). */
    const openRunning = () => {
        const here = geometry.current.place;

        setMenu(null);
        setPopup(null);
        setDialog({ kind: "running", loading: true, items: [] });
        pocket.api(`kill?place=${encodeURIComponent(here)}`).then(
            (answer) => setDialog((was) => (was?.kind === "running" ? { ...was, loading: false, items: answer.items } : was)),
            (error) => (setDialog(null), failed(error)),
        );
    };
    const freeze = async (frozen) => {
        const here = geometry.current.place;
        const answer = await call("freeze", { place: here, frozen });

        if (answer !== undefined) {
            setDialog(null);
            setView((was) => (was === null ? was : { ...was, settings: answer.settings }));
            setToast(
                frozen
                    ? { text: t("Froze the grid: no new run starts; what runs finishes"), undo: () => (setToast(null), void freeze(false)) }
                    : { text: answer.released > 0 ? tn(answer.released, "Unfroze the grid: {n} held message went", "Unfroze the grid: {n} held messages went") : t("Unfroze the grid") },
            );
        }
    };
    const killGrid = async (processes) => {
        const answer = await call("kill", { place: geometry.current.place, processes });

        if (answer !== undefined) {
            setDialog(null);
            setToast({ text: tn(answer.stopped, "Stopped {n} run; the grid stays frozen", "Stopped {n} runs; the grid stays frozen"), action: { label: t("Unfreeze"), run: () => (setToast(null), void freeze(false)) } });
        }
    };
    /** What can be done with the picked cards, at the pick bar's ⋯: a cell of them, a sector of them, into a sector. */
    const pickedMore = (button) => {
        const ids = [...(geometry.current.picked ?? [])].filter((id) => byId.has(id) && id.startsWith("s"));

        geometry.current.popupAt(button, t("Picked cards"), [
            ...(ids.length >= 2 ? [{ label: t("Make a cell of them…"), small: t("one goal, one lead"), part: "grid-pick-cell", run: () => setDialog({ kind: "cell", cards: ids }) }] : []),
            ...(ids.length >= 1 ? [{ label: t("Make a sector of them…"), small: t("a worktree of their own"), part: "grid-pick-sector", run: () => setDialog({ kind: "sector", cards: ids }) }] : []),
            ...(ids.length >= 1 ? sectorsHere().map(([id, sector]) => ({ label: t("Into the sector {name}", { name: sector.name }), part: `grid-pick-into-${id}`, run: () => void moveSector(id, ids, false) })) : []),
        ]);
    };

    /** What can be done with a card, for its menu. */
    const itemsOf = (card) => {
        // A cell of sessions (PP-723): tell everyone, open its lead, break it up.
        if (card.startsWith("g")) {
            const group = model.groups.find((each) => each.id === card);

            return group === undefined
                ? []
                : [
                      ...(steers ? [{ label: t("Tell everyone…"), small: t("one message to each"), part: "grid-group-tell-menu", run: () => onTell(card) }] : []),
                      { label: t("Open {title}", { title: titleOfId(group.lead) }), small: t("its lead"), part: "grid-open", run: () => (setMenu(null), pocket.openConversation(group.lead)) },
                      ...(steers ? [{ label: t("Break up the cell"), small: t("its sessions show as cards again"), part: "grid-group-close", run: () => (setMenu(null), void call("cell", { action: "close", id: card })) }] : []),
                  ];
        }

        // A session's subagents' cell (PP-712): its lead, a new subagent, fold them behind it.
        if (card.startsWith("c")) {
            const lead = Number(card.slice(1));

            return [
                { label: t("Open {title}", { title: titleOfId(lead) }), part: "grid-open", run: () => (setMenu(null), open(`s${lead}`)) },
                ...(steers ? [{ label: t("New subagent…"), part: "grid-subagent-open", run: () => (setMenu(null), setDialog({ kind: "subagent", id: lead })) }] : []),
                { label: t("Fold its subagents behind it"), part: "grid-fold-menu", run: () => (setMenu(null), onFold(`s${lead}`)) },
            ];
        }

        if (card.startsWith("n")) {
            const note = notes[card];

            return [
                { label: t("Join to a session…"), small: t("that session is told of it"), part: "grid-note-join", run: () => startConnect(card) },
                ...["linked", "grid", "global"]
                    .filter((tell) => tell !== note?.tell)
                    .map((tell) => ({ label: t("Tell: {who}", { who: tellWords(tell) }), part: `grid-note-tell-${tell}`, run: () => (setMenu(null), void call("note-tell", { id: card, tell })) })),
                { label: t("Take off the grid"), small: t("its page stays in Documents"), part: "grid-remove", run: () => (setMenu(null), change(removeOps(all, place, [card]), t("Took the note off the grid"))) },
                {
                    label: t("Delete the note"),
                    part: "grid-note-delete",
                    danger: true,
                    run: () =>
                        ask({
                            title: t("Delete the note {title}?", { title: note?.title ?? "" }),
                            yes: t("Delete"),
                            danger: true,
                            items: [],
                            note: t("Its page is deleted from Documents, which can bring it back; the sessions are no longer told of it."),
                            run: async () => ((await call("note-delete", { id: card })) !== undefined && setDialog(null)),
                        }),
                },
            ];
        }

        const found = byId.get(card);

        if (found === undefined) {
            return [];
        }

        const { entry } = found;
        const working = entry.state === "working" || entry.state === "limited";
        const items = [{ label: t("Open"), part: "grid-open", run: () => (setMenu(null), open(card)) }];

        if (entry.interview !== undefined) {
            items.push({ label: t("Answer Pi's questions"), part: "grid-answer-menu", run: () => (setMenu(null), answer(card)) });
        }

        if (entry.kind === "session" && model.folds.has(entry.id)) {
            items.push({ label: folded.has(entry.id) ? t("Show its subagents") : t("Fold its subagents behind it"), part: "grid-fold-menu", run: () => (setMenu(null), onFold(card)) });
        }

        if (steers && entry.kind === "session" && (model.offGrid.get(entry.id)?.length ?? 0) > 0) {
            items.push({ label: t("Linked sessions…"), small: t("put them on the grid by it"), part: "grid-linked-menu", run: () => (setMenu(null), setLinkedFor(card)) });
        }

        // What a person hides is theirs: a viewer hides cards too (PP-718).
        const hiding =
            entry.kind !== "session"
                ? []
                : model.hidden.has(card)
                  ? [{ label: t("Show"), small: t("it is hidden here"), part: "grid-show", run: () => hideCards([card], false) }]
                  : [{ label: t("Hide"), small: t("it stays on the grid with its place"), part: "grid-hide", run: () => hideCards([card], true) }];
        // PP-719: the grid's main card, as the person has it; and picking several, from this one.
        const marked = gridSettings[place]?.main === card;
        const looks =
            entry.kind !== "session"
                ? []
                : [
                      marked
                          ? { label: t("Not the main card"), small: t("the grid chooses again"), part: "grid-main-off", run: () => makeMain(null) }
                          : model.hub === card
                            ? { label: t("Keep as the main card"), small: t(model.hubWhy === "lead" ? "its board's main session" : "most cards hang from it"), part: "grid-main", run: () => makeMain(card) }
                            : { label: t("Make main"), small: t("larger, in the middle of a tidy"), part: "grid-main", run: () => makeMain(card) },
                      { label: t("Pick several"), small: t("to hide or take off at once"), part: "grid-pick-start", run: () => (setMenu(null), setPicked(new Set([card]))) },
                  ];

        if (!steers) {
            return [...items, ...looks, ...hiding];
        }

        if (entry.kind === "subagent") {
            return [...items, { label: t("Make a session of it"), small: t("with its whole history"), part: "grid-fork", run: () => (setMenu(null), void forkCard(card)) }];
        }

        // PP-723: its sector, and its cell.
        const inSector = sectorOf(entry.id);
        const sectoring = [
            ...(inSector === undefined
                ? [
                      { label: t("Make a sector with it…"), small: t("a worktree of its own"), part: "grid-sector-new-open", run: () => (setMenu(null), setDialog({ kind: "sector", cards: [card] })) },
                      ...sectorsHere().map(([id, sector]) => ({ label: t("Into the sector {name}", { name: sector.name }), small: t("it works in its folder"), part: `grid-sector-into-${id}`, run: () => (setMenu(null), void moveSector(id, [card], false)) })),
                  ]
                : [{ label: t("Out of the sector {name}", { name: inSector[1].name }), small: t("back to the project's folder"), part: "grid-sector-out", run: () => (setMenu(null), void moveSector(inSector[0], [card], true)) }]),
            ...(found.group === undefined
                ? []
                : [{ label: t("Out of the cell"), part: "grid-group-leave", run: () => (setMenu(null), void call("cell", { action: "edit", id: found.group, remove: [card] })) }]),
        ];

        return [
            ...items,
            { label: t("Send a message…"), part: "grid-send-open", run: () => (setMenu(null), setDialog({ kind: "send", id: entry.id })) },
            { label: t("Connect to…"), small: t("a line that carries messages"), part: "grid-connect-open", run: () => startConnect(card) },
            { label: t("New subagent…"), part: "grid-subagent-open", run: () => (setMenu(null), setDialog({ kind: "subagent", id: entry.id })) },
            { label: t("Fork"), small: t("a new session with its history"), part: "grid-fork", run: () => (setMenu(null), void forkCard(card)) },
            ...(working ? [{ label: t("Stop"), part: "grid-stop", danger: true, run: () => stopSession(entry.id) }] : []),
            ...looks,
            ...sectoring,
            ...hiding,
            { label: t("Archive"), part: "grid-archive", danger: true, run: () => archiveSession(entry.id) },
            { label: t("Take off the grid"), small: t("the session stays as it is"), part: "grid-remove", run: () => askRemove(card) },
        ];
    };

    // The same function on every draw, so the cards (memoized) draw again only as what they show changes.
    const [open] = useState(() => (id) => {
        const card = geometry.current.byId.get(id);

        if (card !== undefined) {
            pocket.openConversation(card.entry.id);
        }
    });
    // Pi's questions, answered where the card is (PP-702): the app's form, over the grid.
    const [answer] = useState(() => (id) => {
        const asked = geometry.current.byId.get(id)?.entry.interview;

        if (asked !== undefined) {
            pocket.openInterview(asked.conversationId, asked.callId);
        }
    });
    const [onMore] = useState(() => (id, button) => {
        const box = button.getBoundingClientRect();
        const area = stage.current.getBoundingClientRect();

        // Under the button, its right edge by the button's, within the stage (a card at the left edge, a long menu low down).
        const rows = geometry.current.menuRows?.(id) ?? 3;

        setMenu({
            id,
            at: {
                x: Math.max(8, Math.min(box.right - area.left, area.width - 8) - 200),
                y: Math.max(8, Math.min(box.bottom - area.top + 4, area.height - 8 - rows * 48 - 8)),
            },
        });
    });
    // A card's message box (PP-712): what it sends goes to its session as the person's own words; its conversation shows it.
    const [onSend] = useState(() => (session, text) =>
        pocket.api("send", { id: session, text }).then(
            () => true,
            (error) => (failed(error), false),
        ),
    );
    // Its + : more for its session, at the button.
    const [onAdd] = useState(() => (id, button) => {
        const { byId: cards, steers: may } = geometry.current;
        const entry = cards.get(id)?.entry;

        if (entry === undefined) {
            return;
        }

        geometry.current.popupAt(button, entry.title, [
            ...(may
                ? [
                      { label: t("New subagent…"), part: "grid-subagent-open", run: () => setDialog({ kind: "subagent", id: entry.id }) },
                      { label: t("Connect to…"), small: t("a line that carries messages"), part: "grid-connect-open", run: () => geometry.current.startConnect(id) },
                      { label: t("Fork"), small: t("a new session with its history"), part: "grid-fork", run: () => void geometry.current.forkCard(id) },
                  ]
                : []),
            { label: t("Open the session"), small: t("files, pictures and voice are there"), part: "grid-open", run: () => open(id) },
        ]);
    });
    // Writing in a card selects it, and keeps it in view above the keyboard.
    const [onFocus] = useState(() => (id) => {
        setSelected(id);
        requestAnimationFrame(() => geometry.current.keepInView(id));
    });

    // ─── A card over the whole screen, on a phone (PP-740, `inside.js`) ───
    /** Open card `id` over the whole screen (a cell's: its first member); false where it has no page. */
    geometry.current.enter = (id) => {
        const index = placeIn(geometry.current.order, id);

        if (index === -1) {
            return false;
        }

        setSelected(null);
        setMenu(null);
        setPopup(null);
        setInside({ at: geometry.current.order[index].id, leaving: false });

        return true;
    };
    /** Where card `id` is on the screen, from the page's corner (where the open card's layer is). */
    const [rectOf] = useState(() => (id) => {
        const box = geometry.current.boxOf(id);
        const cam = camera.current;

        if (box === undefined || cam === null || stage.current === null || pageRoot.current === null) {
            return undefined;
        }

        const [area, root] = [stage.current.getBoundingClientRect(), pageRoot.current.getBoundingClientRect()];
        const from = toView(cam, box);

        return { left: area.left - root.left + from.x, top: area.top - root.top + from.y, width: box.w * cam.zoom, height: box.h * cam.zoom };
    });
    /**
     * Back to the map, where it was: the card it goes back into comes in sight at once first, at the zoom the map has, where
     * a swipe went to one out of it (Kurowire's `bring`); then it shrinks into it.
     */
    const [leave] = useState(() => () => {
        const now = geometry.current.inside;

        if (now === null || now.leaving) {
            return;
        }

        const card = geometry.current.order[placeIn(geometry.current.order, now.at)]?.card;
        const box = card === undefined ? undefined : geometry.current.boxOf(card);
        const cam = camera.current;

        if (box !== undefined && cam !== null && !allWithin([box], viewOf(cam, size.current))) {
            cancelAnimationFrame(flight.current);
            setCamera(centredOn(box, size.current, cam.zoom, room()));
        }

        setInside({ ...now, leaving: true });
    });
    const [onLeft] = useState(() => () => setInside(null));
    const [onAt] = useState(() => (id) => setInside((was) => (was === null || was.leaving ? was : { ...was, at: id })));
    /** What a page shows: a session's title, how it does and its last line, whether Pi asks; a note's words. */
    const factsOf = (id) => {
        if (id.startsWith("n")) {
            return { title: notes[id]?.title ?? "", body: notes[id]?.body ?? "" };
        }

        const entry = byId.get(id)?.entry;

        if (entry === undefined) {
            return { title: "", body: "" };
        }

        const mood = moodOf(entry, entry.kind === "session" ? { unseen: pocket.unseen(entry.id), linkedWork: model.linked.has(entry.id) } : {});
        const face = faceFor(entry, { mood, lines: lastLines, parent: entry.parent === undefined ? undefined : entries.get(entry.parent) });

        const plan = planFor(entry, mood, Date.now());

        // A subagent has no box of its own, as on the map: its session gives it its work.
        return { session: entry.id, title: entry.title, mood, ...saidOf(mood, plan, face), plan, planOpen: plansOpen.has(id), last: face.last, asks: entry.interview !== undefined, writes: entry.kind === "session" };
    };
    // ─── PP-741: who has something for you, and going round them (Kurowire's `phone/line.tsx` `useForYou`, `phone/phone.tsx` `useRound`) ───
    /** Who asks you something, then who failed, then answers you have not seen; each in the grid's order. */
    const forYou = order
        .flatMap((page, index) => {
            const entry = page.kind === "session" && !model.faded.has(page.card) ? byId.get(page.id)?.entry : undefined;
            const mood = entry === undefined ? undefined : moodOf(entry, entry.kind === "session" ? { unseen: pocket.unseen(entry.id), linkedWork: model.linked.has(entry.id) } : {});

            return URGENT.includes(mood) ? [{ id: page.id, title: entry.title, mood, index }] : [];
        })
        .sort((one, other) => URGENT.indexOf(one.mood) - URGENT.indexOf(other.mood) || one.index - other.index);
    /** Whom one went to since "N for you" at the foot began the round; it ends on the map. */
    const [round, setRound] = useState(null);

    useEffect(() => {
        if (inside === null) {
            setRound(null);
        }
    }, [inside === null]);

    /** The first who has something for you, over the whole screen: the round begins. */
    const startRound = () => {
        const [first] = forYou;

        if (first !== undefined && geometry.current.enter(first.id)) {
            setRound(new Set([first.id]));
        }
    };
    // In the round, the next one not gone to yet; none while the one open asks you something (that waits for you first).
    const asks = inside !== null && forYou.some((each) => each.id === inside.at && each.mood === "calls");
    const nextOne = round === null || inside === null || inside.leaving || asks ? undefined : forYou.find((each) => each.id !== inside.at && !round.has(each.id));
    const [onNext] = useState(() => (id) => {
        setRound((was) => new Set([...(was ?? []), id]));
        onAt(id);
    });
    // Its + : what else for its session, without what needs the map (a line drawn from it).
    const [onInsideAdd] = useState(() => (id, button) => {
        const { byId: cards, steers: may } = geometry.current;
        const entry = cards.get(id)?.entry;

        if (entry === undefined) {
            return;
        }

        geometry.current.popupAt(button, entry.title, [
            ...(may
                ? [
                      { label: t("New subagent…"), part: "grid-subagent-open", run: () => setDialog({ kind: "subagent", id: entry.id }) },
                      { label: t("Fork"), small: t("a new session with its history"), part: "grid-fork", run: () => void geometry.current.forkCard(id) },
                  ]
                : []),
            { label: t("Open the session"), small: t("files, pictures and voice are there"), part: "grid-open", run: () => open(id) },
        ]);
    });
    // The phone's back (a swipe from its edge, the browser's) leads out of the card first, then out of the grid.
    pocket.useBack(inside !== null && !inside.leaving, leave);
    // A card taken off the grid meanwhile leaves one on the map.
    useEffect(() => {
        if (inside !== null && placeIn(order, inside.at) === -1) {
            setInside(null);
        }
    }, [inside, order]);
    // In and out of a card: the map's conversations stop while one is in (the card's own is the one), and come again after.
    useEffect(() => schedule(), [inside === null]);
    // Once the card has grown over it (Kurowire's `GROWN`), the map is not drawn under it; it is again as it goes back.
    const [grown, setGrown] = useState(false);
    const under = inside !== null && !inside.leaving && grown;

    useEffect(() => {
        if (inside === null || inside.leaving) {
            setGrown(false);

            return;
        }

        const wait = setTimeout(setGrown, GROWN_MS, true);

        return () => clearTimeout(wait);
    }, [inside === null || inside.leaving]);
    // The last lines of the sessions beside the one open, as the map asks for those in sight.
    useEffect(() => {
        const index = inside === null ? -1 : placeIn(order, inside.at);

        if (index === -1) {
            return;
        }

        const near = order.slice(Math.max(0, index - 2), index + 3).flatMap((page) => {
            const entry = byId.get(page.id)?.entry;

            return entry?.kind === "session" && entry.lastLine === undefined && (entry.state === "idle" || entry.state === "settled") ? [entry.id] : [];
        });

        askLines(near, setLastLines);
    }, [inside?.at, order]);
    // Its "+N linked" (PP-718): the list of its linked sessions not on this grid, to put by it.
    const [onLinked] = useState(() => (id) => (setMenu(null), setPopup(null), setLinkedFor(id)));
    // A way to a linked card out of sight (PP-745): the camera flies there.
    const [onStub] = useState(() => (id) => geometry.current.showStub(id));
    const [onNewAgent] = useState(() => (lead) => setDialog({ kind: "subagent", id: lead }));
    const [onMessage] = useState(() => (lead) => setDialog({ kind: "send", id: lead }));
    const [onFold] = useState(() => (id) => {
        const session = Number(id.slice(1));

        setFolded((was) => {
            const next = new Set(was);

            next.has(session) ? next.delete(session) : next.add(session);

            return next;
        });
    });

    // ─── The camera: one transform written a frame, never a redraw ───
    const paint = () => {
        frame.current = 0;

        const element = stage.current;
        const cam = camera.current;

        if (element === null || world.current === null || cam === null) {
            return;
        }

        world.current.style.transform = `scale(${cam.zoom}) translate(${-cam.x}px, ${-cam.y}px)`;

        // The dots of the grid: a layer a tile larger than the view, moved by a transform within one tile (a pan paints
        // nothing), drawn again only as the zoom changes their spacing.
        const unit = 20 * (cam.zoom < 0.35 ? 4 : cam.zoom < 0.7 ? 2 : 1) * cam.zoom;
        const mod = (value) => ((value % unit) + unit) % unit;

        if (dots.current !== null) {
            if (painted.current.unit !== unit) {
                painted.current.unit = unit;
                dots.current.style.backgroundSize = `${unit}px ${unit}px`;
                dots.current.style.inset = `${-unit}px`;
            }

            dots.current.style.transform = `translate(${-mod(cam.x * cam.zoom)}px, ${-mod(cam.y * cam.zoom)}px)`;
        }

        const far = cam.zoom < FAR;
        // Between far and near, an open card is the compact card (PP-712): its conversation is too small to read.
        const mid = !far && cam.zoom < nearZoom();

        element.toggleAttribute("data-far", far);
        element.toggleAttribute("data-mid", mid);
        // A card's ways to the cards it is linked to out of sight, from 40 % up (PP-745): they stay drawn, in or out of sight.
        element.toggleAttribute("data-stubs", cam.zoom >= STUBS_ZOOM);
        // The main card, drawn larger (PP-719), shows its conversation from a zoom as much farther out.
        element.toggleAttribute("data-hub-near", mid && cam.zoom >= nearZoom() / HUB_SCALE);

        // Zoomed out, a line's words would cover the cards: a dot in its colour, its words in its name. Not before far out
        // (PP-738): from there up, a task's or a message's words read on its line, as Kurowire's.
        element.toggleAttribute("data-small-labels", far);

        // The letters far out and a line's words are sized as the camera rests (`thicken`), not at each step of a pinch:
        // here when it is not moving (a resize that fits it again, the first paint).
        if (painted.current.thick === "" || !moving.current) {
            thicken();
        }

        if (zoomWords.current !== null) {
            zoomWords.current.textContent = `${Math.round(cam.zoom * 100)}%`;
        }

        // How fast it goes on the screen: slowly, what comes in sight is filled under way (PP-739).
        const at = performance.now();
        const last = lastPaint.current;

        slow.current = last !== null && last.zoom === cam.zoom && (Math.hypot(cam.x - last.x, cam.y - last.y) * cam.zoom) / Math.max(1, at - last.at) < SLOW;
        lastPaint.current = { x: cam.x, y: cam.y, zoom: cam.zoom, at };

        paintMap();
        cull();

        // At rest, or slowly and at most every `LOOK_MS` (Kurowire's `useSight`, `grid/stage.ts`).
        if (!moving.current || (slow.current && at - lookedAt.current >= LOOK_MS)) {
            lookedAt.current = at;
            lookAround();
        }

        if (keepWriting.current) {
            keepWriting.current = false;

            const writing = writingIn();

            if (writing !== undefined) {
                keepInView(writing);
            }
        }
    };
    /**
     * Lines thicker far out, as Kurowire's (`--thick`: 0.85 of the inverse of the zoom, between 1 and 3.4), so they still
     * show at 15 %: set on their layer alone once the camera rests (a pan or a pinch restyles nothing), and as it changes.
     */
    const thicken = () => {
        const cam = camera.current;

        if (cam === null || linesLayer.current === null) {
            return;
        }

        const thick = Math.min(3.4, Math.max(1, 0.85 / cam.zoom)).toFixed(2);

        if (painted.current.thick !== thick) {
            painted.current.thick = thick;
            linesLayer.current.style.setProperty("--grid-thick", thick);
            pulses.current?.style.setProperty("--grid-thick", thick);
        }

        // How far out the view rests (Kurowire's `--kurowire-unzoom` as `camera.resting` sets it, PP-738): a card's ring far
        // out and a selected card's are as thick on the screen from anywhere. Set as the camera rests, never while it moves.
        const resting = Math.max(1, 1 / cam.zoom).toFixed(2);

        if (painted.current.resting !== resting && stage.current !== null) {
            painted.current.resting = resting;
            stage.current.style.setProperty("--grid-resting", resting);
        }

        // Letters far out are as large as near ones at this zoom, in steps of 5% (a collapsed card's glance, a note's
        // title), and a drawn line's words keep their size on screen when zoomed out (a 40 px tap target, readable). Both
        // are set on the stage, so every card's style is worked out again with them: as the view rests (Kurowire's
        // `camera.resting`, `parts/from-afar.tsx`: "laid out anew by it, so only once the view rests"), never at each
        // step of a pinch, which scales them with the plane meanwhile (PP-738, measured: grid-ui's 60-card pinch).
        const steps = Math.exp(Math.round(Math.log(1 / cam.zoom) / Math.log(1.05)) * Math.log(1.05)).toFixed(3);
        const unzoom = cam.zoom < FAR ? steps : painted.current.unzoom || "1";
        const label = cam.zoom >= 1 ? "1" : steps;

        if (stage.current !== null && painted.current.unzoom !== unzoom) {
            painted.current.unzoom = unzoom;
            stage.current.style.setProperty("--grid-unzoom", unzoom);
        }

        if (stage.current !== null && painted.current.label !== label) {
            painted.current.label = label;
            stage.current.style.setProperty("--grid-label", label);
        }
    };
    const schedule = () => {
        frame.current ||= requestAnimationFrame(paint);
    };
    const setCamera = (next, save = true) => {
        camera.current = next;
        // Moved by the person or a flight: the view is theirs now, and a new size keeps it.
        fitting.current = false;
        schedule();
        // A layer of its own while it moves, so a pan or a pinch costs no painting; let go of a moment after, so the
        // letters are drawn again sharp at the zoom it stopped at.
        world.current?.style.setProperty("will-change", "transform");
        moving.current = true;
        clearTimeout(settleTimer.current);
        settleTimer.current = setTimeout(() => {
            moving.current = false;
            world.current?.style.removeProperty("will-change");
            thicken();
            // At rest: what is on each card is decided anew (PP-739).
            lookAround();
        }, 250);

        if (save) {
            clearTimeout(saveTimer.current);
            saveTimer.current = setTimeout(() => localStorage.setItem(cameraKey(geometry.current.place), JSON.stringify(camera.current)), 400);
        }
    };
    /** The camera flies to `to` (a finite flight of a moment, on frames; at once with reduced motion). */
    const flyTo = (to) => {
        cancelAnimationFrame(flight.current);

        if (reduced.matches || camera.current === null) {
            setCamera(to);

            return;
        }

        const from = camera.current;
        const start = performance.now();
        const step = (now) => {
            const t = Math.min(1, (now - start) / FLIGHT_MS);

            setCamera(flightAt(from, to, t, size.current));
            flight.current = t < 1 ? requestAnimationFrame(step) : 0;

            // Where it was flying to was worked out for the stage as it was: a keyboard that came meanwhile leaves the
            // card written in behind it, so it comes into view again as the flight lands.
            const writing = t < 1 ? undefined : writingIn();

            if (writing !== undefined) {
                keepInView(writing);
            }
        };

        flight.current = requestAnimationFrame(step);
    };
    /** Every card's box and every cell's that shows, as large as each is now (not the notes'); `every`: the hidden ones' too. */
    const boxes = (every = false) => {
        const { model: now, boxOf: box } = geometry.current;

        return (every ? [...now.allCards.filter((card) => !now.grouped.has(card.entry.id)), ...now.allCells, ...now.groups] : [...now.cards, ...now.cells, ...now.groups]).flatMap((card) =>
            box(card.id) === undefined ? [] : [box(card.id)],
        );
    };
    const fitTo = (list) => flyTo(fitted(list, size.current, room(), 1));
    /**
     * The view that shows every card, and every sector's frame with its label on top (PP-723: the label stands above the
     * frame at a fixed size on screen, so there is room for it under the chips).
     */
    const showing = () => {
        const frames = geometry.current.model.sectors ?? [];
        const clear = room();

        return fitted([...boxes(), ...frames.map((frame) => ({ id: frame.id, x: frame.x, y: frame.y, w: frame.w, h: frame.h }))], size.current, frames.length === 0 ? clear : { ...clear, top: clear.top + 48 }, 1);
    };
    const fit = () => flyTo(showing());
    const zoomBy = (factor, at = { x: size.current.width / 2, y: size.current.height / 2 }) => setCamera(zoomedTo(camera.current, camera.current.zoom * factor, at));
    /** The view's middle on a grid point (the small map's), at the zoom it has. */
    const centreOn = (point, zoom = camera.current.zoom) => setCamera({ x: point.x - size.current.width / 2 / zoom, y: point.y - size.current.height / 2 / zoom, zoom });
    /**
     * Fly to a card, near enough to read it: its conversation shows (an open card fills the view's width on a phone, as
     * much as the view allows), never farther than the view was.
     */
    const goTo = (id) => {
        const box = geometry.current.boxOf(id);

        if (box !== undefined) {
            const clear = room();
            const fill = Math.min(1, (size.current.width - 24) / box.w, (size.current.height - clear.top - clear.bottom) / box.h);
            // The main card is drawn larger (PP-719): it reads as near at a zoom as much farther out.
            const scale = id === geometry.current.model.hub ? HUB_SCALE : 1;

            flyTo(centredOn(box, size.current, Math.max(camera.current.zoom, nearZoom() / scale, Math.min(fill, (phone.matches ? 1 : 0.9) / scale)), clear));
        }
    };
    /**
     * Keep a card in view while one writes in it (PP-712): the keyboard takes the lower part of a phone's screen, so the
     * grid moves the card's message box up above it, and the card in from the sides; at once, not a flight.
     */
    const keepInView = (id) => {
        const box = geometry.current.boxOf(id);
        const cam = camera.current;

        if (box === undefined || cam === null || stage.current === null) {
            return;
        }

        // What of the stage shows above the keyboard: the visual viewport's bottom, where a browser has one.
        const top = stage.current.getBoundingClientRect().top;
        const shown = Math.min(size.current.height, (visualViewport?.height ?? innerHeight) + (visualViewport?.offsetTop ?? 0) - top);
        const [from, to] = [toView(cam, box), toView(cam, { x: box.x + box.w, y: box.y + box.h })];
        // The message box is at the card's foot: its foot comes above the keyboard first. Its head comes into view only
        // when the whole card fits; else a second call (the stage's size comes a moment after the keyboard's) would
        // bring the head back down, and the box under the keyboard with it.
        const fits = to.y - from.y <= shown - 16;
        const dy = to.y > shown - 8 ? to.y - (shown - 8) : from.y < 8 && fits ? from.y - 8 : 0;
        const dx = from.x < 8 ? from.x - 8 : to.x > size.current.width - 8 ? Math.min(to.x - (size.current.width - 8), from.x - 8) : 0;

        if (dx !== 0 || dy !== 0) {
            cancelAnimationFrame(flight.current);
            setCamera(pannedBy(cam, -dx, -dy));
        }
    };
    /** The card whose message box has the focus, if any. */
    const writingIn = () => document.activeElement?.closest?.(".grid-card-composer")?.closest("[data-card]")?.dataset.card;
    /**
     * A card's element, made again only when what it shows changed: the same element as before tells Preact to leave it
     * be, so a draw (a drag, a pan's end, any change elsewhere) redraws only the cards that changed.
     */
    const cardNode = (props) => {
        const was = cards.current.get(props.id);

        if (was !== undefined && Object.keys(props).every((key) => key === "folds" || key === "rows" || key === "badges" || key === "plan" || key === "stubs" || Object.is(was.props[key], props[key]))) {
            return was.node;
        }

        const node = props.group
            ? html`<${GroupCard} key=${props.id} ...${props} rows=${props.rows} />`
            : props.cell
              ? html`<${CellCard} key=${props.id} ...${props} rows=${props.rows} />`
              : html`<${AgentCard} key=${props.id} ...${props} fold=${props.folds} badges=${props.badges} />`;

        cards.current.set(props.id, { props, node });

        return node;
    };

    /** A line's element, made again only when what it shows changed (PP-738), as `cardNode`. */
    const lineNode = (props) => {
        const was = lineNodes.current.get(props.id);

        if (was !== undefined && Object.keys(props).every((key) => Object.is(was.props[key], props[key]))) {
            return was.node;
        }

        const node = html`<${GridLine} key=${props.id} ...${props} />`;

        lineNodes.current.set(props.id, { props, node });

        return node;
    };

    // "See on the grid" (`focus`): fly to that session's card, on the grid it is on; one on no grid opens its own grid,
    // with an Add.
    useEffect(() => {
        if (view === null || focus === undefined) {
            return;
        }

        const entry = view.entries.get(Number(focus));
        const on = gridOf(view.spots, Number(focus));

        if (on !== undefined && (view.hidden?.[on] ?? []).includes(sessionCard(Number(focus)))) {
            // Hidden there (PP-718): it says so, and shows it again on a word.
            setChosen(on);
            setToast({
                text: t("{title} is hidden on the grid"),
                titles: { title: entry?.title ?? `#${focus}` },
                action: { label: t("Show"), run: () => (setToast(null), hideCards([sessionCard(Number(focus))], false, false), setTimeout(() => goTo(sessionCard(Number(focus))), 120)) },
            });
        } else if (on !== undefined) {
            setChosen(on);
            setTimeout(() => goTo(sessionCard(Number(focus))), 120);
        } else if (entry !== undefined) {
            setChosen(placeOf(entry));
            setToast({
                text: t("{title} is on no grid yet"),
                titles: { title: entry.title },
                action: { label: t("Add it"), run: () => (setToast(null), addSessions([entry.id])) },
            });
        }
    }, [view === null, focus]);

    /** The next card whose Kuro calls for you, after the one shown last (Kurowire's \".\" and its \"N for you\"). */
    const nextNeeding = () => {
        const calling = geometry.current.model.cards.filter((card) => !geometry.current.model.faded.has(card.id) && geometry.current.moods?.get(card.id) === "calls");

        if (calling.length === 0) {
            return;
        }

        const at = calling[(calling.findIndex((card) => card.id === lastCalled.current) + 1) % calling.length];

        lastCalled.current = at.id;
        goTo(at.id);
    };

    /** The small map's box of what the view shows, over the cards' boxes (drawn as the cards change). */
    function paintMap() {
        const frameOf = mapFrame.current;
        const rect = mapView.current;
        const cam = camera.current;

        if (frameOf === null || rect === null || cam === null) {
            return;
        }

        const view = viewOf(cam, size.current);
        const x = Math.max(frameOf.x, view.x);
        const y = Math.max(frameOf.y, view.y);
        const right = Math.min(frameOf.x + frameOf.w, view.x + view.w);
        const bottom = Math.min(frameOf.y + frameOf.h, view.y + view.h);

        rect.setAttribute("x", String(x));
        rect.setAttribute("y", String(y));
        rect.setAttribute("width", String(Math.max(0, right - x)));
        rect.setAttribute("height", String(Math.max(0, bottom - y)));
    }

    /**
     * What each card has on it (PP-739, Kurowire's `SightStore.look`): those in sight and a little around it get theirs by how
     * large they are on the screen (`levelAt`), every other nothing; `sight.js` fills them from the middle outwards. As the
     * view rests, or while it goes slowly: never at each frame of a pan or a pinch.
     */
    function lookAround() {
        const cam = camera.current;

        if (cam === null || size.current.width === 0) {
            return;
        }

        countWork("sight");
        const view = viewOf(cam, size.current);
        const around = SOON / cam.zoom;
        const wide = { x: view.x - around, y: view.y - around, w: view.w + 2 * around, h: view.h + 2 * around };
        const middle = { x: view.x + view.w / 2, y: view.y + view.h / 2 };
        const want = new Map();

        for (const box of boxesIn(geometry.current.placed(), wide, () => countWork("sight.cards"))) {
            want.set(box.id, {
                look: levelAt(box, cam.zoom),
                away: Math.hypot(box.x + box.w / 2 - middle.x, box.y + box.h / 2 - middle.y),
                inView: overlapping(box, view),
            });
        }

        sight.look(want);
    }

    /** The last lines of idle sessions in sight are asked for, a few at a time. */
    function cull() {
        const cam = camera.current;

        if (cam === null) {
            return;
        }

        countWork("cull");
        const view = viewOf(cam, size.current);
        const { model: now } = geometry.current;
        const seen = () => countWork("cull.cards");
        const writing = document.activeElement?.closest?.(".grid-card-composer")?.closest("[data-card]")?.dataset.card;

        // The one written in and the one carried keep all on them wherever one looks (PP-739, Kurowire's `kept`).
        sight.keep([writing, geometry.current.drag?.card].filter((id) => id !== undefined));

        // The main card is drawn larger (PP-719): it reads from a zoom as much farther out.
        const hubNear = now.hub !== null && cam.zoom < nearZoom() && cam.zoom >= nearZoom() / HUB_SCALE && cam.zoom >= FAR;
        const talks = cam.zoom >= nearZoom() || hubNear;
        // The last lines of idle sessions in sight (`wide`), near enough to read them; the conversations of those in
        // sight and a quarter of the view around it (`around`). Far out a card says neither, so none is asked (PP-739:
        // looking from afar reads no session). The cards there are found by where they stand, never among all.
        const margin = MARGIN / cam.zoom;
        const wide = { x: view.x - margin, y: view.y - margin, w: view.w + margin * 2, h: view.h + margin * 2 };
        const around = { x: view.x - view.w * TALK_MARGIN, y: view.y - view.h * TALK_MARGIN, w: view.w * (1 + 2 * TALK_MARGIN), h: view.h * (1 + 2 * TALK_MARGIN) };
        const middle = { x: view.x + view.w / 2, y: view.y + view.h / 2 };
        const want = [];
        const near = [];

        if (cam.zoom >= FAR) {
            const reach = talks ? boundsOf([wide, around]) : wide;

            for (const at of boxesIn(geometry.current.placed(), reach, seen)) {
                const id = at.id;
                const card = id.startsWith("s") ? geometry.current.byId.get(id) : undefined;

                if (card?.entry !== undefined && (card.entry.state === "idle" || card.entry.state === "settled") && card.entry.lastLine === undefined && !asked.has(card.entry.id) && overlapping(at, wide)) {
                    want.push(card.entry.id);
                }

                // The cards that show their conversation (PP-712): open ones, the nearest the view's middle first, at
                // most `talksAtOnce`; and the one written in, wherever it is.
                if (talks && (id.startsWith("s") || id.startsWith("c")) && (!hubNear || id === now.hub) && (id.startsWith("c") || !geometry.current.isCollapsed(id)) && overlapping(at, around)) {
                    near.push({ id, far: Math.hypot(at.x + at.w / 2 - middle.x, at.y + at.h / 2 - middle.y) });
                }
            }

            askLines(want, setLastLines);
        }

        // While a card is open over the whole screen (PP-740) its conversation is the one; the map's wait under it.
        const talk = geometry.current.inside === null ? near.sort((a, b) => a.far - b.far).slice(0, talksAtOnce()).map((each) => each.id) : [];

        if (writing !== undefined && !talk.includes(writing)) {
            talk.push(writing);
        }

        const key = talk.toSorted().join(",");

        if (key !== geometry.current.talkKey) {
            geometry.current.talkKey = key;
            setTalking(new Set(talk));
        }
    }

    useLayoutEffect(() => {
        const element = stage.current;

        size.current = { width: element.clientWidth, height: element.clientHeight };

        const saved = kept(cameraKey(place), null);
        const valid = saved !== null && [saved.x, saved.y, saved.zoom].every(Number.isFinite);
        const view = valid ? { x: saved.x, y: saved.y, zoom: Math.min(2, Math.max(ZOOM_MIN, saved.zoom)) } : null;

        // Coming to a grid shows all of its cards, whoever came or moved since: the view kept from last time stays only
        // while every card is in it (Kurowire's rule).
        const stays = view !== null && allWithin(boxes(), viewOf(view, size.current));

        camera.current = stays ? view : showing();
        fitting.current = !stays;
        paint();

        const resize = new ResizeObserver(() => {
            size.current = { width: element.clientWidth, height: element.clientHeight };

            // A view fitted by itself and not moved since fits again to the stage's size: the page's stylesheet comes a
            // moment after its first draw on a slow load, and a phone turns.
            if (fitting.current) {
                camera.current = showing();
            }

            // The keyboard came or went while one writes in a card: the card stays in view, once the next frame has
            // the stage's new size laid out (a resize comes in steps, and a flight may be landing).
            keepWriting.current = true;
            schedule();
        });
        const viewport = () => {
            keepWriting.current = true;
            schedule();
        };

        resize.observe(element);
        visualViewport?.addEventListener("resize", viewport);

        return () => {
            resize.disconnect();
            visualViewport?.removeEventListener("resize", viewport);
            cancelAnimationFrame(frame.current);
            cancelAnimationFrame(flight.current);
            frame.current = 0;
        };
        // Again once the view has come: the first look shows its cards.
    }, [place, view === null]);

    // Cards came or went, or moved: which are in sight again, and the map.
    useEffect(() => schedule(), [model, drag]);

    // ─── Fingers, a mouse, its wheel and keys ───
    useEffect(() => {
        const element = stage.current;
        const gestures = createGestures();
        let timer = 0;
        let lifted = null;
        let dragFrame = 0;
        let pending = null;
        /** The last tap, for a second one on the same card; a conversation's fling going on. */
        let lastTap = { card: null, at: 0 };
        let fling = 0;
        /** Whether Shift was down at the last press: a mouse's Shift picks several (PP-719). */
        let shift = false;
        /** Whether the last press was a finger's (or a pen's): on a phone a finger's tap opens a card over the whole screen. */
        let finger = false;
        /**
         * Where the stage is on the screen: read as a press starts and as the stage changes size, never at each move. Read
         * at each move, it laid the page out again before every move of every finger, after the zoom had changed what the
         * cards look like: most of a pinch's time on a slow machine (Build APK #653, measured with a CPU profile).
         */
        let stageBox = null;
        const local = (event) => {
            stageBox ??= element.getBoundingClientRect();

            return { x: event.clientX - stageBox.left, y: event.clientY - stageBox.top };
        };
        const moved = new ResizeObserver(() => {
            stageBox = null;
        });
        const forget = () => {
            stageBox = null;
        };

        moved.observe(element);
        addEventListener("resize", forget);
        const arm = () => {
            clearTimeout(timer);

            const due = gestures.due();

            // A timer may wake a moment before its time: then it waits again for the rest.
            if (due !== null) {
                timer = setTimeout(() => (run(gestures.tick(performance.now())), arm()), Math.max(1, due - performance.now()));
            }
        };
        /** Where a dragged card goes: aligned with the cards near it in view, else on the grid's lines. */
        const aligned = (card, x, y) => {
            const others = boxes().filter((box) => box.id !== card && overlapping(box, viewOf(camera.current, size.current)));
            const near = snapped({ x, y, ...geometry.current.model.sizeOf(card) }, others, SNAP / camera.current.zoom);

            return { x: Math.round(x + near.dx), y: Math.round(y + near.dy), guides: near.guides };
        };
        const run = (actions) => {
            for (const action of actions) {
                switch (action.kind) {
                    case "pan":
                        cancelAnimationFrame(flight.current);
                        setCamera(pannedBy(camera.current, action.dx, action.dy));
                        break;
                    case "zoom":
                        cancelAnimationFrame(flight.current);
                        setCamera(zoomedTo(camera.current, camera.current.zoom * action.factor, action.at));
                        break;
                    case "lift": {
                        const from = geometry.current.spotOf(action.card);

                        if (from === undefined || !geometry.current.steers) {
                            break;
                        }

                        lifted = { card: action.card, from };
                        navigator.vibrate?.(10);
                        setDrag({ card: action.card, x: from.x, y: from.y });
                        break;
                    }
                    case "drag":
                        if (lifted !== null) {
                            const zoom = camera.current.zoom;
                            const at = aligned(lifted.card, lifted.from.x + action.dx / zoom, lifted.from.y + action.dy / zoom);

                            pending = { card: lifted.card, x: at.x, y: at.y, guides: at.guides };
                            dragFrame ||= requestAnimationFrame(() => {
                                dragFrame = 0;
                                setDrag({ card: pending.card, x: pending.x, y: pending.y });
                                setGuides(pending.guides);
                            });
                        }

                        break;
                    case "drop":
                        if (lifted !== null) {
                            const last = pending ?? { x: lifted.from.x, y: lifted.from.y };
                            const spot = { x: last.x, y: last.y };
                            const { card, from } = lifted;
                            const here = geometry.current.place;

                            cancelAnimationFrame(dragFrame);
                            dragFrame = 0;
                            lifted = null;
                            pending = null;
                            navigator.vibrate?.(6);
                            setDrag(null);
                            setGuides([]);

                            if (spot.x !== from.x || spot.y !== from.y) {
                                // Where it was let go, at once on this device; Undo puts it back.
                                change(
                                    { ops: [{ place: here, put: [{ id: card, ...spot }] }], undo: [{ place: here, put: [{ id: card, x: from.x, y: from.y }] }] },
                                    t("Moved a card"),
                                );
                                // Into another sector's frame, it moves into that sector (PP-724).
                                geometry.current.dropped?.(card, spot);
                            }
                        }

                        break;
                    case "unlift":
                        cancelAnimationFrame(dragFrame);
                        dragFrame = 0;
                        lifted = null;
                        pending = null;
                        setDrag(null);
                        setGuides([]);
                        break;
                    case "tap": {
                        // While a line is drawn, the card tapped is its other end. A dot tapped starts one from its card.
                        const at = performance.now();
                        const twice = action.card !== null && lastTap.card === action.card && at - lastTap.at < 350;

                        lastTap = { card: action.card, at };

                        if (action.card !== null && geometry.current.connecting !== null) {
                            void geometry.current.connectTo(action.card);
                        } else if (action.card !== null && (geometry.current.picked !== null || shift)) {
                            // Picking several (PP-719), or a mouse's Shift: a tap picks the card or lets it go.
                            geometry.current.togglePick(action.card);
                        } else if (geometry.current.picked !== null) {
                            // The empty grid tapped while picking: the picks stay.
                        } else if (action.port !== undefined) {
                            geometry.current.startConnect(action.card);
                        } else if (action.card !== null && finger && phone.matches && geometry.current.enter(action.card)) {
                            // On a phone a finger's tap opens the card over the whole screen, at any zoom (PP-740, Kurowire
                            // 0.18's phone); a mouse in a narrow window keeps the map's way (selects, brings it near).
                        } else if (twice) {
                            // A second tap opens it in the app, as a double click opens Kurowire's large card.
                            open(action.card);
                        } else if (action.card !== null) {
                            setSelected(action.card);

                            // A card too small to read (zoomed out, or collapsed) comes near, its conversation showing; the
                            // main card reads from farther out (PP-719).
                            const reads = nearZoom() / (action.card === geometry.current.model.hub ? HUB_SCALE : 1);

                            if (camera.current.zoom < reads || action.card.startsWith("n") === false && geometry.current.isCollapsed(action.card)) {
                                goTo(action.card);
                            }
                        } else {
                            setSelected(null);
                        }

                        break;
                    }
                    case "scroll": {
                        cancelAnimationFrame(fling);
                        const talk = world.current?.querySelector(`[data-card="${CSS.escape(action.card)}"] .grid-talk`);

                        if (talk) {
                            talk.scrollTop -= action.dy / camera.current.zoom;
                        }

                        break;
                    }
                    case "fling": {
                        // It goes on at the pace it was let go, slowing down, a few hundred milliseconds at most.
                        const talk = world.current?.querySelector(`[data-card="${CSS.escape(action.card)}"] .grid-talk`);
                        let speed = action.v / camera.current.zoom;
                        let last = performance.now();
                        const step = (now) => {
                            const ms = now - last;

                            last = now;
                            speed *= 0.95 ** (ms / 16);

                            if (!talk || Math.abs(speed) < 0.02 || reduced.matches) {
                                fling = 0;

                                return;
                            }

                            talk.scrollTop -= speed * ms;
                            fling = requestAnimationFrame(step);
                        };

                        cancelAnimationFrame(fling);
                        fling = requestAnimationFrame(step);
                        break;
                    }
                    case "link":
                        setDrawing({ from: action.card, side: action.side, to: toGrid(camera.current, { x: action.x, y: action.y }) });
                        break;
                    case "linked": {
                        setDrawing(null);
                        const box = element.getBoundingClientRect();
                        const under = document.elementFromPoint(box.left + action.x, box.top + action.y)?.closest?.("[data-card]")?.dataset.card;

                        if (under !== undefined && under !== action.card) {
                            void geometry.current.connectTo(under, { from: action.card, replies: true });
                        } else {
                            setToast({ text: t("Let go on another card to join them") });
                        }

                        break;
                    }
                    case "unlink":
                        setDrawing(null);
                        break;
                    case "box": {
                        // The box drawn around cards to pick (PP-719): its element moved, no draw of the page.
                        const box = pickBox.current;

                        if (box !== null) {
                            box.style.display = "block";
                            box.style.transform = `translate(${Math.min(action.x0, action.x)}px, ${Math.min(action.y0, action.y)}px)`;
                            box.style.width = `${Math.abs(action.x - action.x0)}px`;
                            box.style.height = `${Math.abs(action.y - action.y0)}px`;
                        }

                        break;
                    }
                    case "boxed": {
                        if (pickBox.current !== null) {
                            pickBox.current.style.display = "none";
                        }

                        const [from, to] = [
                            toGrid(camera.current, { x: Math.min(action.x0, action.x), y: Math.min(action.y0, action.y) }),
                            toGrid(camera.current, { x: Math.max(action.x0, action.x), y: Math.max(action.y0, action.y) }),
                        ];
                        const area = { x: from.x, y: from.y, w: to.x - from.x, h: to.y - from.y };
                        const { model: now, boxOf: at } = geometry.current;
                        const inside = now.cards.filter((card) => at(card.id) !== undefined && overlapping(at(card.id), area)).map((card) => card.id);

                        setPicked((was) => new Set([...(was ?? []), ...inside]));
                        break;
                    }
                    case "unbox":
                        if (pickBox.current !== null) {
                            pickBox.current.style.display = "none";
                        }

                        break;
                    case "hold":
                        if (geometry.current.steers) {
                            navigator.vibrate?.(10);
                            setPressMenu({ at: action.at, point: toGrid(camera.current, action.at) });
                        }

                        break;
                }
            }
        };
        const down = (event) => {
            if (event.pointerType === "mouse" && event.button !== 0 && event.button !== 1) {
                return;
            }

            // A press starts a gesture: where the stage is now holds for it.
            if (gestures.mode === "idle") {
                stageBox = null;
            }

            // The page's own controls over the grid keep their presses, and so do a card's: its buttons, its message box,
            // its rows, a link in its conversation.
            if (
                event.target.closest?.(
                    ".grid-tools, .grid-toolbar, .grid-top, .grid-thumb, .grid-sheet, .grid-panel, .grid-find, .grid-menu, .grid-toast, .grid-welcome, .grid-card-more, .grid-head-button, .grid-head-fold, .grid-linked, .grid-stubs, .grid-card-left, .grid-fold, .grid-answer, .grid-note-edit, .grid-line-label, .grid-sector-label, .grid-connect, .grid-card-composer, .grid-cell-row, .grid-cell-foot, .grid-talk a, .grid-talk button, .grid-talk [data-path], .grid-plan-line",
                )
            ) {
                return;
            }

            const panning = geometry.current.tool === "pan";
            const inTalk = Boolean(event.target.closest?.(".grid-talk"));

            // A mouse reads a conversation as a page: it selects its words, and its wheel scrolls it.
            if (inTalk && !panning && event.pointerType === "mouse") {
                setPopup(null);
                setMenu(null);

                return;
            }

            setPressMenu(null);
            setPopup(null);

            // The middle button pans, never scrolls by itself.
            if (event.button === 1) {
                event.preventDefault();
            }

            setMenu(null);

            // The stage follows the pointer past its edges. A pointer the browser no longer knows (one a script made) is
            // not captured, and moves the stage while it is over it.
            try {
                element.setPointerCapture(event.pointerId);
            } catch {
                // Not captured: its moves still come while over the stage.
            }

            element.focus({ preventScroll: true });
            // With the pan tool, every press moves the grid, on a card too.
            const card = (event.pointerType === "mouse" && event.button === 1) || panning ? null : (event.target.closest?.("[data-card]")?.dataset.card ?? null);
            const port = card === null ? null : (event.target.closest?.("[data-port]")?.dataset.port ?? null);
            // While picking several, or with a mouse's Shift, a drag from the empty grid draws a box around cards to pick (PP-719).
            const box = !panning && event.button !== 1 && (geometry.current.picked !== null || (event.pointerType === "mouse" && event.shiftKey));

            shift = event.shiftKey === true;
            finger = event.pointerType !== "mouse";
            run(gestures.down({ id: event.pointerId, ...local(event), t: performance.now(), card, mouse: event.pointerType === "mouse", scroll: inTalk && card !== null, port, box }));
            arm();
        };
        const move = (event) => {
            run(gestures.move({ id: event.pointerId, ...local(event), t: event.timeStamp }));
            arm();
        };
        const up = (event) => {
            clearTimeout(timer);
            run(gestures.up({ id: event.pointerId, ...local(event), t: performance.now() }));
            arm();
        };
        const cancel = (event) => {
            clearTimeout(timer);
            run(gestures.cancel({ id: event.pointerId }));
        };
        // Only the stage's own loss counts: a card under the finger loses its implicit capture to the stage at once.
        const lost = (event) => event.target === element && cancel(event);
        // A mouse's right button on the empty grid asks what to make there, as a held finger does.
        const context = (event) => {
            if (event.target.closest?.("[data-card], .grid-tools, .grid-top, .grid-thumb, .grid-sheet, .grid-panel, .grid-find, .grid-menu, .grid-toast, .grid-welcome, .grid-line-label, .grid-sector-label") || !geometry.current.steers) {
                return;
            }

            event.preventDefault();
            stageBox = null;

            const at = local(event);

            setPressMenu({ at, point: toGrid(camera.current, at) });
        };
        const wheel = (event) => {
            if (event.target.closest?.(".grid-sheet, .grid-panel, .grid-find, .grid-menu, .grid-note-edit")) {
                return;
            }

            // A card's conversation and message box scroll as pages do, unless the pan tool is on or Ctrl zooms.
            if (event.target.closest?.(".grid-talk, .grid-card-composer") && geometry.current.tool !== "pan" && !event.ctrlKey && !event.metaKey) {
                return;
            }

            event.preventDefault();
            cancelAnimationFrame(flight.current);

            if (event.ctrlKey || event.metaKey) {
                const step = Math.max(-WHEEL.most, Math.min(WHEEL.most, event.deltaY));

                zoomBy(Math.exp(-step * WHEEL.by), local(event));

                return;
            }

            const [dx, dy] = event.shiftKey && event.deltaX === 0 ? [event.deltaY, 0] : [event.deltaX, event.deltaY];

            setCamera(pannedBy(camera.current, -dx, -dy));
        };
        const key = (event) => {
            if (event.target !== element) {
                return;
            }

            const step = 60;
            const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };

            // Kurowire's keys where the Grid has the same: Shift+1 fits, = and - zoom, 0 is 100%, \".\" goes to the next that
            // needs you, / finds a card, C collapses or opens every card, Shift+T tidies, Ctrl or Cmd+Z undoes; the arrows pan.
            if (moves[event.key] !== undefined) {
                event.preventDefault();
                setCamera(pannedBy(camera.current, ...moves[event.key]));
            } else if (event.key === "!" || (event.shiftKey && event.code === "Digit1")) {
                fit();
            } else if (event.key === "+" || event.key === "=") {
                zoomBy(1.2);
            } else if (event.key === "-") {
                zoomBy(1 / 1.2);
            } else if (event.key === "0") {
                zoomBy(1 / camera.current.zoom);
            } else if (event.key === ".") {
                nextNeeding();
            } else if (event.key === "/") {
                event.preventDefault();
                setFinding(true);
            } else if (event.key === "c" && !event.ctrlKey && !event.metaKey) {
                collapse(!geometry.current.collapsed);
            } else if (event.key === "v" && !event.ctrlKey && !event.metaKey) {
                setTool("select");
            } else if (event.key === "h" && !event.ctrlKey && !event.metaKey) {
                setTool("pan");
            } else if (event.key === "T" && event.shiftKey && geometry.current.steers) {
                tidy();
            } else if (event.key === "Escape") {
                setPicked(null);
                setConnecting(null);
                setLinkedFor(null);
                setHiddenOpen(false);
                setPressMenu(null);
                setPopup(null);
                setMenu(null);
                setSelected(null);
            } else if (event.key === "z" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                geometry.current.undo?.();
            }
        };

        element.addEventListener("pointerdown", down);
        element.addEventListener("pointermove", move);
        element.addEventListener("pointerup", up);
        element.addEventListener("pointercancel", cancel);
        element.addEventListener("lostpointercapture", lost);
        element.addEventListener("wheel", wheel, { passive: false });
        element.addEventListener("keydown", key);
        element.addEventListener("contextmenu", context);

        return () => {
            clearTimeout(timer);
            cancelAnimationFrame(dragFrame);
            cancelAnimationFrame(fling);
            moved.disconnect();
            removeEventListener("resize", forget);
            element.removeEventListener("pointerdown", down);
            element.removeEventListener("pointermove", move);
            element.removeEventListener("pointerup", up);
            element.removeEventListener("pointercancel", cancel);
            element.removeEventListener("lostpointercapture", lost);
            element.removeEventListener("wheel", wheel);
            element.removeEventListener("keydown", key);
            element.removeEventListener("contextmenu", context);
        };
    }, [place]);

    /**
     * Fly to card `id`, one a way under another card leads to (PP-745, Kurowire's `show`, `grid/view.ts`): near enough to
     * read it, picked; a hidden one (or the cell of a hidden session) shows first, with Undo.
     */
    geometry.current.showStub = (id) => {
        const { model: now } = geometry.current;
        const owner = id.startsWith("c") ? now.allCells.find((cell) => cell.id === id)?.parent : id;

        setMenu(null);
        setPopup(null);

        if (!showHidden && owner !== undefined && now.hidden.has(owner)) {
            hideCards([owner], false);
        }

        setSelected(id);
        goTo(id);
    };
    geometry.current.undo = undoLast;
    geometry.current.togglePick = togglePick;
    geometry.current.connectTo = connectTo;
    geometry.current.startConnect = startConnect;
    geometry.current.forkCard = forkCard;
    geometry.current.keepInView = keepInView;
    // A sector's frame in view, with room for its label above it (PP-724: a press on its card in the list).
    geometry.current.fitTo = (list) => flyTo(fitted(list, size.current, { ...room(), top: room().top + 48 }, 1));
    /** A menu at a button (the toolbar's, a card's +): under it where there is room, else over it, within the stage. */
    geometry.current.popupAt = (button, title, items) => {
        const box = button.getBoundingClientRect();
        const area = stage.current.getBoundingClientRect();
        const tall = items.length * 48 + 8;
        const below = box.bottom - area.top + 4;
        const x = Math.max(8, Math.min(box.left - area.left, area.width - 8 - 240));

        setMenu(null);
        setPopup({
            title,
            // Over the button, it stands on the button's top, however tall its rows turn out (two lines of words).
            at: below + tall <= area.height - 8 ? { x, y: below } : { x, bottom: area.bottom - box.top + 4 },
            items: items.map((item) => ({ ...item, run: () => (setPopup(null), item.run()) })),
        });
    };
    geometry.current.menuRows = (id) => itemsOf(id).length;

    // ─── A message passing travels its line (heard with the view's other events, above) ───
    /**
     * A pulse runs along the line from the sender to the receiver, as Kurowire's `Pulses` (`links/pulses.tsx`,
     * `links.module.css` `.pulse`, ef20b2c): a short dash of the line's length, 1.1 s, once (`tone`: a message on its way in
     * the accent, its answer coming back green); with reduced motion the line lights up instead.
     */
    function glow(found, now, at, send, tone = "") {
        if (found === undefined || pulses.current === null || document.hidden) {
            return;
        }

        const line = now.lines.find((each) => each.id === found.id) ?? linesOf(now.cards, [send], serverNow()).find((each) => each.id === found.id);
        // The way it is drawn; a line of a message just sent, not drawn yet, the direct elbow.
        const route = line === undefined ? undefined : (geometry.current.paths?.get(line.id)?.points ?? elbowOf(line, at));

        if (route === undefined) {
            return;
        }

        const path = world.current?.querySelector(`[data-line="${CSS.escape(found.id)}"]`);

        path?.classList.add("passing");
        setTimeout(() => path?.classList.remove("passing"), GLOW_MS + 300);

        if (reduced.matches) {
            return;
        }

        const pulse = document.createElementNS("http://www.w3.org/2000/svg", "path");

        pulse.setAttribute("class", `grid-pulse ${tone}`);
        pulse.setAttribute("d", geometry.current.paths?.get(line.id)?.path ?? pathOf(route));
        pulse.setAttribute("pathLength", "1");
        pulses.current.append(pulse);
        // Kurowire's `pulse` and `pulse-back` keyframes, on its ease: once, not a loop.
        pulse
            .animate(found.backward ? [{ strokeDashoffset: -1.02 }, { strokeDashoffset: 0.16 }] : [{ strokeDashoffset: 0.14 }, { strokeDashoffset: -1.02 }], {
                duration: GLOW_MS,
                easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
                fill: "both",
            })
            .finished.then(
                () => pulse.remove(),
                () => pulse.remove(),
            );
    }

    // ─── What shows ───
    /**
     * Each card's ways to the cards it is linked to out of sight (PP-745), as its chips say them: the other card's name and
     * where it is (its sector, hidden, far off), and whether a message goes between the two now (Kurowire's `open`). With
     * a key that is the same while they are, so a card draws them again only as they change; worked out only as the
     * model, the sectors, the titles or the messages change.
     */
    const stubsShown = useMemo(() => {
        const cardOf = (session) => model.grouped.get(session) ?? sessionCard(session);
        const talking = new Set(
            routes.messages
                .filter((message) => message.state === "waiting" || message.state === "delivering" || message.state === "delivered")
                .flatMap((message) => [`${cardOf(message.from)}|${cardOf(message.to)}`, `${cardOf(message.to)}|${cardOf(message.from)}`]),
        );
        const groups = new Map(model.groups.map((group) => [group.id, group]));
        const nameOf = (id) =>
            id.startsWith("s")
                ? (entries.get(Number(id.slice(1)))?.title ?? `#${id.slice(1)}`)
                : id.startsWith("g")
                  ? (entries.get(Number(groups.get(id)?.lead))?.title ?? t("Cell"))
                  : t("Subagents");
        const whereOf = (stub) =>
            stub.why === "hidden" ? t("hidden") : stub.why === "far" ? t("far off") : stub.sector === null ? t("no sector") : (sectorsAll[stub.sector]?.name ?? t("no sector"));

        return new Map(
            [...model.stubs].map(([id, list]) => {
                const stubs = list.map((stub) => ({ id: stub.id, why: stub.why, name: nameOf(stub.id), at: whereOf(stub), open: talking.has(`${id}|${stub.id}`) }));

                return [id, { stubs, key: JSON.stringify(stubs) }];
            }),
        );
    }, [model, sectorsAll, entries, routes.messages]);
    const now = Date.now();
    const counts = { calls: 0, works: 0 };
    // The soonest a plan shown goes (PP-742): one draw then.
    plans.next = Number.POSITIVE_INFINITY;
    const shown = model.cards.map((card) => {
        const { entry } = card;
        const spot = spotOf(card.id);
        const role = roleOf(entry);
        const mood = moodOf(entry, entry.kind === "session" ? { unseen: pocket.unseen(entry.id), linkedWork: model.linked.has(entry.id) } : {});
        const face = faceFor(entry, { mood, lines: lastLines, parent: entry.parent === undefined ? undefined : entries.get(entry.parent) });
        const faded = model.faded.has(card.id);

        // A hidden card shown faded is not counted on top: the hidden chip says it needs you (PP-718).
        if (!faded) {
            counts[mood] = (counts[mood] ?? 0) + 1;
        }

        const planned = entry.kind === "session" ? schedules[entry.id] : undefined;
        const schedule =
            planned === undefined
                ? undefined
                : `${t("Next in {time}", { time: pocket.formatDuration(Math.max(0, planned.next - serverNow())) })}${planned.count > 1 ? ` · ${planned.count}` : ""}`;
        const asks = entry.interview !== undefined;

        const linked = steers ? (model.offGrid.get(entry.id)?.length ?? 0) : 0;
        // Done for now, it steps back (PP-719); the main card never does.
        const done = model.dim && entry.kind === "session" && card.id !== model.hub && finished(mood);

        const plan = planFor(entry, mood, now);

        return { id: card.id, session: entry.id, spot, mood, role, fold: model.folds.get(entry.id), folded: folded.has(entry.id), schedule, asks, faded, linked, done, ...face, ...saidOf(mood, plan, face), plan, ...timeOf(entry, now) };
    });
    // Each session's subagents' cell (PP-712): a row for each, the first `CELL_ROWS`, the rest counted.
    const cellsShown = model.cells.map((cell) => {
        const rows = cell.members.slice(0, CELL_ROWS).map((entry) => {
            const mood = moodOf(entry);
            const face = faceFor(entry, { mood, lines: lastLines, parent: entries.get(cell.lead) });
            const time = timeOf(entry, now);
            const plan = planFor(entry, mood, now);

            return { card: agentCard(entry.id), title: entry.title, mood, label: saidOf(mood, plan, face).label, model: face.model, task: time.step ?? entry.waitingFor ?? entry.asked ?? "", time: time.time, stuck: time.stuck, plan };
        });
        const mood = cellMood(cell.members);
        const faded = model.faded.has(cell.id);

        for (const entry of cell.members) {
            const each = moodOf(entry);

            if ((each === "calls" || each === "works") && !faded) {
                counts[each] += 1;
            }
        }

        return {
            id: cell.id,
            lead: cell.lead,
            spot: spotOf(cell.id),
            mood,
            label: moodWords(mood, true),
            pill: pillWords(mood, true),
            rows,
            more: Math.max(0, cell.members.length - CELL_ROWS),
            goal: cell.members.at(-1)?.asked,
            faded,
            // Every subagent done: it steps back with finished cards (PP-719).
            done: model.dim && finished(mood),
        };
    });
    // A cell of sessions (PP-723): a row for each of its sessions, the first `CELL_ROWS`, the rest counted; the lead first.
    const groupsShown = model.groups.map((group) => {
        const members = group.members.toSorted((a, b) => Number(b.id === group.lead) - Number(a.id === group.lead));
        const moodsOf = members.map((entry) => moodOf(entry, { unseen: pocket.unseen(entry.id), linkedWork: model.linked.has(entry.id) }));
        const rows = members.slice(0, CELL_ROWS).map((entry, index) => {
            const mood = moodsOf[index];
            const face = faceFor(entry, { mood, lines: lastLines, parent: undefined });
            const time = timeOf(entry, now);
            const plan = planFor(entry, mood, now);

            return { card: sessionCard(entry.id), title: entry.title, mood, label: saidOf(mood, plan, face).label, model: face.model, task: time.step ?? face.last ?? "", time: time.time, stuck: time.stuck, lead: entry.id === group.lead, plan };
        });

        for (const mood of moodsOf) {
            if (mood === "calls" || mood === "works") {
                counts[mood] += 1;
            }
        }

        const mood = ["calls", "works", "hurt", "glad", "waits", "awake"].find((each) => moodsOf.includes(each)) ?? "asleep";

        return {
            id: group.id,
            goal: group.goal,
            leadTitle: titleOfId(group.lead),
            spot: spotOf(group.id),
            mood,
            label: moodWords(mood, false),
            pill: pillWords(mood, false),
            rows,
            more: Math.max(0, members.length - CELL_ROWS),
            done: model.dim && finished(mood),
        };
    });
    // The hidden cards (PP-718), for their chip and its list: whether one needs the person (it asks, or failed), it or its subagents.
    const hiddenShown = model.hiddenCards.map((card) => {
        const mood = moodOf(card.entry, { unseen: pocket.unseen(card.entry.id), linkedWork: model.linked.has(card.entry.id) });
        const fold = model.folds.get(card.entry.id);

        return { id: card.id, title: card.entry.title, mood, needs: mood === "calls" || mood === "hurt" || (fold?.calls ?? 0) + (fold?.hurt ?? 0) > 0 };
    });
    const hiddenNeeds = hiddenShown.filter((card) => card.needs).length;
    const noteBoxes = model.noteIds.flatMap((id) => (boxOf(id) === undefined ? [] : [boxOf(id)]));
    const moods = new Map([...shown, ...cellsShown, ...groupsShown].map((card) => [card.id, card.mood]));
    const stepsBack = new Set([...shown, ...cellsShown, ...groupsShown].filter((card) => card.done).map((card) => card.id));

    geometry.current.moods = moods;

    const allBoxes = [...shown, ...cellsShown, ...groupsShown].filter((card) => card.spot !== undefined).map((card) => ({ ...boxOf(card.id), mood: card.mood }));
    // A line with work on it (either end at work, waiting on the other, or calling for you) is lit, and flows. Each goes
    // around the cards, the lines of a side side by side (PP-736); while a card is dragged its lines go straight.
    router.current ??= new Router(countWork);
    const paths = router.current.routes(
        [...allBoxes, ...noteBoxes],
        model.lines.map((line) => ({ key: line.id, a: line.from, b: line.to })),
        drag === null ? undefined : new Set([drag.card]),
    );

    geometry.current.paths = paths;

    /** The task a card at work does, as its line says it (PP-738): a session's title; a cell's, its subagent at work. */
    const taskOf = (id) => {
        if (id.startsWith("c")) {
            const members = model.cells.find((cell) => cell.id === id)?.members ?? [];

            return (members.find((entry) => AT_WORK.has(moodOf(entry))) ?? members[0])?.title ?? "";
        }

        return id.startsWith("g") ? (model.groups.find((group) => group.id === id)?.goal ?? "") : (byId.get(id)?.entry.title ?? "");
    };
    /** A card's name, short, as "Waiting on …" says it: a ticket's ref in its title (PP-719), else its title. */
    const nameOf = (id) => {
        if (id.startsWith("c")) {
            return t("Subagents");
        }

        const entry = byId.get(id)?.entry;

        return entry === undefined ? taskOf(id) : refOf(entry).ref.startsWith("#") ? entry.title : refOf(entry).ref;
    };
    const nowMs = Date.now();
    const lines = model.lines.flatMap((line) => {
        const route = paths.get(line.id);
        // A drawn line has its newest message's words at its middle (PP-702): cyan on its way, green answered.
        const label = labelOf(line, routes.messages);
        // It carries work (PP-738): a message on its way along a drawn line; on a line of kin, the one at its far end at
        // work (its subagent, fork, task or the session it started), not the one waiting for it at the other.
        const worker = workerOf(line);
        const runs = KIN.has(line.kind) && AT_WORK.has(moods.get(worker));
        const live = line.kind === "route" ? label?.tone === "out" : runs;
        // It flows from who gave the work to who does it (Kurowire's `wireOf` `back`): a route is drawn from its first end.
        const doer = line.kind === "route" ? (label?.to === line.a ? line.from : line.to) : worker;
        const back = doer === line.from;
        const faded = model.faded.has(line.from) || model.faded.has(line.to);
        // A line to a finished card steps back with it, unless work goes along it (PP-719).
        const dim = !live && (stepsBack.has(line.from) || stepsBack.has(line.to));
        // Its task's title while it runs; answered, "Answered: …" in green a while (`ANSWERED_MS`), then nothing.
        let chip;

        if (runs) {
            const text = taskOf(worker);

            ran.current.set(line.id, text);
            answered.current.delete(line.id);
            // "The card of who has the task says it already, unless it shows the conversation" (Kurowire's `FlowLabels`).
            chip = worker.startsWith("s") && isCollapsed(worker) ? undefined : { tone: moods.get(worker), text };
        } else {
            if (ran.current.has(line.id)) {
                answered.current.set(line.id, { text: ran.current.get(line.id), tone: moods.get(worker) === "hurt" ? "ended" : "answered", until: nowMs + ANSWERED_MS });
                ran.current.delete(line.id);
            }

            const was = answered.current.get(line.id);

            if (was !== undefined && was.until > nowMs) {
                chip = { tone: was.tone, text: was.tone === "answered" ? t("Answered: {text}", { text: was.text }) : t("Failed: {text}", { text: was.text }) };
            } else {
                answered.current.delete(line.id);
            }
        }

        return route === undefined
            ? []
            : [
                  {
                      ...line,
                      d: route.path,
                      ring: ringOf(route.points, leadOf(line, model.hub)),
                      live,
                      back,
                      faded,
                      dim,
                      label,
                      chip: faded || chip?.text === "" ? undefined : chip,
                      mid: line.kind === "route" || line.kind === "note" || chip !== undefined ? midpointOf(route.points) : undefined,
                  },
              ];
    });
    // A line gone (a card taken off) forgets its task.
    for (const id of ran.current.keys()) {
        if (!model.lines.some((line) => line.id === id)) {
            ran.current.delete(id);
        }
    }

    // Whom a waiting card waits on, as Kurowire's `doing` (`kurowire.ts`): those at work at the far end of its lines, a
    // cell as one ("Subagents", Kurowire's "Team"); two by name ("Waiting on Cy and Dee"), more by how many ("Waiting on
    // 3 agents").
    const waitsOnOf = new Map();

    for (const line of lines) {
        const worker = workerOf(line);
        const waiter = worker === line.from ? line.to : line.from;

        if (KIN.has(line.kind) && moods.get(waiter) === "waits" && AT_WORK.has(moods.get(worker))) {
            waitsOnOf.set(waiter, [...(waitsOnOf.get(waiter) ?? []), nameOf(worker)]);
        }
    }

    const waitsOn = (id) => {
        const names = waitsOnOf.get(id);

        return names === undefined
            ? undefined
            : names.length > 2
              ? tn(names.length, "Waiting on {n} agent", "Waiting on {n} agents")
              : t("Waiting on {title}", { title: names.join(t(" and ")) });
    };

    // A plan all done goes from its card a while after its session is through (PP-742): one draw then.
    useEffect(() => {
        if (!Number.isFinite(plans.next)) {
            return undefined;
        }

        const timer = setTimeout(() => setCalmed((n) => n + 1), Math.max(0, plans.next - Date.now()) + 50);

        return () => clearTimeout(timer);
    });
    // An answer's words leave their line when their time is up: one draw then (its cards are not drawn again).
    useEffect(() => {
        const next = Math.min(...[...answered.current.values()].map((each) => each.until));

        if (!Number.isFinite(next)) {
            return undefined;
        }

        const timer = setTimeout(() => setCalmed((n) => n + 1), Math.max(0, next - Date.now()) + 50);

        return () => clearTimeout(timer);
    });
    const bounds = boundsOf(allBoxes);
    // The small map draws every card, with a card's room around them.
    const frameOf = bounds === undefined ? null : { x: bounds.x - CARD.w, y: bounds.y - CARD.h, w: bounds.w + CARD.w * 2, h: bounds.h + CARD.h * 2 };

    mapFrame.current = frameOf;

    // PP-724: each sector of this grid as its card in the list says it (`story.js`): its sessions as they stand, how its
    // branch stands. Made one text, so the list is drawn again only when something in it changed, never on a pan.
    const railItems = Object.entries(sectorsAll)
        .filter(([, sector]) => sector.place === place)
        .map(([id, sector]) => {
            const doers = sector.members.flatMap((session) => {
                const entry = entries.get(session);

                if (entry === undefined || entry.state === "archived") {
                    return [];
                }

                const card = sessionCard(session);
                const mood = moods.get(card) ?? moodOf(entry, { unseen: pocket.unseen(entry.id), linkedWork: model.linked.has(entry.id) });
                const last = typeof lastLines[entry.id] === "string" ? lastLines[entry.id] : entry.lastLine;
                // Its plan while it is on it (PP-742): the sector counts that first, then its task's checklist.
                const plan = planFor(entry, mood, now);

                return [
                    {
                        id: card,
                        name: byId.has(card) ? nameOf(card) : entry.title,
                        mood,
                        ...(entry.task === undefined ? {} : { task: entry.task }),
                        ...(entry.step?.text === undefined ? {} : { doing: entry.step.text }),
                        // Counted as long as it is on that work, between two turns too (Kurowire's `stepsOf`); not once all is done and it is through.
                        ...(plan === null || (plan.look === "done" && !AT_WORK.has(mood)) ? {} : { plan: { steps: plan.steps, done: plan.done } }),
                        ...(plan === null || plan.look === "done" || mood !== "works" ? {} : { doing: entry.step?.text ?? plan.steps[plan.done] }),
                        ...(mood === "waits" && waitsOn(card) !== undefined ? { waitsOn: waitsOn(card) } : {}),
                        ...(last === undefined || last === "" ? {} : { last }),
                        at: entry.lastActivityAt,
                    },
                ];
            });
            const git = sector.kind === "worktree" ? (gitStates[id] ?? null) : null;
            const merged = git?.merged ? { base: git.base, at: git.merged.at === null ? 0 : toLocal(git.merged.at) } : null;
            const story = storyOf(doers, { merged, t, tn });

            return {
                id,
                name: sector.name,
                kind: sector.kind,
                branch: sector.branch ?? "",
                folder: sector.folder,
                story,
                facts: story.mark === "merged" ? [] : gitFacts(git, { t, tn }),
                git: git === null ? null : git.error !== undefined ? { error: git.error } : { base: git.base, ahead: git.ahead, behind: git.behind, dirty: git.dirty, added: git.added, removed: git.removed, merged: git.merged },
                dots: doers.map((doer) => ({ id: doer.id, mood: doer.mood, name: doer.name })),
                owner,
                steers,
                working: doers.filter((doer) => doer.mood === "works").length,
            };
        });
    const railKey = `${phone.matches ? "p" : "d"}${railFolded ? "f" : ""}${JSON.stringify(railItems)}`;

    railRoom = railItems.length === 0 ? 0 : phone.matches ? 52 : railFolded ? 64 : 264;

    if (railNode.current.key !== railKey) {
        railNode.current = {
            key: railKey,
            node:
                railItems.length === 0
                    ? null
                    : html`<${SectorRail} sectors=${railItems} phone=${phone.matches} folded=${railFolded} onFold=${onRailFold} onShow=${onRailShow} onOpen=${setSectorSheet} onMerge=${onRailMerge} onMenu=${onSectorMenu} />`,
        };
    }

    // A session of a worktree sector stopped working: its git is read a moment later (Kurowire's `follow`).
    const sectorsWorking = railItems.reduce((sum, item) => sum + (item.kind === "worktree" ? item.working : 0), 0);

    useEffect(() => {
        const was = wasWorking.current;

        wasWorking.current = sectorsWorking;

        if (sectorsWorking >= was) {
            return undefined;
        }

        const timer = setTimeout(() => void readGit.current?.(), GIT_AFTER_MS);

        return () => clearTimeout(timer);
    }, [sectorsWorking]);

    const candidates = useMemo(() => candidatesOf(list, place, all), [list, all, place]);
    const choices = places.map((each) => ({
        value: each.id,
        label: each.id === LOOSE ? t("No board") : t("Board {name}", { name: each.title }),
        detail: tn(each.count, "{n} session", "{n} sessions"),
    }));

    if (!choices.some((choice) => choice.value === place)) {
        choices.push({ value: place, label: place === LOOSE ? t("No board") : t("Board {name}", { name: boardOf(place) }), detail: tn(0, "{n} session", "{n} sessions") });
    }

    const menuTitle =
        menu === null
            ? undefined
            : menu.id.startsWith("n")
              ? (notes[menu.id]?.title ?? "")
              : menu.id.startsWith("c")
                ? t("Subagents")
                : menu.id.startsWith("g")
                  ? t("Cell")
                  : byId.get(menu.id)?.entry.title;
    // The line being drawn from a card's dot, to the finger (PP-712).
    const drawn = drawing === null || boxOf(drawing.from) === undefined ? null : pathOf([portOf(boxOf(drawing.from), drawing.side), drawing.to]);
    const openLine = dialog?.kind === "line" ? routes.lines.find((each) => each.id === dialog.line) : undefined;
    const held = routes.held.filter((id) => model.members.has(id));

    return html`<div class="grid-page" ref=${pageRoot} data-part="grid-page" data-no-swipe aria-label=${t("Grid")}>
        <header class="grid-head">
            <div class="grid-head-title">
                <h2>${t("Grid")}</h2>
                <div class="grid-head-sub" data-part="grid-summary">${view === null ? t("Loading…") : tn(shown.filter((card) => !card.faded).length, "{n} card", "{n} cards")}</div>
            </div>
            <div class="grid-place">
                <${Choice} value=${place} options=${choices} label=${t("Which grid")} onChange=${setChosen} />
            </div>
            ${
                steers &&
                html`<button class="icon-button" data-part="grid-add-open" title=${t("Add sessions you have")} aria-label=${t("Add sessions you have")} onClick=${() => setAdding(true)}>
                    <${Icon} name="plus" />
                </button>`
            }
            <button class="icon-button" data-part="grid-close" title=${t("Back to the conversation (Esc)")} aria-label=${t("Close")} onClick=${close}>
                <${Icon} name="close" />
            </button>
        </header>
        <div
            class="grid-stage"
            ref=${stage}
            tabindex="0"
            data-part="grid-stage"
            data-tool=${tool}
            data-inside=${inside === null ? undefined : under ? "under" : ""}
            aria-label=${t("Sessions as cards: drag to move around, pinch or Ctrl and the wheel to zoom, hold a card to move it")}
        >
            <div class="grid-dots" ref=${dots} aria-hidden="true"></div>
            <div class="grid-world" ref=${world}>
                ${model.sectors.map((frame) => html`<${SectorFrame} key=${frame.id} frame=${frame} onMenu=${onSectorMenu} />`)}
                <svg class="grid-lines" ref=${linesLayer} aria-hidden="true">
                    ${lines.map((line) => lineNode({ id: line.id, kind: line.kind, d: line.d, live: line.live, back: line.back, faded: line.faded, dim: line.dim }))}
                    ${lines.map(
                        (line) =>
                            line.ring !== undefined &&
                            html`<circle
                                key=${`${line.id}-ring`}
                                data-ring=${line.id}
                                class=${`grid-line-end ${line.live ? "live" : ""} ${line.faded ? "faded" : ""} ${line.dim ? "dim" : ""}`}
                                cx=${line.ring.x}
                                cy=${line.ring.y}
                                r="4.5"
                                style=${`--grid-ring-x: ${line.ring.dx}; --grid-ring-y: ${line.ring.dy}`}
                            />`,
                    )}
                    ${guides.map(
                        (guide, index) => html`<line
                            key=${`guide-${index}`}
                            class="grid-guide"
                            x1=${guide.axis === "x" ? guide.at : guide.from}
                            y1=${guide.axis === "x" ? guide.from : guide.at}
                            x2=${guide.axis === "x" ? guide.at : guide.to}
                            y2=${guide.axis === "x" ? guide.to : guide.at}
                        />`,
                    )}
                    ${drawn !== null && html`<path class="grid-line drawing" d=${drawn} />`}
                </svg>
                ${shown.map((card) => {
                    // Its own size: the main card is drawn larger by its scale (PP-719).
                    const size = model.own(card.id);

                    return cardNode({
                        id: card.id,
                        session: card.session,
                        x: card.spot?.x ?? 0,
                        y: card.spot?.y ?? 0,
                        w: size.w,
                        h: size.h,
                        hub: card.id === model.hub,
                        finished: card.done,
                        picked: picked?.has(card.id) === true,
                        short: card.short,
                        words: card.words,
                        waitsOn: card.mood === "waits" ? waitsOn(card.id) : undefined,
                        mood: card.mood,
                        label: card.label,
                        pill: card.pill,
                        title: card.title,
                        where: card.where,
                        model: card.model,
                        maker: card.maker,
                        role: card.role,
                        badges: card.badges,
                        badgesKey: card.badges.join("|"),
                        last: card.last,
                        job: card.job,
                        step: card.step,
                        stuck: card.stuck,
                        time: card.time,
                        left: card.left,
                        leftLabel: card.leftLabel,
                        collapsed: isCollapsed(card.id),
                        selected: selected === card.id,
                        talking: talking.has(card.id),
                        steers,
                        fold: card.fold === undefined ? undefined : `${card.fold.count}:${card.fold.works}:${card.fold.calls}:${card.fold.hurt}`,
                        folds: card.fold,
                        folded: card.folded,
                        lifted: drag?.card === card.id,
                        schedule: card.schedule,
                        asks: card.asks,
                        faded: card.faded,
                        linked: card.linked,
                        // Its plan (PP-742), drawn again only as what it shows changes (`planKey`).
                        plan: card.plan,
                        planKey: card.plan === null ? "" : `${card.plan.look}\0${card.plan.done}\0${card.plan.ago}\0${card.plan.steps.join("\0")}`,
                        planOpen: plansOpen.has(card.id),
                        onPlan: togglePlan,
                        stubs: stubsShown.get(card.id)?.stubs,
                        stubsKey: stubsShown.get(card.id)?.key ?? "",
                        open,
                        onMore,
                        onFold,
                        onLinked,
                        onStub,
                        onAnswer: answer,
                        onCollapse: toggleCard,
                        onSend,
                        onAdd,
                        onFocus,
                        drafts,
                    });
                })}
                ${cellsShown.map((cell) => {
                    const size = model.sizeOf(cell.id);

                    return cardNode({
                        cell: true,
                        id: cell.id,
                        lead: cell.lead,
                        leadTitle: titleOfId(cell.lead),
                        x: cell.spot?.x ?? 0,
                        y: cell.spot?.y ?? 0,
                        w: size.w,
                        h: size.h,
                        mood: cell.mood,
                        label: cell.label,
                        pill: cell.pill,
                        rows: cell.rows,
                        rowsKey: JSON.stringify(cell.rows),
                        more: cell.more,
                        goal: cell.goal,
                        selected: selected === cell.id,
                        lifted: drag?.card === cell.id,
                        faded: cell.faded,
                        finished: cell.done,
                        steers,
                        talking: talking.has(cell.id),
                        onRow: onMore,
                        onMore,
                        onNewAgent,
                        onMessage,
                        onFold,
                    });
                })}
                ${groupsShown.map((group) => {
                    const size = model.sizeOf(group.id);

                    return cardNode({
                        group: true,
                        id: group.id,
                        goal: group.goal,
                        leadTitle: group.leadTitle,
                        x: group.spot?.x ?? 0,
                        y: group.spot?.y ?? 0,
                        w: size.w,
                        h: size.h,
                        mood: group.mood,
                        label: group.label,
                        pill: group.pill,
                        rows: group.rows,
                        rowsKey: JSON.stringify(group.rows),
                        more: group.more,
                        selected: selected === group.id,
                        lifted: drag?.card === group.id,
                        finished: group.done,
                        steers,
                        stubs: stubsShown.get(group.id)?.stubs,
                        stubsKey: stubsShown.get(group.id)?.key ?? "",
                        onRow: onMore,
                        onMore,
                        onTell,
                        onStub,
                    });
                })}
                ${model.noteIds.map((id) => {
                    const spot = spotOf(id);

                    return html`<${NoteCard}
                        key=${id}
                        id=${id}
                        x=${spot?.x ?? 0}
                        y=${spot?.y ?? 0}
                        note=${notes[id]}
                        lifted=${drag?.card === id}
                        steers=${steers}
                        onSave=${(note, words) => void pocket.api("note-save", { id: note, ...words }).catch(failed)}
                        onMore=${onMore}
                    />`;
                })}
                ${lines
                    .filter((line) => line.kind === "route" || line.kind === "note")
                    .map(
                        (line) =>
                            html`<${LineLabel}
                                key=${`label-${line.id}`}
                                label=${line.label}
                                at=${line.mid}
                                onOpen=${() =>
                                    line.kind === "route"
                                        ? setDialog({ kind: "line", line: line.line })
                                        : steers && void unlinkNote(line.from.startsWith("n") ? line.from : line.to, line.session)}
                            />`,
                    )}
                ${lines
                    .filter((line) => line.chip !== undefined)
                    .map(
                        (line) =>
                            html`<span
                                key=${`chip-${line.id}`}
                                class="grid-line-chip"
                                data-part="grid-line-chip"
                                data-chip=${line.id}
                                data-tone=${line.chip.tone}
                                title=${line.chip.text}
                                style=${`transform:translate(${line.mid.x}px,${line.mid.y}px) translate(-50%,-50%)`}
                                ><span class="grid-line-words">${line.chip.text}</span></span
                            >`,
                    )}
                <svg class="grid-lines grid-pulses" ref=${pulses} aria-hidden="true"></svg>
            </div>
            ${
                view !== null &&
                shown.length === 0 &&
                groupsShown.length === 0 &&
                model.noteIds.length === 0 &&
                hiddenShown.length === 0 &&
                html`<${Welcome}
                    canAdd=${steers}
                    others=${candidates.length}
                    starting=${busy}
                    onAdd=${() => setAdding(true)}
                    onStart=${(goal) => void startAt(pointOf(), { message: goal, title: "", cwd: "" })}
                />`
            }
            ${
                (shown.length > 0 || groupsShown.length > 0 || hiddenShown.length > 0) &&
                html`<div class="grid-top" data-part="grid-top">
                    ${
                        counts.calls > 0 &&
                        html`<button class="grid-chip calls" data-part="grid-for-you" title=${t("Go to the next card that needs you (.)")} onClick=${nextNeeding}>
                            ${t("{n} for you", { n: counts.calls })}
                        </button>`
                    }
                    ${
                        // PP-723: behind it, Freeze and the kill switch; frozen, the chip says so.
                        gridSettings[place]?.frozen !== undefined
                            ? html`<button class="grid-chip calls" data-part="grid-frozen" aria-haspopup="dialog" title=${t("Frozen: no new run starts on this grid")} onClick=${openRunning}>
                                  ${counts.works > 0 ? t("Frozen · {n} running", { n: counts.works }) : t("Frozen")}
                              </button>`
                            : counts.works > 0 &&
                              html`<button class="grid-chip works" data-part="grid-running" aria-haspopup="dialog" title=${t("Freeze or stop the grid")} onClick=${openRunning}>
                                  ${t("{n} running", { n: counts.works })}
                              </button>`
                    }
                    ${
                        held.length > 0 &&
                        html`<button class="grid-chip calls" data-part="grid-held" title=${t("Stopped sessions keep the messages that wait for them")} onClick=${() => goTo(sessionCard(held[0]))}>
                            ${tn(held.length, "{n} stopped, messages wait", "{n} stopped, messages wait")}
                        </button>`
                    }
                    ${
                        hiddenShown.length > 0 &&
                        html`<button
                            class=${`grid-chip grid-chip-hidden ${showHidden ? "on" : ""}`}
                            data-part="grid-hidden"
                            aria-haspopup="dialog"
                            title=${hiddenNeeds > 0 ? tn(hiddenNeeds, "Hidden cards: {n} needs you", "Hidden cards: {n} need you") : t("Hidden cards")}
                            aria-label=${hiddenNeeds > 0 ? tn(hiddenShown.length, "{n} hidden card, one needs you", "{n} hidden cards, one needs you") : tn(hiddenShown.length, "{n} hidden card", "{n} hidden cards")}
                            onClick=${() => (setMenu(null), setPopup(null), setHiddenOpen(true))}
                        >
                            <${Glyph} name="hidden" size=${16} />
                            <span>${hiddenShown.length}</span>
                            <span class="grid-chip-words">${t("hidden")}</span>
                            ${hiddenNeeds > 0 && html`<span class="grid-chip-badge" data-part="grid-hidden-needs" aria-hidden="true"></span>`}
                        </button>`
                    }
                    <button class="icon-button grid-chip-icon" data-part="grid-activity-open" title=${t("Activity")} aria-label=${t("Activity")} onClick=${openActivity}>
                        <${Icon} name="pulse" size=${18} />
                    </button>
                    <button class="icon-button grid-chip-icon" data-part="grid-find-open" title=${t("Find a card (/)")} aria-label=${t("Find a card")} onClick=${() => setFinding(true)}>
                        <${Icon} name="search" size=${18} />
                    </button>
                </div>`
            }
            ${
                connecting !== null &&
                html`<${ConnectBar}
                    fromTitle=${connecting.from.startsWith("n") ? (notes[connecting.from]?.title ?? "") : titleOfId(connecting.from.slice(1))}
                    note=${connecting.from.startsWith("n")}
                    replies=${connecting.replies}
                    onReplies=${(replies) => setConnecting((was) => (was === null ? was : { ...was, replies }))}
                    onCancel=${() => setConnecting(null)}
                />`
            }
            ${railNode.current.node}
            <div class="grid-pick-box" ref=${pickBox} aria-hidden="true"></div>
            ${
                picked !== null &&
                connecting === null &&
                html`<${PickBar}
                    count=${[...picked].filter((id) => byId.has(id)).length}
                    steers=${steers}
                    finishedLeft=${finishedNow().filter((id) => !picked.has(id)).length}
                    onFinished=${() => setPicked((was) => new Set([...(was ?? []), ...finishedNow()]))}
                    onHide=${() => {
                        const ids = [...picked].filter((id) => byId.has(id));

                        setPicked(null);
                        hideCards(ids, true);
                    }}
                    onTakeOff=${() => takeOffPicked([...picked].filter((id) => byId.has(id)))}
                    onMore=${steers ? pickedMore : undefined}
                    onDone=${() => setPicked(null)}
                />`
            }
            ${
                pressMenu !== null &&
                html`<${PressMenu}
                    at=${{ x: Math.min(pressMenu.at.x, size.current.width - 208), y: Math.min(pressMenu.at.y, size.current.height - 104) }}
                    canNote=${true}
                    onSession=${() => (setPressMenu(null), setDialog({ kind: "new", point: pressMenu.point }))}
                    onNote=${() => void noteAt(pressMenu.point)}
                    onClose=${() => setPressMenu(null)}
                />`
            }
            ${
                dialog?.kind === "new" &&
                html`<${NewSession}
                    busy=${busy}
                    folder=${dialog.folder}
                    onStart=${(request) => void startAt(dialog.point, { ...request, ...(dialog.sector === undefined ? {} : { sector: dialog.sector }) })}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${
                dialog?.kind === "sector" &&
                html`<${SectorDialog}
                    count=${dialog.cards.length}
                    busy=${busy}
                    copy=${gridSettings[place]?.copy ?? [".env*"]}
                    owner=${owner}
                    onMake=${(request) => void makeSector(dialog.cards, request)}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${
                sectorSheet !== null &&
                railItems.some((item) => item.id === sectorSheet) &&
                html`<${SectorSheet}
                    sector=${railItems.find((item) => item.id === sectorSheet)}
                    onShow=${onRailShow}
                    onMerge=${onRailMerge}
                    onStart=${(id) => {
                        const frame = model.sectors.find((each) => each.id === id);

                        setSectorSheet(null);
                        setDialog({ kind: "new", point: frame === undefined ? pointOf() : { x: frame.x + frame.w / 2, y: frame.y + frame.h - CARD.h / 2 }, sector: id, folder: sectorsAll[id]?.folder });
                    }}
                    onCloseSector=${(id) => (setSectorSheet(null), closeSector(id))}
                    onClose=${() => setSectorSheet(null)}
                />`
            }
            ${
                dialog?.kind === "merge" &&
                sectorsAll[dialog.sector] !== undefined &&
                html`<${MergeFlow}
                    key=${dialog.sector}
                    place=${place}
                    id=${dialog.sector}
                    sector=${sectorsAll[dialog.sector]}
                    members=${sectorsAll[dialog.sector].members.flatMap((session) => {
                        const entry = entries.get(session);

                        return entry === undefined || entry.state === "archived" ? [] : [{ id: session, title: entry.title, working: AT_WORK.has(moods.get(sessionCard(session)) ?? "") }];
                    })}
                    busy=${busy}
                    onMerge=${(request) => void mergeSector(dialog.sector, request)}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${
                dialog?.kind === "cell" &&
                html`<${CellDialog}
                    members=${dialog.cards.map((card) => ({ card, title: titleOfId(card.slice(1)) }))}
                    busy=${busy}
                    onMake=${(request) => void makeCell(dialog.cards, request)}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${
                dialog?.kind === "tell" &&
                html`<${SendDialog}
                    title=${t("Cell")}
                    heading=${t("Tell everyone in the cell")}
                    placeholder=${t("One message to each of its sessions, as your own words")}
                    sending=${busy}
                    onSend=${(text, done) => void tellCell(dialog.id, text, done)}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${dialog?.kind === "guard" && html`<${GuardSheet} guard=${gridSettings[place]?.guard ?? {}} steers=${steers} onSet=${setGuard} onClose=${() => setDialog(null)} />`}
            ${
                dialog?.kind === "running" &&
                html`<${RunningSheet}
                    frozen=${gridSettings[place]?.frozen !== undefined}
                    items=${dialog.items}
                    loading=${dialog.loading}
                    busy=${busy}
                    steers=${steers}
                    onFreeze=${(frozen) => void freeze(frozen)}
                    onKill=${(processes) => void killGrid(processes)}
                    onRunning=${() => (setDialog(null), pocket.showRunning())}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${
                dialog?.kind === "send" &&
                html`<${SendDialog} title=${titleOfId(dialog.id)} sending=${busy} onSend=${(text, done) => void sendTo(dialog.id, text, done)} onClose=${() => setDialog(null)} />`
            }
            ${
                dialog?.kind === "subagent" &&
                html`<${SendDialog}
                    title=${titleOfId(dialog.id)}
                    heading=${t("New subagent of {title}", { title: titleOfId(dialog.id) })}
                    placeholder=${t("What should the subagent do? Pi there starts it and tells you what it found")}
                    sending=${busy}
                    onSend=${(text, done) => void sendTo(dialog.id, `Start a subagent (the subagent tool) for this, and tell me what it found:\n\n${text}`, done)}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${
                dialog?.kind === "confirm" &&
                html`<${Confirm}
                    title=${dialog.title}
                    items=${dialog.items}
                    loading=${dialog.loading || busy}
                    yes=${dialog.yes}
                    danger=${dialog.danger}
                    note=${dialog.note}
                    onYes=${dialog.run}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${
                openLine !== undefined &&
                html`<${LineSheet}
                    line=${{ ...openLine, line: openLine.id }}
                    titleOf=${titleOfId}
                    messages=${routes.messages}
                    held=${routes.held}
                    steers=${steers}
                    onReplies=${(replies) => void call("connect", { a: openLine.a, b: openLine.b, replies })}
                    onCut=${() => void cutLine(openLine)}
                    onWithdraw=${(message) => void call("withdraw", { message: message.id })}
                    onRelease=${(id) => void call("release", { id })}
                    onGo=${goToSession}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${
                dialog?.kind === "activity" &&
                activity !== null &&
                html`<${Activity}
                    activity=${activity.activity}
                    messages=${activity.messages}
                    titleOf=${titleOfId}
                    steers=${steers}
                    onWithdraw=${(message) => void call("withdraw", { message: message.id })}
                    onGo=${goToSession}
                    onClose=${() => setDialog(null)}
                />`
            }
            ${finding && html`<${Find} cards=${shown} onGo=${(id) => (setFinding(false), goTo(id))} onClose=${() => setFinding(false)} />`}
            ${menuTitle !== undefined && html`<${CardMenu} at=${menu.at} title=${menuTitle} items=${itemsOf(menu.id)} onClose=${() => setMenu(null)} />`}
            ${
                adding &&
                html`<${AddPanel}
                    candidates=${candidates}
                    boardName=${places.find((each) => each.id === place)?.title ?? null}
                    onAdd=${addSessions}
                    onClose=${() => setAdding(false)}
                />`
            }
            ${
                linkedFor !== null &&
                byId.has(linkedFor) &&
                html`<${LinkedPanel}
                    title=${byId.get(linkedFor).entry.title}
                    linked=${(model.offGrid.get(Number(linkedFor.slice(1))) ?? []).flatMap((each) =>
                        entries.has(each.id)
                            ? [{ ...each, title: entries.get(each.id).title, active: !finished(moodOf(entries.get(each.id), { linkedWork: model.linked.has(each.id) })) }]
                            : [],
                    )}
                    onPut=${(ids) => putLinked(linkedFor, ids)}
                    onClose=${() => setLinkedFor(null)}
                />`
            }
            ${
                hiddenOpen &&
                html`<${HiddenPanel}
                    cards=${hiddenShown}
                    onShow=${(ids) => (hiddenShown.length <= ids.length && setHiddenOpen(false), hideCards(ids, false))}
                    onClose=${() => setHiddenOpen(false)}
                />`
            }
            ${
                // PP-741, Kurowire's thumb's line (`phone/line.tsx`): on a phone, at the foot where the thumb is, who has
                // something for you; a press goes into the first of them, over the whole screen.
                view !== null &&
                forYou.length > 0 &&
                picked === null &&
                connecting === null &&
                html`<div class="grid-thumb" data-part="grid-thumb">
                    <button class="grid-for-you" data-part="grid-thumb-for-you" aria-label=${tn(forYou.length, "{n} for you: go to the first", "{n} for you: go to the first")} onClick=${startRound}>
                        <${Kuro} mood="calls" still=${true} />
                        <span>${t("{n} for you", { n: forYou.length })}</span>
                    </button>
                </div>`
            }
            ${popup !== null && html`<${CardMenu} at=${popup.at} title=${popup.title} items=${popup.items} onClose=${() => setPopup(null)} />`}
            ${toast !== null && html`<${Toast} text=${toast.text} titles=${toast.titles} onUndo=${toast.undo} action=${toast.action} onClose=${() => setToast(null)} />`}
            ${
                view !== null &&
                html`<${Toolbar}
                    tool=${tool}
                    steers=${steers}
                    linking=${connecting !== null}
                    canLayout=${shown.length + cellsShown.length > 1}
                    onTool=${setTool}
                    onAgent=${() => setDialog({ kind: "new", point: pointOf() })}
                    onAgentMenu=${(button) =>
                        geometry.current.popupAt(button, t("Agent"), [
                            { label: t("New session…"), small: t("in the middle of the view"), part: "grid-new-here", run: () => setDialog({ kind: "new", point: pointOf() }) },
                            { label: t("Add sessions you have…"), part: "grid-add-open-menu", run: () => setAdding(true) },
                            ...(selected?.startsWith("s") && byId.has(selected)
                                ? [
                                      { label: t("New subagent of {title}…", { title: titleOfId(selected.slice(1)) }), part: "grid-subagent-open", run: () => setDialog({ kind: "subagent", id: Number(selected.slice(1)) }) },
                                      { label: t("Fork {title}", { title: titleOfId(selected.slice(1)) }), part: "grid-fork", run: () => void forkCard(selected) },
                                  ]
                                : []),
                        ])}
                    onNote=${() => void noteAt(pointOf())}
                    onLink=${() =>
                        connecting !== null
                            ? setConnecting(null)
                            : selected !== null && (selected.startsWith("s") || selected.startsWith("n"))
                              ? startConnect(selected)
                              : setToast({ text: t("Press a card first, or drag from a dot on its edge to another card") })}
                    onLayout=${tidy}
                    onMore=${(button) =>
                        geometry.current.popupAt(button, t("More"), [
                            { label: collapsed ? t("Open every card") : t("Collapse every card"), small: "C", part: "grid-collapse-menu", run: () => collapse(!collapsed) },
                            { label: t("Show every card"), small: "Shift+1", part: "grid-fit-menu", run: fit },
                            { label: t("Find a card"), small: "/", part: "grid-find-menu", run: () => setFinding(true) },
                            ...(steers ? [{ label: t("Add sessions you have…"), part: "grid-add-open-menu", run: () => setAdding(true) }] : []),
                            // PP-719: hide what is done at once, pick several, and whether what is done steps back.
                            ...(finishedNow().length > 0
                                ? [{ label: t("Hide finished sessions"), small: tn(finishedNow().length, "{n} card, with Undo", "{n} cards, with Undo"), part: "grid-hide-finished", run: hideFinished }]
                                : []),
                            { label: t("Pick several…"), small: t("to hide or take off at once"), part: "grid-pick-menu", run: () => setPicked(new Set()) },
                            { label: t("Dim finished cards"), small: t("on this grid"), checked: model.dim, part: "grid-dim-setting", run: () => setDim(!model.dim) },
                            // PP-718: hidden cards seen faded, on this device; sessions made from a card joining this grid by themselves.
                            { label: t("Show hidden cards"), small: t("faded"), checked: showHidden, part: "grid-show-hidden", run: () => setShowHidden(!showHidden) },
                            // PP-723: the grid's guardrails, Freeze and the kill switch, its sectors.
                            { label: t("Guardrails…"), small: t("what its sessions may do"), part: "grid-guard-open", run: () => setDialog({ kind: "guard" }) },
                            ...(steers ? [{ label: gridSettings[place]?.frozen === undefined ? t("Freeze or stop…") : t("Unfreeze or stop…"), small: t("Freeze, the kill switch"), part: "grid-running-open", run: openRunning }] : []),
                            ...sectorsHere().map(([id, sector]) => ({
                                label: t("Sector {name}…", { name: sector.name }),
                                small: sector.kind === "worktree" ? sector.branch : t("project folder"),
                                part: `grid-sector-${id}`,
                                run: () => onSectorMenu(id, stage.current.querySelector('[data-part="grid-tool-more"]')),
                            })),
                            ...(steers
                                ? [
                                      {
                                          label: t("New sessions join"),
                                          small: t("made from a card here"),
                                          checked: gridSettings[place]?.join !== false,
                                          part: "grid-join-setting",
                                          run: () => void call("settings", { place, join: gridSettings[place]?.join === false }),
                                      },
                                  ]
                                : []),
                        ])}
                />`
            }
            <div class="grid-tools" data-part="grid-tools">
                ${
                    frameOf !== null &&
                    html`<svg
                        class="grid-map"
                        data-part="grid-map"
                        viewBox=${`${frameOf.x} ${frameOf.y} ${frameOf.w} ${frameOf.h}`}
                        preserveAspectRatio="xMidYMid meet"
                        role="img"
                        aria-label=${t("Map of the grid: tap to go there")}
                        onPointerDown=${(event) => {
                            const box = event.currentTarget.getBoundingClientRect();
                            const scale = Math.max(frameOf.w / box.width, frameOf.h / box.height);

                            centreOn({
                                x: frameOf.x + frameOf.w / 2 + (event.clientX - box.left - box.width / 2) * scale,
                                y: frameOf.y + frameOf.h / 2 + (event.clientY - box.top - box.height / 2) * scale,
                            });
                        }}
                    >
                        ${allBoxes.map((box) => html`<rect key=${box.id} class="grid-map-card" data-mood=${box.mood} x=${box.x} y=${box.y} width=${box.w} height=${box.h} rx="16" />`)}
                        <rect class="grid-map-view" ref=${mapView} rx="16" vector-effect="non-scaling-stroke" />
                    </svg>`
                }
                <div class="grid-zoom">
                    <button
                        class=${`icon-button ${collapsed ? "on" : ""}`}
                        data-part="grid-collapse"
                        aria-pressed=${collapsed}
                        title=${collapsed ? t("Open every card (C)") : t("Collapse every card (C)")}
                        aria-label=${t("Collapsed cards")}
                        onClick=${() => collapse(!collapsed)}
                    >
                        <${Icon} name="compact" size=${18} />
                    </button>
                    <button class="icon-button" title=${t("Zoom out")} aria-label=${t("Zoom out")} onClick=${() => zoomBy(1 / 1.25)}><${Icon} name="minus" size=${18} /></button>
                    <span class="grid-zoom-words" ref=${zoomWords} aria-live="off"></span>
                    <button class="icon-button" title=${t("Zoom in")} aria-label=${t("Zoom in")} onClick=${() => zoomBy(1.25)}><${Icon} name="plus" size=${18} /></button>
                    <button class="icon-button" title=${t("Show every card (Shift+1)")} aria-label=${t("Show every card")} onClick=${fit}><${Icon} name="fit" size=${18} /></button>
                </div>
            </div>
        </div>
        ${
            inside !== null &&
            html`<${Inside}
                order=${order}
                at=${inside.at}
                leaving=${inside.leaving}
                rectOf=${rectOf}
                factsOf=${factsOf}
                onAt=${onAt}
                onLeave=${leave}
                onLeft=${onLeft}
                onOpen=${open}
                next=${nextOne}
                onNext=${onNext}
                page=${{ steers, drafts, onSend, onAdd: onInsideAdd, onAnswer: answer, onPlan: togglePlan }}
            />`
        }
    </div>`;
}

/** Sessions whose last lines wait to be asked for, and whether a request is out: one at a time, 12 sessions each. */
const lineQueue = [];
let asking = false;

/** Ask for the last lines of these sessions (in sight), each once a page load; `setLines` takes them in. */
function askLines(ids, setLines) {
    for (const id of ids) {
        if (!asked.has(id)) {
            asked.add(id);
            lineQueue.push(id);
        }
    }

    if (asking || lineQueue.length === 0) {
        return;
    }

    asking = true;
    pocket
        .api(`lines?ids=${lineQueue.splice(0, 12).join(",")}`)
        .then((answer) => setLines((was) => ({ ...was, ...answer.lines })))
        .catch(() => {})
        .finally(() => {
            asking = false;
            askLines([], setLines);
        });
}

    return GridPage;
}

/** The direct elbow of a line between two cards, out of the sides that face each other; undefined when one is not placed or they overlap. */
function elbowOf(line, boxOf) {
    const [a, b] = [boxOf(line.from), boxOf(line.to)];

    return a === undefined || b === undefined ? undefined : routed([a, b], [{ key: line.id, a: line.from, b: line.to }]).get(line.id)?.points;
}

/**
 * Which end of a line leads (PP-736, Kurowire's ring at the end of who leads): a session, its fork, task session or the
 * one it started hang off the other end (`to`); a message came from its sender (`from`); a line drawn between two
 * sessions, or a note's, has none, unless one end is the grid's main card.
 */
function leadOf(line, hub) {
    if (["subagent", "fork", "task", "run", "started"].includes(line.kind)) {
        return "to";
    }

    if (line.kind === "send") {
        return "from";
    }

    return hub === null || hub === undefined ? undefined : line.to === hub ? "to" : line.from === hub ? "from" : undefined;
}

/** Where the ring of a line's leading end goes: at its end, beside the card (`dx`, `dy`: the way the line leaves it). */
function ringOf(points, lead) {
    if (lead === undefined || points.length < 2) {
        return undefined;
    }

    const [at, next] = lead === "from" ? [points[0], points[1]] : [points.at(-1), points.at(-2)];

    return { x: at.x, y: at.y, dx: Math.sign(next.x - at.x), dy: Math.sign(next.y - at.y) };
}

/** Where a card's dot on `side` is: the middle of that side, where lines leave it (PP-712). */
function portOf(box, side) {
    return side === "left" ? { x: box.x, y: box.y + box.h / 2 } : side === "right" ? { x: box.x + box.w, y: box.y + box.h / 2 } : side === "top" ? { x: box.x + box.w / 2, y: box.y } : { x: box.x + box.w / 2, y: box.y + box.h };
}
