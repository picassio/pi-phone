// Work counters (PP-727, after Chord's cost guards, its design §30; PP-715 began them for the Grid): how often a piece of
// work is done that grows with what people have open. One module for the server (`src/server/work.ts` names what it
// counts and imports this) and the web app (`window.piWork()` reads it in a page): reads, encodes, sends and renders of
// each hop of the session list, peeks, Running now, the Markdown export and the search index. Always on (a number added
// in a map), never shown to people: tests assert the counts of a typical change (one session's change draws one row and
// is made JSON once), which do not depend on the machine as times do. The Grid, a drop-in that takes the app's things
// only through `pocket`, keeps its own map of the same shape (`grid/work.js`, `window.piGridWork()`).

const counts = new Map();

/** Count `n` of a piece of work, by its name (`list.row`, `encode:sessions`, …). */
export function countWork(name, n = 1) {
    counts.set(name, (counts.get(name) ?? 0) + n);
}

/** The counts since the last `resetWork` (or the start), by name: work never done is left out. */
export function workCounts() {
    return Object.fromEntries(counts);
}

/** Start counting again from nothing. */
export function resetWork() {
    counts.clear();
}

if (typeof window !== "undefined") {
    // Read only, as `window.piTicker()` and `window.piGridWork()`: a test reads it, nothing in the app does.
    window.piWork = workCounts;
}
