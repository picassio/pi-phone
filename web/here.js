// Who is here, smoothed (PP-732, Chord's design §19): the server says at once who holds a session (a tab's link that
// dropped is a departure at once), and a reload, a session switch or a phone that changes networks comes back as a new
// link a moment later. Shown as it comes, that blinks: a person gone and back, or one device fewer and again. So a
// departure, or fewer tabs or devices of someone, shows only once it lasted `DEPART_MS`; who comes, and every other
// change (away, typing), shows at once. Pure but for the timers it is given, so a test drives it (`test/here.test.ts`).

/** How long a departure must last before it shows. */
export const DEPART_MS = 3000;

const platform = { set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle), now: () => performance.now() };

/** Whether two rows of people show the same. */
const same = (a, b) => a.length === b.length && a.every((person, index) => JSON.stringify(person) === JSON.stringify(b[index]));

/**
 * `show(people, key)` gets the people of `key` to show, only when that changed. `update(key, people)`: the server's newest people of
 * `key` (a session); another key starts afresh, with nothing held from the one before. `close()` stops its timer.
 * `timers`: `set(run, ms)`, `clear(handle)` and `now()` in ms, the platform's by default.
 */
export function createHere(show, timers = platform) {
    let key;
    /** The newest people the server said, and what shows now. */
    let said = [];
    let shown = [];
    /** By person: when their departure (or their fewer tabs or devices) began. */
    const leaving = new Map();
    let timer;

    /** What shows: who is there now, and who went less than `DEPART_MS` ago, as they were, in the order they showed. */
    const work = () => {
        const byId = new Map(said.map((person) => [person.id, person]));
        const next = [];

        for (const was of shown) {
            const person = byId.get(was.id);

            if (person === undefined) {
                if (leaving.has(was.id)) {
                    next.push(was);
                }

                continue;
            }

            byId.delete(was.id);
            const fewer = person.tabs < was.tabs || person.devices < was.devices;

            next.push(fewer && leaving.has(was.id) ? { ...person, tabs: was.tabs, devices: was.devices } : person);
        }

        // Who came: at once, after those already shown.
        next.push(...byId.values());

        return next;
    };

    const arm = () => {
        if (timer !== undefined) {
            timers.clear(timer);
            timer = undefined;
        }

        if (leaving.size === 0) {
            return;
        }

        const first = Math.min(...leaving.values());

        timer = timers.set(() => {
            timer = undefined;
            const at = timers.now();

            for (const [id, since] of [...leaving]) {
                if (since + DEPART_MS <= at) {
                    leaving.delete(id);
                }
            }

            apply();
        }, Math.max(0, first + DEPART_MS - timers.now()));
    };

    const apply = () => {
        const next = work();

        arm();

        if (!same(next, shown)) {
            shown = next;
            show(shown, key);
        }
    };

    return {
        /** The server's newest people of `key`. */
        update(nextKey, people) {
            if (nextKey !== key) {
                key = nextKey;
                said = people;
                shown = people;
                leaving.clear();
                arm();
                show(shown, key);

                return;
            }

            said = people;
            const byId = new Map(people.map((person) => [person.id, person]));

            for (const was of shown) {
                const person = byId.get(was.id);
                const less = person === undefined || person.tabs < was.tabs || person.devices < was.devices;

                if (!less) {
                    leaving.delete(was.id);
                } else if (!leaving.has(was.id)) {
                    leaving.set(was.id, timers.now());
                }
            }

            apply();
        },
        /** What shows now. */
        shown: () => shown,
        close() {
            if (timer !== undefined) {
                timers.clear(timer);
                timer = undefined;
            }

            leaving.clear();
        },
    };
}
