// The app's one clock (PP-363, PP-610), for what shows life and for times that count up. A looping CSS animation keeps
// the WebView drawing at the display's rate (on a phone, 120 Hz at a high DPI), which heated the phone while the app was
// on screen; so nothing loops. A first clock stepped data-tick on <html> twice a second (PP-363), which the owner found
// too jerky; this one beats 30 times a second, and only the elements that move change:
// - `MOVING` lists what moves and how. The ticker keeps the moving elements in a list (a MutationObserver adds and
//   drops them as the page changes; nothing is queried on a tick), and on each beat sets their variables (--pulse,
//   --turn, …) on their own inline style, from the time since each appeared, where style.css draws them. A value on
//   <html> would restyle the whole page 30 times a second; a variable on a dot restyles the dot. Only those in view
//   move (an IntersectionObserver says which): one scrolled away or in a part of the page not shown waits.
// - Once a second it calls the components that count seconds (`everySecond`), so their times change in a beat's frame.
// It beats only while something moves on a page that shows and motion is not reduced, once a second while only times
// count, and not at all otherwise. Under reduced motion the variables go, and everything stays as style.css's fallbacks
// draw it.

/** Beats a second while something moves: the owner's choice among 2, 10, 15, 30 and 60 (PP-610). */
export const RATE = 30;
const BEAT_MS = 1000 / RATE;
const SECOND_MS = 1000;

const round = (value) => String(Math.round(value * 1000) / 1000);

/** 0 at the start of each period, 1 halfway, 0 again at its end, along a sine: a pulse's dimming. */
const wave = (seconds, period) => round((1 - Math.cos((2 * Math.PI * seconds) / period)) / 2);

const phase = (seconds, period) => (((seconds % period) + period) % period) / period;

/** The CSS ease-out and ease-in-out curves, near enough for a ring or a bar. */
const easeOut = (x) => 1 - (1 - x) ** 3;
const easeInOut = (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2);

/** A lit quadrant going around clockwise from the top left: column, row, and its place. */
function quadrant(seconds, period) {
    const step = Math.floor(phase(seconds, period) * 4);

    return { "--qx": String(step === 1 || step === 2 ? 1 : 0), "--qy": String(step >= 2 ? 1 : 0), "--step": String(step) };
}

const pulse = (period) => (seconds) => ({ "--pulse": wave(seconds, period) });

/**
 * What moves: the elements, and the variables to set on them at `seconds` since they appeared (`index`: their place
 * among their siblings, for things that move in turn). Each element moves one way, the first that matches.
 */
export const MOVING = [
    {
        name: "pulse",
        selector: [
            ".live-dot:not(.live-line.limited .live-dot)",
            ".pulse:not(.topbar .pulse)",
            ".sa-dot.working",
            ".session-working",
            ".agents-dot.working",
            ".board-cell.working",
            ".pip-mark.working",
            ".pip-bubble.busy",
            ".rail-pip.lit",
            ".ci-dot",
            ".better-cell.now",
            ".better-dot",
        ].join(", "),
        set: pulse(1.4),
    },
    { name: "breathe", selector: ".boot-mark:not(.boot.failed .boot-mark)", set: pulse(2.4) },
    { name: "placeholder", selector: ".session-placeholder", set: (seconds, index) => ({ "--pulse": wave(seconds - index * 0.2, 1.4) }) },
    { name: "spin", selector: ".status-work, .pb-spin", set: (seconds) => ({ "--turn": round(phase(seconds, 0.9)) }) },
    { name: "quadrant", selector: ".spinner", set: (seconds) => quadrant(seconds, 0.8) },
    { name: "state-quadrant", selector: ".state-mark.working", set: (seconds) => quadrant(seconds, 1.6) },
    {
        name: "caret",
        selector: ".md.streaming, .live-thought-text.streaming, .assist-caret",
        set: (seconds) => ({ "--caret": phase(seconds, 1) < 0.5 ? "1" : "0" }),
    },
    { name: "ring", selector: ".assist-big.listening, .mic-button.listening", set: (seconds) => ({ "--ring": round(easeOut(phase(seconds, 1.6))) }) },
    { name: "sweep", selector: ".browser-progress.on", set: (seconds) => ({ "--sweep": round(easeInOut(phase(seconds, 1.1))) }) },
    {
        name: "typing",
        selector: ".typing-dots > span",
        // Each dot lights over the first 60% of its turn and rests for the rest, the next one 0.15 s later: a wave.
        set: (seconds, index) => {
            const at = phase(seconds - index * 0.15, 1.2);

            return { "--glow": at < 0.6 ? round((1 - Math.cos((2 * Math.PI * at) / 0.6)) / 2) : "0" };
        },
    },
    { name: "avatar", selector: ".avatar.typing", set: (seconds) => ({ "--glow": wave(seconds, 1.2) }) },
];

