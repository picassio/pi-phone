// What a press on the Grid goes on to be (PP-701), after Kurowire's `grid/gestures.ts` (MIT, (c) 2026 Aleksandr
// Pasevin; third_party/kurowire), for fingers as well as a mouse. Pure: it takes pointers going down, moving and coming
// up, with the time, and answers what they do, so a test drives it without a browser (`test/grid-gestures.test.ts`).
//
// One finger pans; two pinch to zoom about their middle and pan as it moves; a finger held still on a card for a moment
// lifts it, and then drags it; held still on the empty grid, it asks what to make there (PP-702); a short press without
// a move taps (a card opens). A mouse pans from the background and drags a card at once, as on a desktop.

/** How far a press moves, in view pixels, before it is a drag and not a tap. */
export const SLOP = 8;
/** How long a finger stays still on a card before it lifts it. */
export const LONG_PRESS_MS = 420;

/**
 * A tracker of the pointers on the grid. Each of `down`, `move`, `up`, `cancel` and `tick` answers a list of what
 * happens:
 * - `{ kind: "pan", dx, dy }` the view moves by so many pixels;
 * - `{ kind: "zoom", factor, at }` the view zooms about `at` (view pixels);
 * - `{ kind: "lift", card }` a card is taken up; `{ kind: "drag", card, dx, dy }` it moves (view pixels since the lift);
 *   `{ kind: "drop", card }` it is let go where it is; `{ kind: "unlift", card }` it goes back (a second finger came);
 * - `{ kind: "tap", card }` a press without a move (`card` null on the background);
 * - `{ kind: "hold", at }` a finger held still on the empty grid (view pixels), which then does nothing more.
 * `due()` says when a held finger would lift its card or hold (a time, or null), for a timer to call `tick` then.
 */
export function createGestures({ slop = SLOP, longPressMs = LONG_PRESS_MS } = {}) {
    /** The pointers down, by id: where each went down, where it is, on which card, and as what. */
    const pointers = new Map();
    /** What the one pointer does: pressing (not moved yet), panning, or dragging a card. Pinching with two. */
    let mode = "idle";
    let press = null;
    let pinch = null;

    const middle = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const apart = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const two = () => [...pointers.values()].slice(0, 2);

    function startPinch() {
        const [a, b] = two();

        pinch = { mid: middle(a, b), dist: Math.max(1, apart(a, b)) };
        mode = "pinch";
    }

    return {
        down({ id, x, y, t, card = null, mouse = false }) {
            const out = [];

            pointers.set(id, { x, y });

            if (pointers.size === 1) {
                press = { id, x0: x, y0: y, x, y, t0: t, card, mouse };
                mode = "pressing";

                return out;
            }

            // A second finger: whatever the first did, it is a pinch now. A card held goes back where it was.
            if (mode === "dragging" && press !== null) {
                out.push({ kind: "unlift", card: press.card });
            }

            press = null;

            if (pointers.size === 2) {
                startPinch();
            }

            return out;
        },

        move({ id, x, y }) {
            const pointer = pointers.get(id);

            if (pointer === undefined) {
                return [];
            }

            pointer.x = x;
            pointer.y = y;

            if (mode === "pinch") {
                if (pointers.size < 2) {
                    return [];
                }

                const [a, b] = two();
                const mid = middle(a, b);
                const dist = Math.max(1, apart(a, b));
                const out = [];

                if (mid.x !== pinch.mid.x || mid.y !== pinch.mid.y) {
                    out.push({ kind: "pan", dx: mid.x - pinch.mid.x, dy: mid.y - pinch.mid.y });
                }

                if (dist !== pinch.dist) {
                    out.push({ kind: "zoom", factor: dist / pinch.dist, at: mid });
                }

                pinch = { mid, dist };

                return out;
            }

            if (press === null || press.id !== id) {
                return [];
            }

            const [dx, dy] = [x - press.x, y - press.y];

            press.x = x;
            press.y = y;

            if (mode === "pressing") {
                if (Math.hypot(x - press.x0, y - press.y0) < slop) {
                    return [];
                }

                // A mouse drags a card at once; a finger that moves before it held long enough pans instead.
                if (press.mouse && press.card !== null) {
                    mode = "dragging";

                    return [
                        { kind: "lift", card: press.card },
                        { kind: "drag", card: press.card, dx: x - press.x0, dy: y - press.y0 },
                    ];
                }

                mode = "panning";

                return [{ kind: "pan", dx: x - press.x0, dy: y - press.y0 }];
            }

            if (mode === "panning") {
                return [{ kind: "pan", dx, dy }];
            }

            if (mode === "dragging") {
                return [{ kind: "drag", card: press.card, dx: x - press.x0, dy: y - press.y0 }];
            }

            return [];
        },

        up({ id }) {
            if (!pointers.has(id)) {
                return [];
            }

            pointers.delete(id);

            if (mode === "pinch") {
                if (pointers.size === 1) {
                    // The finger left goes on panning from where it is, and never taps.
                    const [rest, at] = [...pointers.entries()][0];

                    press = { id: rest, x0: at.x, y0: at.y, x: at.x, y: at.y, t0: -Infinity, card: null, mouse: false };
                    mode = "panning";
                    pinch = null;
                } else if (pointers.size >= 2) {
                    startPinch();
                }

                return [];
            }

            if (press === null || press.id !== id) {
                return [];
            }

            const was = { mode, card: press.card };

            mode = "idle";
            press = null;

            if (was.mode === "pressing") {
                return [{ kind: "tap", card: was.card }];
            }

            return was.mode === "dragging" ? [{ kind: "drop", card: was.card }] : [];
        },

        /** A pointer the browser took away (a system gesture, a scroll): what it did ends, a held card goes back. */
        cancel({ id }) {
            if (!pointers.has(id)) {
                return [];
            }

            pointers.delete(id);

            const out = mode === "dragging" && press?.id === id ? [{ kind: "unlift", card: press.card }] : [];

            if (pointers.size === 0) {
                mode = "idle";
                press = null;
                pinch = null;
            } else if (pointers.size === 1 && mode === "pinch") {
                const [rest, at] = [...pointers.entries()][0];

                press = { id: rest, x0: at.x, y0: at.y, x: at.x, y: at.y, t0: -Infinity, card: null, mouse: false };
                mode = "panning";
                pinch = null;
            }

            return out;
        },

        /** When a finger held on a card lifts it, or one held on the empty grid holds, or null. */
        due() {
            return mode === "pressing" && press !== null && !press.mouse ? press.t0 + longPressMs : null;
        },

        /** The time is `t`: a finger held still on a card long enough lifts it; on the empty grid, it holds. */
        tick(t) {
            const at = this.due();

            if (at === null || t < at) {
                return [];
            }

            if (press.card === null) {
                mode = "held";

                return [{ kind: "hold", at: { x: press.x, y: press.y } }];
            }

            mode = "dragging";
            press.x0 = press.x;
            press.y0 = press.y;

            return [{ kind: "lift", card: press.card }];
        },

        /** What it does now: idle, pressing, panning, dragging, or pinch. */
        get mode() {
            return mode;
        },
    };
}
