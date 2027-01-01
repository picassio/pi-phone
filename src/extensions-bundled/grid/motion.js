// What moves on the Grid, on the app's one clock (PP-701; `web/tick.js`, PP-363, PP-610): never a looping CSS animation,
// which keeps the WebView drawing at the display's rate. Each mover is a kind for the ticker: the elements it moves
// (`selector`), the variables it sets on them (`variables`), and their values at `seconds` since each appeared (`set`);
// style.css draws them, and without the variables (reduced motion, out of view, a hidden page) everything stands still.
// Pure, so a test reads the values (`test/grid.test.ts`).
//
// The motions are Kurowire's (`kuro.module.css`, MIT, (c) 2026 Aleksandr Pasevin; third_party/kurowire), with its calm
// default (0.8.0: "an uplink with work on it only moves, slowly, and nothing glows or breathes"): only what has work moves.
// Kuro reads along a line while it works, blinks now and then while it waits for another agent, and hops while it calls
// for you; a ready or sleeping face stands still, so a grid at rest keeps the clock quiet.
//
// Ported from Kurowire ef20b2c (PP-738): a line's flow and its light's breath (`links/links.module.css` `.flow`, `.glow`,
// at its Neon theme's pace, `themes/neon.ts`), and a running pill's ring (`glance/glance.module.css` `.spinner`): their
// keyframes as values at a time, on this clock.

const round = (value) => String(Math.round(value * 1000) / 1000);
const phase = (seconds, period) => (((seconds % period) + period) % period) / period;
const easeInOut = (x) => (x < 0.5 ? 2 * x * x : 1 - (-2 * x + 2) ** 2 / 2);

/** Between two keyframes, eased: `stops` are `[at, value]`, `at` from 0 to 1, the first at 0 and the last at 1. */
function between(stops, at) {
    for (let index = 1; index < stops.length; index++) {
        const [from, a] = stops[index - 1];
        const [to, b] = stops[index];

        if (at <= to) {
            return a + (b - a) * easeInOut(to === from ? 1 : (at - from) / (to - from));
        }
    }

    return stops.at(-1)[1];
}

/** It reads along a line and is back at the next: the eyes from 4% left to 5% right in 78% of 2.6 s, then back. */
export const reads = (seconds) => ({ "--grid-eyes-x": round(between([[0, -4], [0.78, 5], [1, -4]], phase(seconds, 2.6))) });

/** It blinks: shut for a moment at 97.5% of each 6 s, each face in its own time (`index`: its place, for the offset). */
export function blinks(seconds, index = 0) {
    const at = phase(seconds + index * 1.7, 6);

    return { "--grid-eyes-y": at < 0.95 ? "1" : round(between([[0.95, 1], [0.975, 0.1], [1, 1]], at)) };
}

/** It hops until somebody comes: up 14% at 12% of 2.4 s, up 8% at 36%, still from 48% on. */
export const hops = (seconds) => ({ "--grid-hop": round(between([[0, 0], [0.12, -14], [0.24, 0], [0.36, -8], [0.48, 0], [1, 0]], phase(seconds, 2.4))) });

/**
 * A line with work on it (PP-738, Kurowire's `.flow`, `links/links.module.css`, at its Neon theme's pace `900ms steps(18)`,
 * `themes/neon.ts`): its dashes (10 and 14, scaled with the line) go one period of 24 in 0.9 s, in 18 steps.
 */
export const FLOW_SECONDS = 0.9;
export const FLOW_STEPS = 18;
export const flows = (seconds) => ({ "--grid-flow": round((Math.floor(phase(seconds, FLOW_SECONDS) * FLOW_STEPS) / FLOW_STEPS) * 24) });

/** Its light breathes (Kurowire's `glow` keyframes, `1.8s steps(9)`: 0.25 up to 1 and back, each way in 9 steps). */
export const breathes = (seconds) => {
    const at = phase(seconds, 1.8) * 2;
    const step = (x) => Math.floor(x * 9) / 9;

    return { "--grid-breath": round(at < 1 ? 0.25 + 0.75 * step(at) : 1 - 0.75 * step(at - 1)) };
};

/** The ring of a pill that runs turns once in 0.9 s (Kurowire's `.spinner`, `glance/glance.module.css`). */
export const turns = (seconds) => ({ "--grid-turn": round(phase(seconds, 0.9)) });

/** The kinds the Grid gives the ticker. */
export const MOVERS = [
    { name: "grid-reads", selector: ".grid-kuro.mood-works > .grid-kuro-eyes", variables: ["--grid-eyes-x"], set: reads },
    { name: "grid-blinks", selector: ".grid-kuro.mood-waits > .grid-kuro-eyes", variables: ["--grid-eyes-y"], set: blinks },
    // Not the face of "N for you" (PP-741): it stands there as long as anything waits, and the clock stays quiet.
    { name: "grid-hops", selector: ".grid-kuro.mood-calls:not([data-still])", variables: ["--grid-hop"], set: hops },
    { name: "grid-flows", selector: ".grid-line-flow", variables: ["--grid-flow"], set: flows },
    { name: "grid-breathes", selector: ".grid-line-glow.live", variables: ["--grid-breath"], set: breathes },
    // And the ring of a sector at work, in the list of sectors (PP-724).
    { name: "grid-turns", selector: ".grid-pill[data-look='running'] > .grid-spinner, .grid-rail-ring", variables: ["--grid-turn"], set: turns },
];
