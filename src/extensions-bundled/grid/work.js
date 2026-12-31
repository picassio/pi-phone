// The Grid page's work counters (PP-715, after Chord's cost guards): how often it draws itself, works out its cards'
// faces and boxes, looks for the cards in sight, and draws a card or a conversation's item. Always on (a number added in
// a map); tests read them to assert the work of one change or one frame, which does not depend on the machine as frame
// times do. `window.piGridWork()` reads them (as `window.piTicker()` reads the app's clock): read only.

const counts = new Map();

/** Count `n` of a piece of work: `page`, `model`, `face`, `box`, `cull`, `cull.cards`, `card`, `talk`, `talk.item`, `markdown`, `glide` (PP-705); the lines' `route`, `route.search`, `route.kept`, `route.straight` (PP-736, `routing.js`). */
export function countWork(name, n = 1) {
    counts.set(name, (counts.get(name) ?? 0) + n);
}

/** The counts since the page loaded, by name. */
export function workCounts() {
    return Object.fromEntries(counts);
}

globalThis.piGridWork = workCounts;
