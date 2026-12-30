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
 * - `{ kind: "hold", at }` a finger held still on the empty grid (view pixels), which then does nothing more;
 * - in a card's conversation (`scroll`, PP-712), a finger that moves up or down scrolls it: `{ kind: "scroll", card, dy }`,
 *   then `{ kind: "fling", card, v }` as it lets go (pixels a millisecond); one that moves sideways pans;
 * - from a card's dot (`port`, PP-712), a drag draws a line: `{ kind: "link", card, side, x, y }` as it moves, then
 *   `{ kind: "linked", card, side, x, y }` where it is let go, or `{ kind: "unlink", card }` when a second finger comes;
 *   a tap on a dot is `{ kind: "tap", card, port }`.
 * - while cards are picked (`box`, PP-719), one pointer that moves from the empty grid draws a box: `{ kind: "box", x0, y0,
 *   x, y }` as it moves, then `{ kind: "boxed", x0, y0, x, y }` where it is let go, or `{ kind: "unbox" }` when a second
 *   finger comes (it pinches) or the browser takes it away.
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
        down({ id, x, y, t, card = null, mouse = false, scroll = false, port = null, box = false }) {
            const out = [];

            pointers.set(id, { x, y });

            if (pointers.size === 1) {
                press = { id, x0: x, y0: y, x, y, t0: t, t, card, mouse, scroll, port, box: box && card === null, v: 0 };
                mode = "pressing";

                return out;
            }

            // A second finger: whatever the first did, it is a pinch now. A card held goes back where it was; a line
            // being drawn goes.
            if (mode === "dragging" && press !== null) {
                out.push({ kind: "unlift", card: press.card });
            }

            if (mode === "linking" && press !== null) {
                out.push({ kind: "unlink", card: press.card });
            }

            if (mode === "boxing") {
                out.push({ kind: "unbox" });
            }

            press = null;

            if (pointers.size === 2) {
                startPinch();
            }

            return out;
        },

        move({ id, x, y, t = 0 }) {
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

                // From the empty grid while cards are picked: a box around those to pick.
                if (press.box) {
                    mode = "boxing";

                    return [{ kind: "box", x0: press.x0, y0: press.y0, x, y }];
                }

                // From a card's dot: a line.
                if (press.port !== null) {
                    mode = "linking";

                    return [{ kind: "link", card: press.card, side: press.port, x, y }];
                }

                // In a conversation, a finger up or down scrolls it.
                if (press.scroll && !press.mouse && Math.abs(y - press.y0) >= Math.abs(x - press.x0)) {
                    mode = "scrolling";
                    press.t = t;

                    return [{ kind: "scroll", card: press.card, dy: y - press.y0 }];
                }

                // A mouse drags a card at once; a finger that moves before it held long enough pans instead.
                if (press.mouse && press.card !== null && !press.scroll) {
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

            if (mode === "scrolling") {
                // How fast it goes, smoothed over the last moves: a fling goes on at that pace as it lets go.
                const ms = Math.max(1, t - press.t);

                press.v = press.v * 0.4 + (dy / ms) * 0.6;
                press.t = t;

                return [{ kind: "scroll", card: press.card, dy }];
            }

            if (mode === "linking") {
                return [{ kind: "link", card: press.card, side: press.port, x, y }];
            }

            if (mode === "boxing") {
                return [{ kind: "box", x0: press.x0, y0: press.y0, x, y }];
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

                    press = { id: rest, x0: at.x, y0: at.y, x: at.x, y: at.y, t0: -Infinity, t: 0, card: null, mouse: false, scroll: false, port: null, v: 0 };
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

            const was = { mode, card: press.card, port: press.port, v: press.v, x: press.x, y: press.y, x0: press.x0, y0: press.y0 };

            mode = "idle";
            press = null;

            if (was.mode === "pressing") {
                return [was.port === null ? { kind: "tap", card: was.card } : { kind: "tap", card: was.card, port: was.port }];
            }

            if (was.mode === "scrolling") {
                return [{ kind: "fling", card: was.card, v: was.v }];
            }

            if (was.mode === "linking") {
                return [{ kind: "linked", card: was.card, side: was.port, x: was.x, y: was.y }];
            }

            if (was.mode === "boxing") {
                return [{ kind: "boxed", x0: was.x0, y0: was.y0, x: was.x, y: was.y }];
            }

            return was.mode === "dragging" ? [{ kind: "drop", card: was.card }] : [];
        },

        /** A pointer the browser took away (a system gesture, a scroll): what it did ends, a held card goes back. */
        cancel({ id }) {
            if (!pointers.has(id)) {
                return [];
            }

            pointers.delete(id);

            const out =
                mode === "dragging" && press?.id === id
                    ? [{ kind: "unlift", card: press.card }]
                    : mode === "linking" && press?.id === id
                      ? [{ kind: "unlink", card: press.card }]
                      : mode === "boxing" && press?.id === id
                        ? [{ kind: "unbox" }]
                        : [];

            if (pointers.size === 0) {
                mode = "idle";
                press = null;
                pinch = null;
            } else if (pointers.size === 1 && mode === "pinch") {
                const [rest, at] = [...pointers.entries()][0];

                press = { id: rest, x0: at.x, y0: at.y, x: at.x, y: at.y, t0: -Infinity, t: 0, card: null, mouse: false, scroll: false, port: null, v: 0 };
                mode = "panning";
                pinch = null;
            }

            return out;
        },

        /** When a finger held on a card lifts it, or one held on the empty grid holds, or null. */
        due() {
            // A finger in a conversation or on a dot holds nothing: there it scrolls, or draws a line; nor one that would draw a box.
            return mode === "pressing" && press !== null && !press.mouse && !press.scroll && press.port === null && !press.box ? press.t0 + longPressMs : null;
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
