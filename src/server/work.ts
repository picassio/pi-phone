/**
 * Work counters (PP-715, after Chord's cost guards, its design §30; PP-727 for every feed and hot path): how often the
 * server does a piece of work that grows with what people have open. The counting is `web/work.js`, the same module the
 * web app counts its renders with; this names what the server counts. Always on (a number added in a map), never shown
 * to people: tests assert counts per hop, which do not depend on the machine as frame times do.
 */
import { countWork as count, resetWork as reset, workCounts as counts } from "../../web/work.js";

/** What is counted. `encode:<event>` and `send:<event>` per kind of event a tab gets (`ext`, `talk`, `peek`, `sessions`). */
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
    /**
     * Looking at the Grid wakes nobody (PP-739, Kurowire 0.18): a card's conversation opened for a tab (`setTalks`), and a
     * session's context read for its last line (`SessionFeed.lastLines`, once until its next run ends).
     */
    | "talk.open"
    | "lines.read"
    /** The holders of a reference changed (`references.ts`, PP-732): a tab came to something, left it, or its link dropped. */
    | "presence.change"
    /** A person's followed work started (`References.follow`): the first of their tabs came to what it follows. */
    | "presence.follow"
    /** Background jobs (`jobs.ts`, PP-731): started, changed, written (paced: each one change event), ended. */
    | "job.start"
    | "job.mark"
    | "job.commit"
    | "job.end"
    /** The session list (PP-727): a beat of it, a list worked out (one person's, or everyone's), the rows in it, a tab that had it already. */
    | "list.beat"
    | "list.read"
    | "list.rows"
    | "list.same"
    /** A beat of the session list with no tab that follows it and no drop-in that listens (PP-728): nothing read. */
    | "list.idle"
    /** Running now as a feed (PP-728): a beat of a person's board while a tab of theirs follows it (every 2 s). */
    | "running.beat"
    /** Notices (PP-728): one the same as the one a tab just got, folded into it. */
    | "notice.folded"
    /** A project board's changes (PP-728): told once a beat, to the tabs that show it. */
    | "board.changes"
    /** A peek tile's summary worked out (PP-727): once a beat for all the tabs that show it. */
    | "peek.compute"
    /**
     * Running now (PP-727): a board worked out (each answer to a tab's poll), the sessions on it, the task graph's nodes
     * read, the sessions whose scheduled messages were read (every one a person may see, each board), the jobs on it
     * (PP-733).
     */
    | "running.read"
    | "running.sessions"
    | "running.tasks"
    | "running.schedules"
    | "running.jobs"
    /**
     * A history read in pages (`Transcripts.entriesAfter`: the Markdown export, Changes): a page, the entries in it. The
     * Markdown export (PP-609, PP-727): a file made, the entries in it, its characters.
     */
    | "history.page"
    | "history.entries"
    | "export.build"
    | "export.entries"
    | "export.chars"
    /** A whole answer compressed on the loop (`http/compress.ts` `compressed`), and the bytes it took in. */
    | "compress.sync"
    | "compress.bytes"
    /**
     * The search index (PP-588, PP-727): a batch read of the storage, the entries in it, a write of their rows, the rows,
     * a read of every conversation's target (O(all)), a search.
     */
    | "index.read"
    | "index.entries"
    | "index.write"
    | "index.rows"
    | "index.targets"
    | "index.search"
    | `encode:${string}`
    | `send:${string}`
    /** A feed's update to a tab (PP-728, `feeds.ts`): the whole, what changed, or nothing but the number it holds; its bytes. */
    | `whole:${string}`
    | `delta:${string}`
    | `held:${string}`
    | `bytes:${string}`;

/** Count `n` of a piece of work. */
export function countWork(name: WorkName, n = 1): void {
    count(name, n);
}

/** The counts since the last `resetWork`, by name: work never done is left out. */
export function workCounts(): Partial<Record<WorkName, number>> {
    return counts() as Partial<Record<WorkName, number>>;
}

/** Start counting again from nothing. */
export function resetWork(): void {
    reset();
}

/** `data` as JSON for an event of kind `event` to tabs, counted: made once and sent to each tab that gets it. */
export function encodeEvent(event: string, data: unknown): string {
    countWork(`encode:${event}`);

    return JSON.stringify(data);
}
