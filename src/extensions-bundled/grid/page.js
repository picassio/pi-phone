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
import {
    alongOf,
    allWithin,
    boundsOf,
    CARD,
    centredOn,
    elbowBetween,
    FAR,
    fitted,
    flightAt,
    overlapping,
    pannedBy,
    pathOf,
    placeCards,
    snapped,
    tidied,
    viewOf,
    zoomedTo,
} from "./geometry.js";
import { createGestures } from "./gestures.js";
import {
    addOps,
    applyOps,
    boardOf,
    candidatesOf,
    cardsOf,
    foldsOf,
    gridOf,
    LOOSE,
    lineOfSend,
    linesOf,
    linkedAtWork,
    makerOf,
    membersOf,
    moodOf,
    PLACE,
    placeOf,
    placesOf,
    removeOps,
    roleOf,
    sessionCard,
    stepOf,
} from "./model.js";
import { PING_MS } from "./watches.js";

/** The grid this device showed last. */
export const PLACE_KEY = "pi-phone.grid.place";
/** Where the camera was on each grid, on this device. */
const cameraKey = (place) => `pi-phone.grid.camera.${place}`;
/** Whether cards are collapsed, on this device (on a phone at first). */
const COLLAPSED_KEY = "pi-phone.grid.collapsed";
/** The sessions whose subagents are folded behind them, on this device. */
const FOLDED_KEY = "pi-phone.grid.folded";
/** How much a turn of the wheel zooms with Ctrl (a pinch on a touchpad comes so), and the most one event does. */
const WHEEL = { by: 0.01, most: 60 };
/** How far past the view a card still counts as in sight (its last line is read), in view pixels. */
const MARGIN = 80;
/** How long a message takes to travel its line, and a flight to a card. */
const GLOW_MS = 1100;
const FLIGHT_MS = 450;
/** How near, in view pixels, a dragged card aligns with another's edge or middle. */
const SNAP = 8;

