// The Grid page's work counters (PP-715, after Chord's cost guards): how often it draws itself, works out its cards'
// faces and boxes, looks for the cards in sight, and draws a card or a conversation's item. Always on (a number added in
// a map); tests read them to assert the work of one change or one frame, which does not depend on the machine as frame
// times do. `window.piGridWork()` reads them (as `window.piTicker()` reads the app's clock): read only.

const counts = new Map();

/**
 * Count `n` of a piece of work: `page`, `model`, `face`, `box`, `cull`, `cull.cards`, `card`, `talk`, `talk.item`, `markdown`,
 * `glide` (PP-705); the lines' `route`, `route.search`, `route.kept`, `route.straight` (PP-736, `routing.js`); what is on
 * the cards (PP-739, `sight.js`): `sight` (a look where they are), `sight.cards` (the cards it looked at), `sight.fill` (a
 * card's look changed), and `card.plain` (a card drawn with nothing on it, its colour alone; `card` is one with); a card
 * open over the whole screen on a phone (PP-740, `inside.js`): `inside` (its layer drawn), `inside.page` (a page drawn),
 * `inside.swipe` (a swipe came to rest on another page); a box of the grid's drawn (PP-741, `sheet.js`): `sheet`.
 */
export function countWork(name, n = 1) {
    counts.set(name, (counts.get(name) ?? 0) + n);
}

/** The counts since the page loaded, by name. */
export function workCounts() {
    return Object.fromEntries(counts);
}

globalThis.piGridWork = workCounts;