let ALL = MOVING.map((each) => each.selector).join(", ");
const VARIABLES = ["--pulse", "--turn", "--qx", "--qy", "--step", "--caret", "--ring", "--sweep", "--glow"];

const root = document.documentElement;
const reduceQuery = matchMedia("(prefers-reduced-motion: reduce)");
/** The elements that move now: how, since when, and their place among their siblings. */
const moving = new Map();
/** Those of them in view: only they are drawn, and only they keep the ticker beating. */
const inView = new Set();
let seen;
/** What counts seconds: called once a second while the page shows. */
const seconds = new Set();
let timer = 0;
let period = 0;
/** When the next beat is due. */
let next = 0;
let lastSecond = 0;
let observer;
/** Beats so far, and the variables they set: for tests and the curious (`window.piTicker`). */
const counts = { beats: 0, writes: 0 };

/** Reduced motion as theme.js puts it on the page (data-motion), or the system's before it has. */
const reduced = () => (root.dataset.motion === undefined ? reduceQuery.matches : root.dataset.motion === "reduced");

const shown = () => document.visibilityState === "visible";

const kindOf = (element) => MOVING.find((each) => element.matches(each.selector));

function clear(element) {
    for (const name of VARIABLES) {
        element.style.removeProperty(name);
    }
}

function add(element) {
    const kind = kindOf(element);
    const known = moving.get(element);

    if (known?.kind === kind) {
        return;
    }

    if (kind === undefined) {
        if (known !== undefined) {
            drop(element);
            clear(element);
        }

        return;
    }

    moving.set(element, { kind, born: performance.now(), index: [...element.parentElement.children].indexOf(element) });
    seen.observe(element);
}

function drop(element) {
    moving.delete(element);
    inView.delete(element);
    seen.unobserve(element);
}

/** What scrolled out of view, or sits in a part of the page that is not shown (display: none), stops moving. */
function viewed(entries) {
    for (const entry of entries) {
        if (entry.isIntersecting && moving.has(entry.target)) {
            inView.add(entry.target);
        } else {
            inView.delete(entry.target);
        }
    }

    check();
}

/** Look again at an element whose class changed, and what is in it (a class can change what its children are). */
function recheck(element) {
    add(element);

    for (const [each] of moving) {
        if (each !== element && element.contains(each)) {
            add(each);
        }
    }

    for (const each of element.querySelectorAll(ALL)) {
        add(each);
    }
}

function changed(records) {
    let removed = false;

    for (const record of records) {
        if (record.type === "attributes") {
            if (record.attributeName === "class" && record.target.isConnected) {
                recheck(record.target);
            }

            continue;
        }

        removed ||= record.removedNodes.length > 0;

        for (const node of record.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE && node.isConnected) {
                if (node.matches(ALL)) {
                    add(node);
                }

                for (const each of node.querySelectorAll(ALL)) {
                    add(each);
                }
            }
        }
    }

    if (removed) {
        for (const [element] of moving) {
            if (!element.isConnected) {
                drop(element);
            }
        }
    }

    check();
}

/** Set each moving element's variables for `now`, only where they changed. */
function draw(now) {
    counts.beats += 1;

    for (const element of inView) {
        const { kind, born, index } = moving.get(element);
        const values = kind.set((now - born) / 1000, index);

        for (const name in values) {
            if (element.style.getPropertyValue(name) !== values[name]) {
                element.style.setProperty(name, values[name]);
                counts.writes += 1;
            }
        }
    }
}

const moves = () => inView.size > 0 && !reduced();

