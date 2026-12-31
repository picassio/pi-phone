/**
 * Presence from references (PP-732, after Chord's design §19): each tab's link to the server (its event stream, a
 * `Client`) holds references to what the tab shows: the session it is in (`session:<id>`), an app or extension page
 * (`page:<module>:<id>`), the subagents board (`board:subagents`). Who is on something is the set of its holders, one
 * row per person (`peopleOf`). A reference is added as the tab shows the thing and removed as it stops, or as its link
 * drops: a dropped link is a departure, at once and accurately; a phone that switches networks or a reload comes back
 * as a new link a moment later, and the app smooths that flicker where it shows people (`web/here.js`), never here.
 *
 * `follow(prefix, listen)` is what the Grid's lease was (PP-711, `grid/watches.js`): work that runs for a person only
 * while one of their tabs holds a reference under `prefix`, started at the first and stopped with the last, without
 * pings or leases. Feeds follow the same references (PP-728, `feeds.ts`): `feed:sessions`, `feed:running`.
 *
 * Pure: no timers, no I/O; the app tells it what changed (`PocketApp`), and a test drives it (`test/references.test.ts`).
 */
import type { User } from "./config.ts";
import { countWork } from "./work.ts";

/** A reference as tabs and modules name it. */
export const REFERENCE = /^(?:session|page|sheet|board|feed):[A-Za-z0-9_./:-]{1,160}$/;
/** The most page references one tab holds at once (a page, and the pages a module's page holds beside it). */
export const MAX_TAB_REFERENCES = 8;
/** The reference of a tab in a session. */
export const sessionRef = (id: number): string => `session:${id}`;
/** The reference of a tab that shows the subagents board. */
export const BOARD_REF = "board:subagents";
/** The prefix of the page references a tab says it shows (`PocketApp.setReferences`). */
export const PAGE_PREFIX = "page:";
/** The prefix of a module's sheet a tab shows (`sheet:<module>:<id>`, PP-728): not a page, so `follow` does not start for it. */
export const SHEET_PREFIX = "sheet:";

/** What holds references: one tab's link (`Client`), as presence reads it. */
export interface Holder {
    /** The tab's own id (`Client.id`). */
    readonly id: string;
    readonly user: Pick<User, "id" | "name" | "role">;
    /** False while the tab is hidden. */
    readonly visible?: boolean;
    /** The device the link comes from (`Client.device`): a signed-in device's id, or else its address and browser. */
    readonly device?: { readonly address: string; readonly agent: string; readonly id?: string };
}

/** One person on something: how many tabs and devices of theirs hold it, and whether all of them are hidden. */
export type HerePerson = { id: string; name: string; role: string; tabs: number; devices: number; away?: boolean };

/** The device a holder's link comes from, as presence counts devices: the same browser on one device is one. */
export function deviceOf(holder: Holder): string {
    const device = holder.device;

    if (device === undefined) {
        return `tab:${holder.id}`;
    }

    return device.id === undefined ? `at:${device.address}|${device.agent}` : `device:${device.id}`;
}

/** The people among `holders`: one row per person however many tabs and devices, in the order they came. */
export function peopleOf(holders: Iterable<Holder>): HerePerson[] {
    const people = new Map<string, { person: HerePerson; devices: Set<string>; visible: boolean }>();

    for (const holder of holders) {
        const row = people.get(holder.user.id);

        if (row === undefined) {
            people.set(holder.user.id, {
                person: { id: holder.user.id, name: holder.user.name, role: holder.user.role, tabs: 1, devices: 1 },
                devices: new Set([deviceOf(holder)]),
                visible: holder.visible !== false,
            });
        } else {
            row.person.tabs++;
            row.devices.add(deviceOf(holder));
            row.person.devices = row.devices.size;
            row.visible ||= holder.visible !== false;
        }
    }

    return [...people.values()].map(({ person, visible }) => (visible ? person : { ...person, away: true }));
}

type Follow = {
    prefix: string;
    listen: (person: string) => readonly (() => void)[];
    /** By person: how many of their (holder, reference) pairs fall under the prefix, and what stops their work. */
    people: Map<string, { count: number; stops: readonly (() => void)[] }>;
};

export class References<H extends Holder = Holder> {
    readonly #byHolder = new Map<H, Set<string>>();
    readonly #byRef = new Map<string, Set<H>>();
    readonly #follows = new Set<Follow>();
    readonly #changed: (ref: string) => void;

    /** `changed(ref)`: the holders of `ref` changed, once for each change of each reference. */
    constructor(changed: (ref: string) => void = () => {}) {
        this.#changed = changed;
    }

