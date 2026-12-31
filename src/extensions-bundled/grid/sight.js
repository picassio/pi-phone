// What each card has on it (PP-739), ported from Kurowire ef20b2c `stores/sight.ts` (MIT, (c) 2026 Aleksandr Pasevin;
// third_party/kurowire): by how large it is on the screen, and whether it is in sight. A card with nothing on it is one
// element in the colour of its state, so hundreds cost little more than a picture of them. It goes by where the cards
// stand, which the page knows (`geometry.js` `boxesIn`): the browser is not asked. It is decided as the view rests, or
// while it goes slowly, so nothing comes or goes under way; then the cards are filled from the middle outwards, as many in
// a frame as fit into it. Each card hears of its own look alone (`listen`), so a change draws only the cards it changes.
import { FAR } from "./geometry.js";
import { countWork } from "./work.js";

/**
 * How wide and high a card is on the screen, in pixels, from which on it says who it is far out (Kurowire's `NAMED`,
 * `NAME_HIGH`): its face, how it does and its name; smaller, it is its colour alone.
 */
const NAMED = 46;
const NAME_HIGH = 22;
/** How far around the view, in pixels of the screen, a card counts as in sight (Kurowire's `SOON`). */
export const SOON = 240;
/** Slower than this, in pixels of the screen a millisecond, what comes in sight is filled while the view moves (`SLOW`). */
export const SLOW = 0.45;

/**
 * What a card has on it: `near` all of it (the page shows the conversation, the compact card or the glance by the zoom),
 * `name` its face, state and name from afar, `mark` nothing but its colour, `bare` nothing, being out of sight.
 */
export function levelAt({ w, h }, zoom) {
    if (zoom >= FAR) {
        return "near";
    }

    return w * zoom >= NAMED && h * zoom >= NAME_HIGH ? "name" : "mark";
}

/**
 * What it takes to fill a card or to clear it, and how much of that goes into one frame (Kurowire's `COSTS`, `A_PICTURE`):
 * the browser styles the page anew for whatever comes or goes. Where a frame takes long all goes into one, once the view
 * rests; on its way only a little.
 */
const COSTS = { near: 4, name: 0.5, mark: 0.2, bare: 0.2 };
const A_FRAME = 8;
const A_FRAME_UNDER_WAY = 2;
/** So long a frame takes in which cards are filled, in milliseconds, where that is dear: two of them were missed. */
const DEAR = 45;

export class Sight {
    #looks = new Map();
    #listeners = new Map();
    /** The cards that keep all on them wherever one looks: the one written in, the one carried. */
    #kept = new Set();
    /** What is to change, the nearest to the middle first. */
    #line = [];
    #frame = 0;
    #dear = false;
    #moving = () => false;
    #slow = () => false;

    /**
     * A new page, before its cards are drawn: nothing on any card yet. `moving`: whether the view moves; `slow`: whether it
     * moves slowly. Each card stops listening itself as it goes.
     */
    reset({ moving, slow }) {
        this.stop();
        this.#looks.clear();
        this.#kept = new Set();
        this.#line = [];
        this.#dear = false;
        this.#moving = moving;
        this.#slow = slow;
    }

    /** What card `id` has on it now. */
    of(id) {
        return this.#kept.has(id) ? "near" : (this.#looks.get(id) ?? "bare");
    }

    /** Whether the view rests and every card has what it is to have (nothing waits to be filled or cleared). */
    settled() {
        return !this.#moving() && this.#line.length === 0;
    }

    /** Hear when card `id`'s look changes; answers how to stop. */
    listen(id, run) {
        const set = this.#listeners.get(id) ?? new Set();

        set.add(run);
        this.#listeners.set(id, set);

        return () => {
            set.delete(run);

            if (set.size === 0 && this.#listeners.get(id) === set) {
                this.#listeners.delete(id);
            }
        };
    }

    /** The cards that keep all on them (`ids`): told at once, as one writes in one or carries it. */
    keep(ids) {
        const next = new Set(ids);

        if (next.size === this.#kept.size && [...next].every((id) => this.#kept.has(id))) {
            return;
        }

        const was = this.#kept;

        this.#kept = next;

        for (const id of new Set([...was, ...next])) {
            if (was.has(id) !== next.has(id)) {
                this.#tell(id);
            }
        }
    }

    /**
     * Each card is to get `want`'s look (id → { look, away, inView }: `away` how far from the view's middle); every other
     * card that has something on it, nothing.
     */
    look(want) {
        const line = [];

        for (const [id, { look, away, inView }] of want) {
            if ((this.#looks.get(id) ?? "bare") !== look) {
                line.push({ id, look, away, inView });
            }
        }

        for (const id of this.#looks.keys()) {
            if (!want.has(id)) {
                line.push({ id, look: "bare", away: Infinity, inView: false });
            }
        }

        this.#line = line.sort((a, b) => a.away - b.away);

        if (this.#frame === 0 && this.#line.length > 0) {
            this.#frame = requestAnimationFrame(this.#step);
        }
    }

    stop() {
        cancelAnimationFrame(this.#frame);
        this.#frame = 0;
    }

    #tell(id) {
        for (const run of this.#listeners.get(id) ?? []) {
            run();
        }
    }

    #step = (now) => {
        this.#frame = 0;

        // It is looked again once the view rests, or goes slowly.
        if (this.#moving() && !this.#slow()) {
            this.#line = [];

            return;
        }

        const most = this.#dear ? Infinity : this.#moving() ? A_FRAME_UNDER_WAY : A_FRAME;
        let cost = 0;
        let many = 0;

        for (const { id, look } of this.#line) {
            cost += Math.max(COSTS[this.#looks.get(id) ?? "bare"], COSTS[look]);

            if (many > 0 && cost > most) {
                break;
            }

            look === "bare" ? this.#looks.delete(id) : this.#looks.set(id, look);
            many += 1;
        }

        const told = this.#line.slice(0, many);

        this.#line = this.#line.slice(many);
        countWork("sight.fill", many);

        for (const { id } of told) {
            if (!this.#kept.has(id)) {
                this.#tell(id);
            }
        }

        if (many > 0) {
            // The next frame comes when this one is done. Many at once take long anywhere: that tells nothing.
            requestAnimationFrame((then) => {
                const long = then - now > DEAR;

                if (!long || cost <= A_FRAME) {
                    this.#dear = long;
                }
            });
        }

        if (this.#line.length > 0) {
            this.#frame = requestAnimationFrame(this.#step);
        }
    };
}

/** The page's: one Grid page at a time (`page.js` resets it as it comes). */
export const sight = new Sight();

/** Whether the cards hold what they show, for tests (as `window.piGridWork()` reads the counters): read only. */
globalThis.piGridSight = () => ({ settled: sight.settled() });
