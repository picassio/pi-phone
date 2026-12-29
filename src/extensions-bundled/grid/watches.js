// Who has a Grid page open now (PP-711): the server hears each person's sessions change only while one of their tabs
// shows the Grid. Each listener costs every beat of the session list a reading of all of it (`SessionFeed.changed`),
// so they must not outlive the page: a page watches as it opens, says so again every `PING_MS` while it is open, and
// unwatches as it closes; a tab that went without a word (closed, killed, asleep) is let go after `LEASE_MS`. The last
// tab of a person to go stops their listeners. Pure but for the timers it is given, so a test drives it
// (`test/grid.test.ts`).

/** How often an open page says it still watches, and how long the server waits for it before it lets the tab go. */
export const PING_MS = 30_000;
export const LEASE_MS = 90_000;

/**
 * `listen(person)` starts a person's listeners and answers the functions that stop them. `timers`: `set(run, ms)` and
 * `clear(handle)`, the platform's by default.
 */
export function createWatches(listen, timers = { set: (run, ms) => setTimeout(run, ms), clear: (handle) => clearTimeout(handle) }) {
    /** By person: their listeners' stops, and each tab's lease timer. */
    const people = new Map();

    const stop = (person) => {
        const watching = people.get(person);

        if (watching === undefined) {
            return;
        }

        people.delete(person);

        for (const handle of watching.tabs.values()) {
            timers.clear(handle);
        }

        for (const each of watching.stops) {
            each();
        }
    };
    const unwatch = (person, tab) => {
        const watching = people.get(person);

        if (watching === undefined || !watching.tabs.has(tab)) {
            return;
        }

        timers.clear(watching.tabs.get(tab));
        watching.tabs.delete(tab);

        if (watching.tabs.size === 0) {
            stop(person);
        }
    };

    return {
        /**
         * A tab of `person` shows the Grid (or still does): it is kept for `LEASE_MS` more. Answers whether the tab was
         * let go before (`fresh`): what changed meanwhile it may not have heard, so it reads its view again.
         */
        watch(person, tab) {
            let watching = people.get(person);
            const fresh = watching?.tabs.has(tab) !== true;

            if (watching === undefined) {
                watching = { stops: listen(person), tabs: new Map() };
                people.set(person, watching);
            }

            const was = watching.tabs.get(tab);

            if (was !== undefined) {
                timers.clear(was);
            }

            watching.tabs.set(tab, timers.set(() => unwatch(person, tab), LEASE_MS));

            return { fresh };
        },
        unwatch,
        /** Whether anyone of `person`'s tabs watches. */
        watching: (person) => people.has(person),
        /** Everything stops (the drop-in goes). */
        close() {
            for (const person of [...people.keys()]) {
                stop(person);
            }
        },
    };
}