    /** `holder` shows `ref` now. Answers whether that is new. */
    hold(holder: H, ref: string): boolean {
        if (!REFERENCE.test(ref)) {
            throw new Error(`Not a reference: ${JSON.stringify(ref)} (session:<id>, page:<module>:<id>, sheet:<module>:<id>, board:<name> or feed:<name>).`);
        }

        let refs = this.#byHolder.get(holder);

        if (refs?.has(ref) === true) {
            return false;
        }

        if (refs === undefined) {
            refs = new Set();
            this.#byHolder.set(holder, refs);
        }

        refs.add(ref);

        let holders = this.#byRef.get(ref);

        if (holders === undefined) {
            holders = new Set();
            this.#byRef.set(ref, holders);
        }

        holders.add(holder);
        this.#followed(holder, ref, 1);
        this.#change(ref);

        return true;
    }

    /** `holder` no longer shows `ref`. Answers whether it did. */
    release(holder: H, ref: string): boolean {
        const refs = this.#byHolder.get(holder);

        if (refs?.delete(ref) !== true) {
            return false;
        }

        if (refs.size === 0) {
            this.#byHolder.delete(holder);
        }

        const holders = this.#byRef.get(ref)!;

        holders.delete(holder);

        if (holders.size === 0) {
            this.#byRef.delete(ref);
        }

        this.#followed(holder, ref, -1);
        this.#change(ref);

        return true;
    }

    /**
     * What `holder` shows under `prefix` is now `refs`, as a tab says it: the ones it no longer shows are released, the
     * new ones held, and the ones it kept change nothing.
     */
    replace(holder: H, prefix: string, refs: readonly string[]): void {
        const wanted = new Set(refs);

        for (const ref of wanted) {
            if (!ref.startsWith(prefix)) {
                throw new Error(`${JSON.stringify(ref)} is not under ${prefix}.`);
            }
        }

        for (const ref of this.holds(holder)) {
            if (ref.startsWith(prefix) && !wanted.has(ref)) {
                this.release(holder, ref);
            }
        }

        for (const ref of wanted) {
            this.hold(holder, ref);
        }
    }

    /** The holder's link dropped (or the tab closed): a departure from everything it held. */
    drop(holder: H): void {
        for (const ref of this.holds(holder)) {
            this.release(holder, ref);
        }
    }

    /** What `holder` holds now. */
    holds(holder: H): string[] {
        return [...(this.#byHolder.get(holder) ?? [])];
    }

    /** Who holds `ref` now, in the order they came. */
    holders(ref: string): H[] {
        return [...(this.#byRef.get(ref) ?? [])];
    }

    /** The people on `ref` now, one row each. */
    people(ref: string): HerePerson[] {
        return peopleOf(this.#byRef.get(ref) ?? []);
    }

    /**
     * Run `listen(person)` while any tab of the person holds a reference under `prefix` (`page:grid:` for every page of
     * the Grid): from the first such reference (people already there start at once), and run the functions it answers
     * as the last goes. Answers what stops following, and stops every person's work.
     */
    follow(prefix: string, listen: (person: string) => readonly (() => void)[]): () => void {
        const follow: Follow = { prefix, listen, people: new Map() };

        this.#follows.add(follow);

        for (const [holder, refs] of this.#byHolder) {
            for (const ref of refs) {
                if (ref.startsWith(prefix)) {
                    this.#count(follow, holder.user.id, 1);
                }
            }
        }

        return () => {
            if (!this.#follows.delete(follow)) {
                return;
            }

            for (const { stops } of follow.people.values()) {
                stops.forEach((stop) => stop());
            }

            follow.people.clear();
        };
    }

    /** Whether `follow`'s work runs for `person` now: what tests and the counters look at. */
    following(prefix: string, person: string): boolean {
        return [...this.#follows].some((follow) => follow.prefix === prefix && follow.people.has(person));
    }

    #change(ref: string): void {
        countWork("presence.change");
        this.#changed(ref);
    }

    #followed(holder: H, ref: string, by: 1 | -1): void {
        for (const follow of this.#follows) {
            if (ref.startsWith(follow.prefix)) {
                this.#count(follow, holder.user.id, by);
            }
        }
    }

    #count(follow: Follow, person: string, by: 1 | -1): void {
        const was = follow.people.get(person);

        if (was === undefined) {
            if (by === 1) {
                countWork("presence.follow");
                follow.people.set(person, { count: 1, stops: follow.listen(person) });
            }

            return;
        }

        was.count += by;

        if (was.count === 0) {
            follow.people.delete(person);
            was.stops.forEach((stop) => stop());
        }
    }
}