function count(now) {
    if (seconds.size > 0 && now - lastSecond >= SECOND_MS - BEAT_MS / 2) {
        lastSecond = now;

        for (const each of [...seconds]) {
            each();
        }
    }
}

/**
 * A beat while something moves, on a steady grid of 1/30 s from when the moving began: each timer aims at the next
 * point, so the beats do not drift as an interval's would, and each draws at the time it runs, so a late one shows where
 * things are by then. After a stall (a busy page), the grid starts again from now rather than catching up. No frame is
 * asked for: the style a beat sets is drawn in the display's next frame (two frames on at 60 Hz, four at 120 Hz).
 */
function beat() {
    const now = performance.now();

    if (now - next > BEAT_MS) {
        next = now;
    }

    draw(now);
    count(now);
    next += BEAT_MS;
    timer = setTimeout(beat, Math.max(0, next - performance.now()));
}

/** A second while only times count. */
function second() {
    count(performance.now());
    timer = setTimeout(second, SECOND_MS);
}

function stop() {
    clearTimeout(timer);
    timer = 0;
    period = 0;
}

/** Beat as fast as what is on the page needs: 30 a second while something moves, once a second while only times count. */
function check() {
    if (reduced()) {
        for (const [element] of moving) {
            clear(element);
        }
    }

    const wanted = !shown() ? 0 : moves() ? BEAT_MS : seconds.size > 0 ? SECOND_MS : 0;

    if (wanted === period) {
        return;
    }

    stop();

    if (wanted === 0) {
        return;
    }

    period = wanted;

    if (wanted === BEAT_MS) {
        next = performance.now();
        beat();
    } else {
        timer = setTimeout(second, SECOND_MS);
    }
}

/**
 * Call `callback` once a second while the page shows, on the app's clock, and once more as soon as it shows again (a
 * time counted while it was hidden). Answers the function that stops it: a component's effect returns it.
 */
export function everySecond(callback) {
    if (seconds.size === 0) {
        lastSecond = performance.now();
    }

    seconds.add(callback);
    check();

    return () => {
        seconds.delete(callback);
        check();
    };
}

function shownOrHidden() {
    if (shown()) {
        lastSecond = performance.now();

        for (const each of [...seconds]) {
            each();
        }
    }

    check();
}

/**
 * Another kind of mover (PP-706: what a drop-in moves, `pocket.tick`): `{ name, selector, variables, set }`, as
 * `MOVING`'s, with the variables it sets, so they go under reduced motion. Its elements move on this clock as the app's
 * do: only in view, on a page that shows, not with reduced motion. Answers the function that takes it away again (its
 * elements stand still, their variables gone).
 */
export function addMoving(kind) {
    MOVING.push(kind);
    ALL = MOVING.map((each) => each.selector).join(", ");

    for (const name of kind.variables) {
        if (!VARIABLES.includes(name)) {
            VARIABLES.push(name);
        }
    }

    if (observer !== undefined) {
        for (const each of document.querySelectorAll(kind.selector)) {
            add(each);
        }

        check();
    }

    return () => {
        const at = MOVING.indexOf(kind);

        if (at < 0) {
            return;
        }

        MOVING.splice(at, 1);
        ALL = MOVING.map((each) => each.selector).join(", ");

        for (const [element, known] of moving) {
            if (known.kind === kind) {
                drop(element);

                for (const name of kind.variables) {
                    element.style.removeProperty(name);
                }
            }
        }

        check();
    };
}

/** Start the clock: it runs whenever something moves or counts on a page that shows, and stops by itself otherwise. */
export function startTicker() {
    if (observer !== undefined) {
        return;
    }

    seen = new IntersectionObserver(viewed);
    observer = new MutationObserver(changed);
    observer.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "data-motion"] });
    document.addEventListener("visibilitychange", shownOrHidden);
    reduceQuery.addEventListener("change", check);

    for (const each of document.querySelectorAll(ALL)) {
        add(each);
    }

    check();
    // Read-only, for tests and for looking at the app from Pi's browser: how fast it beats and what moves.
    window.piTicker = () => ({
        rate: period === 0 ? 0 : Math.round(1000 / period),
        moving: [...moving.values()].map((each) => each.kind.name),
        inView: [...inView].map((each) => moving.get(each).kind.name),
        ...counts,
    });
}