const reduced = matchMedia("(prefers-reduced-motion: reduce)");
const phone = matchMedia("(max-width: 699px)");
/** What a fit keeps clear of: the chips on top, and the map and the zoom below. */
const room = () => (phone.matches ? { top: 64, right: 16, bottom: 176, left: 16 } : { top: 64, right: 32, bottom: 176, left: 32 });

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
export function gridPageOf(pocket, say, sayN, parts) {
    const { html, Icon, Choice, useEffect, useLayoutEffect, useMemo, useRef, useState } = pocket;
    const { AddPanel, Card, CardMenu, Find, Toast, Welcome } = parts;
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

/** The subagent cards whose places were sent to keep, so each is sent once. */
const keeping = new Set();
/** Sessions whose last line was asked for, so each is asked once a page load. */
const asked = new Set();

/**
 * What a card says: its title, where it works, its model and last line; at a glance its job, the step it is at and its
 * time (how long it works, or since when it rests; a step's time once it has gone on past a minute).
 */
function faceOf(entry, { mood, lines, now, parent }) {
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
    const step = stepOf(entry, now, toLocal);
    const line = entry.lastLine ?? lines[entry.id];
    const agent = entry.kind === "subagent";

    return {
        title: entry.title,
        where: agent ? t("Subagent of {title}", { title: parent?.title ?? "" }) : [entry.machine, entry.folder].filter(Boolean).join(" · "),
        model: entry.model ?? "",
        maker: makerOf(entry.model),
        last: waitsFor ?? (busy ? (agent ? (entry.step?.text ?? t("Working…")) : (line ?? t("Working…"))) : (failure ?? (agent ? (entry.asked ?? "") : (line ?? "")))),
        job: waitsFor ?? failure ?? (busy ? t("Working…") : agent ? (entry.asked ?? "") : [entry.machine, entry.folder].filter(Boolean).join(" · ")),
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
        label: moodWords(mood, agent),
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

function GridPage({ close, place: wanted, focus }) {
    // What the server says (`view`): every session and subagent this person may see, by id, where they put the cards of
    // each grid, and the messages of the last half hour; then kept up by its events.
    const [view, setView] = useState(null);
    const [lastLines, setLastLines] = useState({});
    const entries = view?.entries ?? new Map();
    const all = view?.spots ?? {};
    const sends = view?.sends ?? [];
    const list = useMemo(() => [...entries.values()], [entries]);
    const places = useMemo(() => placesOf(list, all), [list, all]);
    const [chosen, setChosen] = useState(() => wanted ?? localStorage.getItem(PLACE_KEY));
    const place = resolvePlace(chosen, places, entries, pocket.conversationId());
    const steers = pocket.me()?.role !== "viewer";
    const [drag, setDrag] = useState(null);
    const [guides, setGuides] = useState([]);
    const [collapsed, setCollapsed] = useState(() => kept(COLLAPSED_KEY, phone.matches));
    const [folded, setFolded] = useState(() => new Set(kept(FOLDED_KEY, [])));
    const [adding, setAdding] = useState(false);
    const [finding, setFinding] = useState(false);
    const [menu, setMenu] = useState(null);
    const [toast, setToast] = useState(null);

    useEffect(() => {
        localStorage.setItem(PLACE_KEY, place);
    }, [place]);

    /** Collapse or open every card: kept on this device once chosen (until then, collapsed on a phone). */
    const collapse = (next) => {
        localStorage.setItem(COLLAPSED_KEY, JSON.stringify(next));
        setCollapsed(next);
    };
    useEffect(() => localStorage.setItem(FOLDED_KEY, JSON.stringify([...folded])), [folded]);

    // Once a page: the view, then its changes as the server hears them, only while the page is open (PP-711): it says
    // so every half minute, and reads the view again if the server had let this tab go (asleep, or the server restarted).
    useEffect(() => {
        const read = () =>
            pocket.api("view").then(
                (answer) => setView({ entries: new Map(answer.entries.map((entry) => [entry.id, entry])), spots: answer.spots, sends: answer.sends }),
                failed,
            );
        // crypto.randomUUID is only on https and localhost pages; this is on plain-http addresses too.
        const tab = [...crypto.getRandomValues(new Uint8Array(12))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
        const watch = () => pocket.api("watch", { tab });

        read();
        watch().catch(failed);

        const ping = setInterval(() => watch().then((answer) => answer.fresh && read(), () => {}), PING_MS);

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
            pocket.on("spots", (spots) => setView((was) => (was === null ? was : { ...was, spots }))),
            pocket.on("sent", (send) => {
                setView((was) => (was === null ? was : { ...was, sends: [...was.sends.filter((each) => serverNow() - each.at < 30 * 60_000), send] }));
                requestAnimationFrame(() => {
                    const { model: now, spotOf: at } = geometry.current;

                    glow(lineOfSend([...now.lines, ...linesOf(now.cards, [send], serverNow())], now.cards, send), now, at, send);
                });
            }),
        ];

        return () => {
            clearInterval(ping);
            stops.forEach((stop) => stop());
            pocket.api("unwatch", { tab }).catch(() => {});
        };
    }, []);

    // Everything on this grid, worked out again only as what it rests on changes.
    const model = useMemo(() => {
        const at = serverNow();
        const members = membersOf(all[place]);
        const cards = cardsOf(list, members, { now: at, folded });
        const { at: spots, placedNow } = placeCards(cards, all[place] ?? {}, (card) => card.parent);

        return { cards, spots, placedNow, linked: linkedAtWork(list), members, folds: foldsOf(list, members, at), lines: linesOf(cards, sends, at) };
    }, [list, all, place, folded, sends]);

    const byId = useMemo(() => new Map(model.cards.map((card) => [card.id, card])), [model.cards]);
    const spotOf = (id) => (drag?.card === id ? drag : model.spots.get(id));

    // Subagents' cards, new on the grid, are kept where they first stood (beside their session).
    useEffect(() => {
        if (view === null || !steers) {
            return;
        }

        const fresh = model.placedNow.filter((id) => id.startsWith("a") && !keeping.has(`${place}|${id}`));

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
    const world = useRef(null);
    const glows = useRef(null);
    const camera = useRef(null);
    const size = useRef({ width: 0, height: 0 });
    const frame = useRef(0);
    const geometry = useRef({});
    const saveTimer = useRef(0);
    const settleTimer = useRef(0);
    const lastCalled = useRef(null);
    const flight = useRef(0);
    const dots = useRef(null);
    const zoomWords = useRef(null);
    const mapView = useRef(null);
    /** The part of the grid the small map draws: every card, with room around. */
    const mapFrame = useRef(null);
    /** What the last paint set, so a frame that changes nothing of it sets nothing. */
    const painted = useRef({ unit: 0, unzoom: "" });
    /** Each card's element as last made, with what it showed (`cardNode`). */
    const cards = useRef(new Map());

    geometry.current = { ...geometry.current, model, spotOf, byId, place, all, steers, entries, collapsed };

    // ─── Changes to the grid, each with its Undo ───
    /** Send changes to the server, showing them here at once; a failure says so, and the server's places come back. */
    const send = (ops) => {
        setView((was) => (was === null ? was : { ...was, spots: applyOps(was.spots, ops) }));

        return pocket.api("change", { ops }).then(
            (answer) => setView((was) => (was === null ? was : { ...was, spots: answer.spots })),
            failed,
        );
    };
    /** Do changes and say so, with an Undo that sends their inverse. */
    const change = ({ ops, undo }, text) => {
        void send(ops);
        setToast({ text, undo: () => (void send(undo), setToast(null)) });
    };
    const addSessions = (ids) => {
        const { model: now, place: here, all: spots } = geometry.current;
        const cards = [...now.cards.map((card) => ({ id: card.id })), ...ids.map((id) => ({ id: `s${id}` }))];
        const placedSpots = { ...(spots[here] ?? {}) };

        for (const [id, spot] of now.spots) {
            placedSpots[id] = spot;
        }

        // The new ones side by side, under what is there, or by the card they hang from when it is on the grid.
        const parents = new Map(
            [...geometry.current.entries.values()].map((entry) => [
                `s${entry.id}`,
                entry.forkOf !== undefined ? `s${entry.forkOf}` : entry.startedFrom !== undefined ? `s${entry.startedFrom}` : undefined,
            ]),
        );
        const { at } = placeCards(cards, placedSpots, (card) => parents.get(card.id));
        const adds = ids.map((id) => ({ id: `s${id}`, ...at.get(`s${id}`) }));

        setAdding(false);
        change(addOps(spots, here, adds), tn(adds.length, "Added {n} session to the grid", "Added {n} sessions to the grid"));
        requestAnimationFrame(() => fitTo([...adds.map((add) => ({ ...add, w: CARD.w, h: CARD.h })), ...boxes()]));
    };
    const removeCard = (id) => {
        const { place: here, all: spots } = geometry.current;
        const title = byId.get(id)?.entry.title ?? "";

        setMenu(null);
        change(removeOps(spots, here, [id]), t("Took {title} off the grid", { title }));
    };
    const tidy = () => {
        const { model: now, place: here, all: spots } = geometry.current;
        const at = tidied(boxes(), now.lines.map((line) => ({ a: line.from, b: line.to })));
        const put = [...at].map(([id, spot]) => ({ id, ...spot }));
        const was = put.map(({ id }) => ({ id, ...(spots[here]?.[id] ?? now.spots.get(id)) }));

        change({ ops: [{ place: here, put }], undo: [{ place: here, put: was }] }, t("Tidied up the grid"));
        requestAnimationFrame(() => fitTo(put.map((each) => ({ ...each, w: CARD.w, h: CARD.h }))));
    };
    const undoLast = () => toast?.undo?.();

    // The same function on every draw, so the cards (memoized) draw again only as what they show changes.
    const [open] = useState(() => (id) => {
        const card = geometry.current.byId.get(id);

        if (card !== undefined) {
            pocket.openConversation(card.entry.id);
        }
    });
    const [onMore] = useState(() => (id, button) => {
        const box = button.getBoundingClientRect();
        const area = stage.current.getBoundingClientRect();

        setMenu({ id, at: { x: Math.min(box.right - area.left, area.width - 8) - 200, y: box.bottom - area.top + 4 } });
    });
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

        element.toggleAttribute("data-far", far);

        // Letters far out are as large as near ones at this zoom, in steps of 5%: set only far out, and only as it
        // changes, as every card's style is worked out again with it.
        if (far) {
            const unzoom = Math.exp(Math.round(Math.log(1 / cam.zoom) / Math.log(1.05)) * Math.log(1.05)).toFixed(3);

            if (painted.current.unzoom !== unzoom) {
                painted.current.unzoom = unzoom;
                element.style.setProperty("--grid-unzoom", unzoom);
            }
        }

        if (zoomWords.current !== null) {
            zoomWords.current.textContent = `${Math.round(cam.zoom * 100)}%`;
        }

        paintMap();
        cull();
    };
    const schedule = () => {
        frame.current ||= requestAnimationFrame(paint);
    };
    const setCamera = (next, save = true) => {
        camera.current = next;
        schedule();
        // A layer of its own while it moves, so a pan or a pinch costs no painting; let go of a moment after, so the
        // letters are drawn again sharp at the zoom it stopped at.
        world.current?.style.setProperty("will-change", "transform");
        clearTimeout(settleTimer.current);
        settleTimer.current = setTimeout(() => world.current?.style.removeProperty("will-change"), 250);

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
        };

        flight.current = requestAnimationFrame(step);
    };
    const boxes = () => geometry.current.model.cards.map((card) => ({ id: card.id, ...geometry.current.spotOf(card.id), w: CARD.w, h: CARD.h }));
    const fitTo = (list) => flyTo(fitted(list, size.current, room(), 1));
    const fit = () => fitTo(boxes());
    const zoomBy = (factor, at = { x: size.current.width / 2, y: size.current.height / 2 }) => setCamera(zoomedTo(camera.current, camera.current.zoom * factor, at));
    /** The view's middle on a grid point (the small map's), at the zoom it has. */
    const centreOn = (point, zoom = camera.current.zoom) => setCamera({ x: point.x - size.current.width / 2 / zoom, y: point.y - size.current.height / 2 / zoom, zoom });
    /** Fly to a card, near enough to read it. */
    const goTo = (id) => {
        const spot = geometry.current.spotOf(id);

        if (spot !== undefined) {
            flyTo(centredOn({ ...spot, w: CARD.w, h: CARD.h }, size.current, Math.max(camera.current.zoom, phone.matches ? 1 : 0.9)));
        }
    };
    /**
     * A card's element, made again only when what it shows changed: the same element as before tells Preact to leave it
     * be, so a draw (a drag, a pan's end, any change elsewhere) redraws only the cards that changed.
     */
    const cardNode = (props) => {
        const was = cards.current.get(props.id);

        if (was !== undefined && Object.keys(props).every((key) => key === "folds" || Object.is(was.props[key], props[key]))) {
            return was.node;
        }

        const node = html`<${Card} key=${props.id} ...${props} fold=${props.folds} />`;

        cards.current.set(props.id, { props, node });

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

        if (on !== undefined) {
            setChosen(on);
            setTimeout(() => goTo(sessionCard(Number(focus))), 120);
        } else if (entry !== undefined) {
            setChosen(placeOf(entry));
            setToast({
                text: t("{title} is on no grid yet", { title: entry.title }),
                action: { label: t("Add it"), run: () => (setToast(null), addSessions([entry.id])) },
            });
        }
    }, [view === null, focus]);

    /** The next card whose Kuro calls for you, after the one shown last (Kurowire's \".\" and its \"N for you\"). */
    const nextNeeding = () => {
        const calling = geometry.current.model.cards.filter((card) => geometry.current.moods?.get(card.id) === "calls");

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

    /** The last lines of idle sessions in sight are asked for, a few at a time. */
    function cull() {
        const cam = camera.current;

        if (cam === null) {
            return;
        }

        const view = viewOf(cam, size.current);
        const margin = MARGIN / cam.zoom;
        const wide = { x: view.x - margin, y: view.y - margin, w: view.w + margin * 2, h: view.h + margin * 2 };
        const want = [];

        for (const card of geometry.current.model.cards) {
            const spot = geometry.current.spotOf(card.id);

            if (
                card.entry.kind === "session" &&
                spot !== undefined &&
                (card.entry.state === "idle" || card.entry.state === "settled") &&
                card.entry.lastLine === undefined &&
                !asked.has(card.entry.id) &&
                overlapping({ ...spot, w: CARD.w, h: CARD.h }, wide)
            ) {
                want.push(card.entry.id);
            }
        }

        askLines(want, setLastLines);
    }

    useLayoutEffect(() => {
        const element = stage.current;

        size.current = { width: element.clientWidth, height: element.clientHeight };

        const saved = kept(cameraKey(place), null);
        const valid = saved !== null && [saved.x, saved.y, saved.zoom].every(Number.isFinite);
        const view = valid ? { x: saved.x, y: saved.y, zoom: Math.min(2, Math.max(0.15, saved.zoom)) } : null;

        // Coming to a grid shows all of its cards, whoever came or moved since: the view kept from last time stays only
        // while every card is in it (Kurowire's rule).
        camera.current = view !== null && allWithin(boxes(), viewOf(view, size.current)) ? view : fitted(boxes(), size.current, room(), 1);
        paint();

        const resize = new ResizeObserver(() => {
            size.current = { width: element.clientWidth, height: element.clientHeight };
            schedule();
        });

        resize.observe(element);

        return () => {
            resize.disconnect();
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
        const local = (event) => {
            const box = element.getBoundingClientRect();

            return { x: event.clientX - box.left, y: event.clientY - box.top };
        };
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
            const near = snapped({ x, y, w: CARD.w, h: CARD.h }, others, SNAP / camera.current.zoom);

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
                    case "tap":
                        if (action.card !== null) {
                            open(action.card);
                        }

                        break;
                }
            }
        };
        const down = (event) => {
            if (event.pointerType === "mouse" && event.button !== 0 && event.button !== 1) {
                return;
            }

            // The page's own controls over the grid keep their presses.
            if (event.target.closest?.(".grid-tools, .grid-top, .grid-panel, .grid-find, .grid-menu, .grid-toast, .grid-welcome, .grid-card-more, .grid-card-left, .grid-fold")) {
                return;
            }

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
            const card = event.pointerType === "mouse" && event.button === 1 ? null : (event.target.closest?.("[data-card]")?.dataset.card ?? null);

            run(gestures.down({ id: event.pointerId, ...local(event), t: performance.now(), card, mouse: event.pointerType === "mouse" }));
            arm();
        };
        const move = (event) => {
            run(gestures.move({ id: event.pointerId, ...local(event), t: performance.now() }));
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
        const wheel = (event) => {
            if (event.target.closest?.(".grid-panel, .grid-find, .grid-menu")) {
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
            } else if (event.key === "T" && event.shiftKey && geometry.current.steers) {
                tidy();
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

        return () => {
            clearTimeout(timer);
            cancelAnimationFrame(dragFrame);
            element.removeEventListener("pointerdown", down);
            element.removeEventListener("pointermove", move);
            element.removeEventListener("pointerup", up);
            element.removeEventListener("pointercancel", cancel);
            element.removeEventListener("lostpointercapture", lost);
            element.removeEventListener("wheel", wheel);
            element.removeEventListener("keydown", key);
        };
    }, [place]);

    geometry.current.undo = undoLast;

    // ─── A message passing travels its line (heard with the view's other events, above) ───
    /** A dot of light travels the line from the sender to the receiver; with reduced motion the line lights up instead. */
    function glow(found, now, at, send) {
        if (found === undefined || glows.current === null || document.hidden) {
            return;
        }

        const line = now.lines.find((each) => each.id === found.id) ?? linesOf(now.cards, [send], serverNow()).find((each) => each.id === found.id);
        const route = line === undefined ? undefined : routeOf(line, at);

        if (route === undefined) {
            return;
        }

        const points = alongOf(found.backward ? route.toReversed() : route);
        const path = world.current?.querySelector(`[data-line="${CSS.escape(found.id)}"]`);

        path?.classList.add("passing");
        setTimeout(() => path?.classList.remove("passing"), GLOW_MS + 300);

        if (reduced.matches) {
            return;
        }

        const dot = document.createElement("div");

        dot.className = "grid-glow";
        glows.current.append(dot);
        // Along each run of the line at an even pace, fading in as it leaves and out as it arrives: once, not a loop.
        dot.animate(
            points.map((point, index) => ({
                transform: `translate(${point.x}px, ${point.y}px)`,
                opacity: index === 0 || index === points.length - 1 ? 0 : 1,
                offset: point.offset,
            })),
            { duration: GLOW_MS, easing: "linear" },
        ).finished.then(
            () => dot.remove(),
            () => dot.remove(),
        );
    }

    // ─── What shows ───
    const now = Date.now();
    const counts = { calls: 0, works: 0 };
    const shown = model.cards.map((card) => {
        const { entry } = card;
        const spot = spotOf(card.id);
        const role = roleOf(entry);
        const mood = moodOf(entry, entry.kind === "session" ? { unseen: pocket.unseen(entry.id), linkedWork: model.linked.has(entry.id) } : {});
        const face = faceOf(entry, { mood, lines: lastLines, now, parent: entry.parent === undefined ? undefined : entries.get(entry.parent) });

        counts[mood] = (counts[mood] ?? 0) + 1;

        return entry.kind === "session"
            ? { id: card.id, spot, mood, role, fold: model.folds.get(entry.id), folded: folded.has(entry.id), ...face }
            : { id: card.id, spot, mood, role, ...face };
    });
    const moods = new Map(shown.map((card) => [card.id, card.mood]));

    geometry.current.moods = moods;

    const allBoxes = shown.filter((card) => card.spot !== undefined).map((card) => ({ ...card.spot, w: CARD.w, h: CARD.h, mood: card.mood, id: card.id }));
    // A line with work on it (either end at work, waiting on the other, or calling for you) is lit, and flows. Each turns
    // where it passes no other card, when it can.
    const lines = model.lines.flatMap((line) => {
        const route = routeOf(line, spotOf, allBoxes.filter((box) => box.id !== line.from && box.id !== line.to));
        const live = ["works", "waits", "calls"].includes(moods.get(line.from)) || ["works", "waits", "calls"].includes(moods.get(line.to));

        return route === undefined ? [] : [{ ...line, d: pathOf(route), live }];
    });
    const bounds = boundsOf(allBoxes);
    // The small map draws every card, with a card's room around them.
    const frameOf = bounds === undefined ? null : { x: bounds.x - CARD.w, y: bounds.y - CARD.h, w: bounds.w + CARD.w * 2, h: bounds.h + CARD.h * 2 };

    mapFrame.current = frameOf;

    const candidates = useMemo(() => candidatesOf(list, place, all), [list, all, place]);
    const choices = places.map((each) => ({
        value: each.id,
        label: each.id === LOOSE ? t("No board") : t("Board {name}", { name: each.title }),
        detail: tn(each.count, "{n} session", "{n} sessions"),
    }));

    if (!choices.some((choice) => choice.value === place)) {
        choices.push({ value: place, label: place === LOOSE ? t("No board") : t("Board {name}", { name: boardOf(place) }), detail: tn(0, "{n} session", "{n} sessions") });
    }

    const menuCard = menu === null ? undefined : byId.get(menu.id);

    return html`<div class="grid-page" data-part="grid-page" data-no-swipe aria-label=${t("Grid")}>
        <header class="grid-head">
            <div class="grid-head-title">
                <h2>${t("Grid")}</h2>
                <div class="grid-head-sub" data-part="grid-summary">${view === null ? t("Loading…") : tn(shown.length, "{n} card", "{n} cards")}</div>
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
            class=${`grid-stage ${collapsed ? "collapsed" : ""}`}
            ref=${stage}
            tabindex="0"
            data-part="grid-stage"
            aria-label=${t("Sessions as cards: drag to move around, pinch or Ctrl and the wheel to zoom, hold a card to move it")}
        >
            <div class="grid-dots" ref=${dots} aria-hidden="true"></div>
            <div class="grid-world" ref=${world}>
                <svg class="grid-lines" aria-hidden="true">
                    ${lines.map((line) => html`<path key=${line.id} data-line=${line.id} class=${`grid-line ${line.kind} ${line.live ? "live" : ""}`} d=${line.d} />`)}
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
                </svg>
                ${shown.map((card) =>
                    cardNode({
                        id: card.id,
                        x: card.spot?.x ?? 0,
                        y: card.spot?.y ?? 0,
                        mood: card.mood,
                        label: card.label,
                        title: card.title,
                        where: card.where,
                        model: card.model,
                        maker: card.maker,
                        role: card.role,
                        last: card.last,
                        job: card.job,
                        step: card.step,
                        stuck: card.stuck,
                        time: card.time,
                        left: card.left,
                        leftLabel: card.leftLabel,
                        collapsed,
                        fold: card.fold === undefined ? undefined : `${card.fold.count}:${card.fold.works}:${card.fold.calls}:${card.fold.hurt}`,
                        folds: card.fold,
                        folded: card.folded,
                        lifted: drag?.card === card.id,
                        open,
                        onMore: steers || card.fold !== undefined ? onMore : undefined,
                        onFold,
                    }),
                )}
                <div class="grid-glows" ref=${glows}></div>
            </div>
            ${
                view !== null &&
                shown.length === 0 &&
                html`<${Welcome} canAdd=${steers} others=${candidates.length} onAdd=${() => setAdding(true)} />`
            }
            ${
                shown.length > 0 &&
                html`<div class="grid-top" data-part="grid-top">
                    ${
                        counts.calls > 0 &&
                        html`<button class="grid-chip calls" data-part="grid-for-you" title=${t("Go to the next card that needs you (.)")} onClick=${nextNeeding}>
                            ${t("{n} for you", { n: counts.calls })}
                        </button>`
                    }
                    ${
                        counts.works > 0 &&
                        html`<button class="grid-chip works" data-part="grid-running" title=${t("Running now")} onClick=${() => pocket.showRunning()}>
                            ${t("{n} running", { n: counts.works })}
                        </button>`
                    }
                    <button class="icon-button grid-chip-icon" data-part="grid-find-open" title=${t("Find a card (/)")} aria-label=${t("Find a card")} onClick=${() => setFinding(true)}>
                        <${Icon} name="search" size=${18} />
                    </button>
                </div>`
            }
            ${finding && html`<${Find} cards=${shown} onGo=${(id) => (setFinding(false), goTo(id))} onClose=${() => setFinding(false)} />`}
            ${
                menuCard !== undefined &&
                html`<${CardMenu}
                    at=${menu.at}
                    title=${menuCard.entry.title}
                    canFold=${menuCard.entry.kind === "session" && model.folds.has(menuCard.entry.id)}
                    folded=${menuCard.entry.kind === "session" && folded.has(menuCard.entry.id)}
                    canRemove=${steers && menuCard.entry.kind === "session"}
                    onOpen=${() => (setMenu(null), open(menu.id))}
                    onFold=${() => (setMenu(null), onFold(menu.id))}
                    onRemove=${() => removeCard(menu.id)}
                    onClose=${() => setMenu(null)}
                />`
            }
            ${
                adding &&
                html`<${AddPanel}
                    candidates=${candidates}
                    boardName=${places.find((each) => each.id === place)?.title ?? null}
                    onAdd=${addSessions}
                    onClose=${() => setAdding(false)}
                />`
            }
            ${toast !== null && html`<${Toast} text=${toast.text} onUndo=${toast.undo} action=${toast.action} onClose=${() => setToast(null)} />`}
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
                    ${
                        steers &&
                        html`<button class="icon-button" data-part="grid-tidy" title=${t("Tidy up the grid (Shift+T)")} aria-label=${t("Tidy up the grid")} disabled=${shown.length < 2} onClick=${tidy}>
                            <${Icon} name="sparkle" size=${18} />
                        </button>`
                    }
                    <button class="icon-button" title=${t("Zoom out")} aria-label=${t("Zoom out")} onClick=${() => zoomBy(1 / 1.25)}><${Icon} name="minus" size=${18} /></button>
                    <span class="grid-zoom-words" ref=${zoomWords} aria-live="off"></span>
                    <button class="icon-button" title=${t("Zoom in")} aria-label=${t("Zoom in")} onClick=${() => zoomBy(1.25)}><${Icon} name="plus" size=${18} /></button>
                    <button class="icon-button" title=${t("Show every card (Shift+1)")} aria-label=${t("Show every card")} onClick=${fit}><${Icon} name="fit" size=${18} /></button>
                </div>
            </div>
        </div>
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

/** The route of a line between two cards, at right angles (`elbowBetween`); undefined when one is not placed or they overlap. */
function routeOf(line, spotOf, others = []) {
    const [a, b] = [spotOf(line.from), spotOf(line.to)];

    return a === undefined || b === undefined ? undefined : elbowBetween({ ...a, w: CARD.w, h: CARD.h }, { ...b, w: CARD.w, h: CARD.h }, others);
}
