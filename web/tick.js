// The app's one clock (PP-363), for what shows life and for times that count up. A looping CSS animation keeps the
// WebView drawing at the display's rate (on a phone, 120 Hz at a high DPI), which heated the phone while the app was on
// screen; so nothing loops. This clock beats twice a second:
// - each beat steps `data-tick` on <html> through 0, 1, 2, 3, and style.css draws each state from it: pulses and carets
//   dim on odd steps, spinners take the four positions in turn. Only while something on the page ticks (`TICKING`) and
//   motion is not reduced; otherwise data-tick is gone and everything stays as drawn at step 0.
// - every other beat calls the components that count seconds (`everySecond`), so their times change in the same frame
//   as a step, not in frames of their own.
// It stops while the page is hidden, and while nothing ticks and nothing counts.

const BEAT_MS = 500;

/** What style.css steps with data-tick: while one of these is on the page, the ticker steps. */
export const TICKING = [
    ".boot-mark",
    ".spinner",
    ".state-mark.working",
    ".live-dot",
    ".pulse",
    ".sa-dot.working",
    ".agents-dot.working",
    ".session-working",
    ".session-placeholder",
    ".status-work",
    ".pb-spin",
    ".board-cell.working",
    ".pip-mark.working",
    ".pip-bubble.busy",
    ".rail-pip.lit",
    ".ci-dot",
    ".better-cell.now",
    ".better-dot",
    ".md.streaming",
    ".live-thought-text.streaming",
    ".assist-caret",
    ".assist-big.listening",
    ".mic-button.listening",
    ".browser-progress.on",
    ".typing-dots",
    ".avatar.typing",
].join(", ");

const root = document.documentElement;
const reduceQuery = matchMedia("(prefers-reduced-motion: reduce)");
/** What counts seconds: called once a second while the page shows. */
const seconds = new Set();
let timer = 0;
let beat = 0;
let observer;

/** Reduced motion as theme.js puts it on the page (data-motion), or the system's before it has. */
const reduced = () => (root.dataset.motion === undefined ? reduceQuery.matches : root.dataset.motion === "reduced");

const shown = () => document.visibilityState === "visible";

const stepping = () => shown() && !reduced() && document.querySelector(TICKING) !== null;

/** While stopped, any new element or class may be one that ticks; while running, each beat looks again. */
function watch() {
    observer?.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ["class", "data-motion"] });
}

function stop() {
    clearInterval(timer);
    timer = 0;
    delete root.dataset.tick;
    watch();
}

function next() {
    const steps = stepping();

    if (!shown() || (!steps && seconds.size === 0)) {
        stop();

        return;
    }

    beat = (beat + 1) % 4;

    if (steps) {
        root.dataset.tick = String(beat);
    } else {
        delete root.dataset.tick;
    }

    if (beat % 2 === 0) {
        for (const each of [...seconds]) {
            each();
        }
    }
}

function check() {
    if (timer !== 0 || !shown()) {
        return;
    }

    const steps = stepping();

    if (!steps && seconds.size === 0) {
        return;
    }

    observer?.disconnect();
    beat = 0;

    if (steps) {
        root.dataset.tick = "0";
    }

    timer = setInterval(next, BEAT_MS);
}

/**
 * Call `callback` once a second while the page shows, on the app's clock, and once more as soon as it shows again (a
 * time counted while it was hidden). Answers the function that stops it: a component's effect returns it.
 */
export function everySecond(callback) {
    seconds.add(callback);
    check();

    return () => seconds.delete(callback);
}

function shownOrHidden() {
    if (!shown()) {
        if (timer !== 0) {
            stop();
        }

        return;
    }

    for (const each of [...seconds]) {
        each();
    }

    check();
}

/** Start the clock: it runs whenever something ticks or counts on a page that shows, and stops by itself otherwise. */
export function startTicker() {
    if (observer !== undefined) {
        return;
    }

    observer = new MutationObserver(check);
    document.addEventListener("visibilitychange", shownOrHidden);
    reduceQuery.addEventListener?.("change", check);
    watch();
    check();
}
