/**
 * Work counters (PP-715, after Chord's cost guards, its design §30): how often the server does a piece of work that grows
 * with what people have open. A list read for a beat of the session feed, an event made JSON, an event sent to a tab, a
 * card's conversation worked out, diffed, sent whole or as what changed, held back for a tab that does not keep up.
 * Always on (a number added in a map), never shown to people: tests assert counts per hop, which do not depend on the
 * machine as frame times do.
 */

/** What is counted. `encode:<event>` and `send:<event>` per kind of event a tab gets (`ext`, `talk`, `peek`). */
export type WorkName =
    | "feed.beat"
    | "feed.list"
    | "feed.entries"
    /** A person's sessions read for a drop-in (`SessionFeed.list`), and sessions just made told to those who hear them (PP-718). */
    | "feed.read"
    | "feed.created"
    | "talk.compute"
    | "talk.diff"
    | "talk.whole"
    | "talk.ops"
    | "talk.live"
    | "talk.held"
    | "talk.bytes"
    /** The holders of a reference changed (`references.ts`, PP-732): a tab came to something, left it, or its link dropped. */
    | "presence.change"
    /** A person's followed work started (`References.follow`): the first of their tabs came to what it follows. */
    | "presence.follow"
    | `encode:${string}`
    | `send:${string}`;

const counts = new Map<WorkName, number>();

/** Count `n` of a piece of work. */
export function countWork(name: WorkName, n = 1): void {
    counts.set(name, (counts.get(name) ?? 0) + n);
}

/** The counts since the last `resetWork`, by name: work never done is left out. */
export function workCounts(): Partial<Record<WorkName, number>> {
    return Object.fromEntries(counts);
}

/** Start counting again from nothing. */
export function resetWork(): void {
    counts.clear();
}

/** `data` as JSON for an event of kind `event` to tabs, counted: made once and sent to each tab that gets it. */
export function encodeEvent(event: string, data: unknown): string {
    countWork(`encode:${event}`);

    return JSON.stringify(data);
}
