/**
 * One conversation's shared live view: the committed Pi Durable view plus Pi Pocket's own documents, projected into
 * small updates for every browser tab attached to it, and who is here and typing (memory only).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { diffRevisions, type JsonValue } from "@earendil-works/chord/delta";
import type {
    AgentState,
    Conversation,
    ConversationId,
    ConversationView,
    ConversationWatch,
    Cursor,
    EntryRecord,
    InboxItem,
    InboxState,
    LiveState,
    UsageState,
} from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import { withoutTexts } from "./system-prompt.ts";
import { isMediaPart, isPicturePart } from "./media-store.ts";
import type { Head } from "./branches.ts";
import type { User } from "./config.ts";
import {
    type ArtifactMeta,
    ArtifactsDoc,
    AuthorsDoc,
    ChatDoc,
    type ChatMessage,
    type Decision,
    DecisionsDoc,
    type Notes,
    NotesDoc,
    type Pin,
    PinsDoc,
    PlanDoc,
    type Goal,
    GoalDoc,
    type GuideItem,
    GuideDoc,
    type Schedule,
    ScheduleDoc,
    CiWatchesDoc,
    type CiWatch,
    ReactionsDoc,
    SelfCompactDoc,
    type SelfCompaction,
    type SubagentRecord,
    STOPPED,
    SubagentsDoc,
    subagentNameOf,
    type Turns,
    TurnsDoc,
} from "./docs.ts";
import { BetterDoc, type BetterResult, type BetterRun } from "./better.ts";
import { COMMAND_ENTRY, SHELL_ENTRY } from "./entry-format.ts";
import { describe } from "./errors.ts";
import { agentInfo } from "./models.ts";
import {
    type ClientBlock,
    type ClientEntry,
    type ClientLive,
    type ClientLiveUpdate,
    liveMessageDelta,
    PEEK_LINES,
    type PeekLine,
    peekLines,
    projectEntry,
    projectLimit,
    projectLive,
    projectStats,
    TALK_ENTRIES,
    type TalkItem,
    type TalkLive,
    talkOf,
} from "./projection.ts";

import { describeRepeat } from "./when.ts";
import { countWork, encodeEvent } from "./work.ts";
import { type HerePerson, sessionRef } from "./references.ts";
import type { FeedSnapshot } from "../../web/feed.js";

const context = BACKGROUND_CONTEXT;

/** The documents a room shows besides the transcript. A commit to one of them updates the rooms that show it. */
export const ROOM_DOCS = new Set(
    [
        AuthorsDoc,
        ArtifactsDoc,
        SubagentsDoc,
        ChatDoc,
        ReactionsDoc,
        PinsDoc,
        NotesDoc,
        TurnsDoc,
        DecisionsDoc,
        PlanDoc,
        ScheduleDoc,
        GoalDoc,
        GuideDoc,
        CiWatchesDoc,
        SelfCompactDoc,
        BetterDoc,
    ].map((doc) => doc.definition.kind),
);
/** A typing indicator lasts this long unless the browser renews it. */
const TYPING_MS = 6000;
/** Peek tiles change at most this often: they are glanced at, and a streaming answer changes every 90 ms. */
const PEEK_MS = 1000;
/**
 * A tab of this protocol (`PROTOCOL` in `web/store.js`) takes a card's conversation, after the first whole, as what
 * changed (`ops`, Chord's delta: PP-715); below it, the items whole whenever they changed.
 */
export const TALK_OPS_PROTOCOL = 5;
/**
 * A tab with this much not taken yet gets no update of a card's conversation until it catches up: what changed meanwhile
 * goes as one update, from what it had to what is now (folded), or whole when that is smaller.
 */
export const TALK_BACKLOG = 256 * 1024;

/** A Getting started checklist as the view shows it, or undefined while the session has none. */
const guideOf = (doc: { items?: GuideItem[]; finished?: boolean } | null | undefined) =>
    doc === null || doc === undefined || (doc.items ?? []).length === 0 ? undefined : { items: doc.items ?? [], finished: doc.finished === true };
/** Entries read from the end of a session for its peek tile: enough to find the results of the calls it shows. */
const PEEK_ENTRIES = PEEK_LINES * 3;
/** How often an open view looks at its folder's branch, for one switched outside the app while the session is quiet. */
const HEAD_MS = 3000;
/**
 * A long session's first view goes to a tab that takes it in parts (protocol 4) one part at a time, newest first, each
 * about `bytes` of entries as JSON: built and sent at once, a 12,000-entry view (31 MB) held the server's loop for 0.3 to
 * 0.7 s on the devbox, longer on a phone (PP-607). The next part waits while more than `waiting` bytes of the last ones
 * still wait to go to the tab (a slow link, or a poll not yet taken). Tests make them smaller.
 */
export const viewParts = { bytes: 256 * 1024, waiting: 1024 * 1024 };
/** How much of a waiting call's command and reason a tile gets: the tile allows only short commands anyway. */
const PEEK_SUBJECT = 500;
const PEEK_REASON = 300;
/**
 * How much of a waiting message the queue gets: its row shows one line. A long paste or a batch of subagents' reports
 * can be megabytes, which every open tab would download each time the queue changes.
 */
const QUEUED_TEXT = 500;

/** What a peek tile shows of a session: its last steps, the subagents at work there, and the calls waiting. */
export type PeekSummary = {
    conversationId: ConversationId;
    lines: PeekLine[];
    /** The session's subagents at work now, newest asked first: a tile says what each does from its own peek. */
    agents: {
        name: string;
        conversationId: ConversationId;
        asked?: string;
        askedAt?: number;
        /** The step it said (PP-600). */
        step?: { text: string; at: number; eta?: number };
    }[];
    approvals: {
        id: string;
        conversationId: ConversationId;
        tool: string;
        subject: string;
        reason: string;
        requestedBy?: string;
        allowedBy?: string;
        step?: number;
    }[];
};

/** A session's conversation as a card shows it (PP-712): `items` and `start` are left out of an update when unchanged. */
export type TalkSummary = { conversationId: ConversationId; items: TalkItem[]; start: boolean; live: TalkLive };
/** A conversation as a card has it: what the ops of a `talk` update change (PP-715). */
export type TalkValue = { items: TalkItem[]; start: boolean; live: TalkLive };

/** One browser tab's event stream. */
export interface Client {
    readonly id: string;
    readonly user: User;
    /** The conversation this tab watches; cleared when the person may not (or no longer may) see it. */
    conversationId: ConversationId | undefined;
    /**
     * Send the tab an event. `json`: `data` as JSON already, when the same event goes to several tabs: made once
     * (`work.ts` `encodeEvent`), not once a tab (PP-715).
     */
    send(event: string, data: unknown, json?: string): void;
    /** End this tab's connection, for someone who was removed. */
    close?(): void;
    /** False while the tab is hidden: the person is away, and push notifications may reach them. */
    visible?: boolean;
    /** The push subscription of this tab's browser (`web-push.ts`), as the tab says: no push to it while the tab is visible. */
    pushId?: string;
    /** Entries this client has, so updates carry only new ones. */
    readonly sentEntries: Set<number>;
    orderKey: string;
    /** The JSON of each slow-changing view field this client last got, so updates repeat only those that changed. */
    sentFields?: Map<string, string>;
    /**
     * What the tab's code understands of updates (`PROTOCOL` in `web/store.js`): 2 keeps the queue an update leaves out;
     * 3 also takes the live message as what changed (`liveMessageDelta`). A tab below 3 gets the whole live message with
     * each update; older code, which names none, also gets the queue.
     */
    readonly protocol?: number;
    /** The blocks of the live message this tab has, for protocol 3: undefined when it has none. */
    liveBlocks?: ClientBlock[];
    /**
     * How much of what went to the tab it has not taken yet, in bytes: the next part of a view in parts waits while that
     * is more than `viewParts.waiting`. Without it, parts go one after another.
     */
    backlog?(): number;
    /**
     * The older entries this tab of protocol 4 has not been sent yet, while its view comes in parts (PP-607): the view's
     * entries before place `from` (the entry `id` was there), and the next part's timer. Undefined once all came.
     */
    parts?: { from: number; id: number; timer: NodeJS.Timeout | undefined };
    /**
     * This connection, apart from others of the same tab id: a duplicated browser tab keeps the id, and a reconnect
     * briefly overlaps the old connection. Sent in `hello`; peek lists name it.
     */
    readonly connection: string;
    /** Where the connection comes from, for the owner's list of who is signed in now (`PocketApp.connections`). */
    readonly device?: { address: string; agent: string; since: number; /** The signed-in device (`StoredDevice`). */ id?: string };
    /** Other sessions this tab shows as peek tiles on screen now; each gets `peek` events (`PocketApp.setPeeks`). */
    peeks?: Set<ConversationId>;
    /** The number of the last peek list taken, so one that arrives late does not undo a newer one. */
    peekSeq?: number;
    /** Sessions whose conversation this tab shows in cards on screen now (PP-712); each gets `talk` events (`PocketApp.setTalks`). */
    talks?: Set<ConversationId>;
    /** The number of the last list of those taken. */
    talkSeq?: number;
    /** This tab shows the subagents board: it gets every subagent with each session list (`PocketApp.setBoard`). */
    board?: boolean;
    /** The number of the last board request taken, so one that arrives late does not undo a newer one. */
    boardSeq?: number;
    /** The number of the last list of pages it shows taken (`PocketApp.setReferences`, PP-732). */
    referencesSeq?: number;
    /** This tab shows the Browser panel: it gets that browser's frames (`phone` or `machine:<id>`) while it does (`setBrowserWatch`). */
    browserWatch?: { place: string; session: number; stop(): void; resize(size: { width: number; height: number } | undefined): void };
    /** This tab shows a session's Computer panel: it gets that session's pictures (`computer-frame`) while it does (PP-178). */
    computerWatch?: number;
    /** The JSON of the subagents this tab's board last got, so an unchanged list is not sent again. */
    boardSent?: string;
    /** The JSON of the session list this tab last got, so an unchanged list is not sent again. */
    sessionsSent?: string;
    /**
     * What this tab has of each feed it follows (PP-728, `feeds.ts`): the snapshot it last got, by event, so the next is
     * what changed since. Kept while it stops following one it keeps (the session list while hidden).
     */
    feeds?: Map<string, FeedSnapshot>;
    /** The last notice the tab got and when (PP-728): the same one again soon after is folded into it. */
    noticed?: { key: string; at: number };
    /** The feeds the tab named as it connected (`f`, as `feed:<name>` references), held from its first view. */
    readonly feedsNamed?: readonly string[];
    /**
     * The hash (`listHash`) of the session list the tab held as it connected (`sl`): when the list is still that, its first
     * `sessions` event is null instead of the list (PP-491).
     */
    sessionsHeld?: string;
    /**
     * This tab's PiP panel, while open: a view of PiP's conversation beside the one the tab shows, which reaches the tab
     * as `pipview` events (`PocketApp.setPip`).
     */
    pip?: Client;
    /** The number of the last PiP panel request taken, so one that arrives late does not undo a newer one. */
    pipSeq?: number;
    /** The JSON of the PiP state this tab last got (`pip` events), so an unchanged one is not sent again. */
    pipSent?: string;
}

export type TypingPlace = "chat" | "pi";

/** Someone in a session (`references.ts` `HerePerson`): their tabs and devices there, away, and where they type. */
export type Person = HerePerson & { typing?: TypingPlace };

/** The subagents with a report on its way: waiting in the outbox, or in the batch sent and still queued. */
export function reportingOf(
    doc:
        | {
              outbox?: readonly { name: string }[];
              sending?: { reports: readonly { name: string }[] };
          }
        | null
        | undefined,
): Set<string> {
    return new Set(
        [...(doc?.outbox ?? []), ...(doc?.sending?.reports ?? [])].map((report) => report.name),
    );
}

/**
 * What a waiting message says: its own text, which comes first, not the files it mentions (text parts after it) or the
 * images it carries. A message of images alone says how many.
 */
function queuedText(content: unknown): string {
    if (typeof content === "string") {
        return content;
    }

    if (!Array.isArray(content)) {
        return "";
    }

    const parts = content as ({ type?: unknown; text?: unknown } | null)[];
    const text = parts.find((part) => part?.type === "text" && typeof part.text === "string" && !isMediaPart(part))
        ?.text as string | undefined;
    const images = parts.filter(isPicturePart).length;

    // A blank text says nothing: a message of it and images says how many.
    if (text?.trim() || images === 0) {
        return text ?? "";
    }

    return images === 1 ? "1 image" : `${images} images`;
}

/** The start of `text`, at most `QUEUED_TEXT` characters, ending with "…" when it is cut, and never inside a character. */
function cutQueued(text: string): string {
    if (text.length <= QUEUED_TEXT) {
        return text;
    }

    const end = /[\uD800-\uDBFF]/.test(text[QUEUED_TEXT - 1] ?? "") ? QUEUED_TEXT - 1 : QUEUED_TEXT;

    return `${text.slice(0, end)}…`;
}

/**
 * The subagents a message of reports carries (`extensions/subagents.ts` joins those that arrive together into one), or
 * undefined for any other message. Read from the whole text: the queue gets only its start.
 */
function reportNames(text: string): string[] | undefined {
    // Only a message that starts with a report is one: a person's own may begin "[subagent " too.
    if (!/^\[subagent \S+ (?:answered|failed)/.test(text)) {
        return undefined;
    }

    return [
        ...new Set(
            [...text.matchAll(/\[subagent (\S+) (?:answered|failed)/g)].map((match) => match[1]!),
        ),
    ];
}

/** Whether a subagent failed (not stopped), and a person dealt with that failure: the one it has now. */
function failureDealtWith(record: SubagentRecord): boolean {
    return (
        record.failed === true &&
        record.error !== STOPPED &&
        record.dealtAt !== undefined &&
        record.dealtAt === (record.answeredAt ?? 0)
    );
}

/**
 * The model a subagent runs on, as its row shows it (PP-492, from pi-pocket 0.28.0): the model's name (its id when the
 * model is not known here), its thinking level, and `other` when it is not the model of the session that started it.
 */
export type SubagentModel = { name: string; thinking?: string; other?: true };

/**
 * One subagent as the web app shows it, in its parent's subagents bar and on the subagents board: what it was asked and
 * when, whether it works, and how it ended (`stopped` is a `failed` that was stopped; `dealt`, a failure a person
 * dealt with, which needs nobody now), and the model it runs on (`runsOn`).
 */
export function subagentView(
    name: string,
    record: SubagentRecord,
    busy: boolean,
    reporting: boolean,
    limited?: number,
    runsOn?: SubagentModel,
) {
    return {
        name,
        conversationId: record.conversationId,
        busy,
        // The model it runs on, for its row in the subagents bar and on the board (PP-492).
        ...(runsOn === undefined ? {} : { runsOn }),
        // Its request waits for its provider's limit to clear: when the next request goes out.
        ...(limited === undefined ? {} : { limited }),
        ...(record.asked === undefined ? {} : { asked: record.asked }),
        ...(record.askedAt === undefined ? {} : { askedAt: record.askedAt }),
        // The step it said while at work (PP-600): its line, and when it expects to be done.
        ...(busy && record.step !== undefined ? { step: record.step } : {}),
        // The plan it reported (PP-742), at work or not: a card says how far it got.
        ...(record.plan === undefined ? {} : { plan: record.plan }),
        // A file another subagent here changed too (PP-600), until its next work.
        ...(record.overlap === undefined ? {} : { overlap: record.overlap }),
        ...(record.answeredAt === undefined ? {} : { answeredAt: record.answeredAt }),
        ...(record.failed === true ? { failed: true } : {}),
        ...(record.failed === true && record.error === STOPPED ? { stopped: true } : {}),
        ...(record.failed === true && record.error !== undefined && record.error !== STOPPED
            ? { error: record.error }
            : {}),
        ...(failureDealtWith(record) ? { dealt: true } : {}),
        ...(reporting ? { reporting: true } : {}),
        // A review's title and size, for its card (PP-357); a pull request's number and link, not its shas.
        ...(record.review === undefined
            ? {}
            : {
                  review: {
                      kind: record.review.kind,
                      label: record.review.label,
                      ...(record.review.files === undefined ? {} : { files: record.review.files }),
                      ...(record.review.pr === undefined ? {} : { pr: { number: record.review.pr.number, url: record.review.pr.url } }),
                  },
              }),
    };
}

/**
 * A conversation's view as a room keeps it: Pi Durable's view, with the active transcript in place of the view's window
 * of the newest entries.
 */
export type ActiveView = Omit<ConversationView, "entries" | "before"> & {
    /** The active transcript, as `Conversation.context()` reads it: the head marker, then the entries from its head on. */
    readonly entries: readonly EntryRecord[];
};

/**
 * How many entries one read of a transcript takes, before the loop serves others (`activeEntries`): a page of long
 * answers (16 KB each) takes about 10 ms on the devbox.
 */
const READ_PAGE = 64;

/**
 * The active transcript, as `Conversation.context()` reads it (the newest head marker, then the entries from its head on,
 * without older markers), read a page at a time, newest first, with the loop free for others between pages. Pi Durable
 * reads its SQLite at once: `context()` read a 12,000-entry transcript in one block of 0.2 s on the devbox (PP-607), and
 * built the model's messages, which a room does not need.
 */
export async function activeEntries(conversation: Conversation): Promise<EntryRecord[]> {
    const newestFirst: EntryRecord[] = [];
    let marker: EntryRecord | undefined;
    let cursor: Cursor | undefined;
    let done = false;

    do {
        const page = await conversation.entries({}, READ_PAGE, cursor, context);

        for (const entry of page.items) {
            // Below the newest marker's head: what it summed up.
            if (marker !== undefined && entry.id < marker.head!) {
                done = true;
                break;
            }

            marker ??= entry.head === undefined ? undefined : entry;
            newestFirst.push(entry);
        }

        cursor = page.next;

        if (!done && cursor !== undefined) {
            await new Promise((resolve) => setImmediate(resolve));
        }
    } while (!done && cursor !== undefined);

    const range = newestFirst.reverse();

    return marker === undefined ? range : [marker, ...range.filter((entry) => entry.head === undefined)];
}

/** The view of one conversation, shared by every client attached to it. */
export class Room {
    readonly id: ConversationId;
    readonly clients = new Set<Client>();
    /** Tabs that show this session as a peek tile. They are not here: they get only `peek` events, and no presence. */
    readonly peekers = new Set<Client>();
    /** The JSON of the peek each peeker last got, so an unchanged tile is not sent again. */
    readonly #peekSent = new WeakMap<Client, string>();
    #peekTimer: NodeJS.Timeout | undefined;
    /**
     * Tabs that show this session's conversation in a card (PP-712, `pocket.useTalk`): they get only `talk` events, at
     * the pace of peek tiles, and no presence.
     */
    readonly talkers = new Set<Client>();
    /** The conversation as each talker has it (whole or by what changed), so only what changed goes again. */
    readonly #talkSent = new WeakMap<Client, TalkValue>();
    /** A conversation's items and what Pi writes now as JSON, for tabs below `TALK_OPS_PROTOCOL`: made once each. */
    readonly #talkJson = new WeakMap<TalkValue, { items: string; live: string }>();
    /** The conversation as a card shows it, and the view it was worked out from. */
    #talkMemo: { view: ActiveView; talk: TalkSummary } | undefined;
    /** Each conversation as its talkers have it, by what it was worked out as (`TalkSummary`): one object for all of them. */
    readonly #talkValues = new WeakMap<TalkSummary, TalkValue>();
    readonly #app: PocketApp;
    #view: ActiveView | undefined;
    #watch: ConversationWatch | undefined;
    #timer: NodeJS.Timeout | undefined;
    #closeTimer: NodeJS.Timeout | undefined;
    #headTimer: NodeJS.Timeout | undefined;
    /** The branch this view last read, as JSON. */
    #head = "";
    readonly #projected = new Map<number, ClientEntry | null>();
    /** Each projected entry's size as JSON, for the parts of a view (`viewParts`). */
    readonly #sizes = new WeakMap<ClientEntry, number>();
    /** The live run as tabs get it, projected once for each state of it, not once for each tab. */
    #live: { from: LiveState | undefined; limit: string; projected: ClientLive } | undefined;
    /** Each waiting message's text for the queue, and the subagents it reports from: what it says does not change. */
    readonly #queued = new Map<number, { text: string; reports: string[] | undefined }>();
    authors: Record<string, string> = {};
    subagents: Record<string, SubagentRecord> = {};
    /** The subagents whose reports are on their way to this conversation: waiting, or sent and still queued. */
    #reporting = new Set<string>();
    /** Why their reports wait, while a spend limit holds them back. */
    #held: string | undefined;
    /** How many of its subagents were retired (PP-515): the subagents bar's Retired list fetches them when opened. */
    #retired = 0;
    chat: ChatMessage[] = [];
    reactions: Record<string, Record<string, string[]>> = {};
    pins: Pin[] = [];
    notes: Notes = { text: "", rev: 0 };
    turns: Turns = { on: false, asks: [] };
    decisions: Record<string, Decision> = {};
    plan: { on: boolean; by?: string; at?: number } = { on: false };
    artifacts: Record<string, ArtifactMeta> = {};
    schedules: Record<string, Schedule> = {};
    goal: Goal | undefined;
    /** Its Getting started checklist (PP-235), when Pi keeps one here. */
    guide: { items: GuideItem[]; finished: boolean } | undefined;
    /** The GitHub Actions runs this conversation watches (`extensions/ci-watch.ts`). */
    ciWatches: Record<string, CiWatch> = {};
    /** The self-compactions done here (PP-473): the transcript's line on each compaction they placed. */
    selfCompactions: SelfCompaction[] = [];
    /** A self-compaction under way: its summary asked for or written, not placed yet (PP-477: the transcript's quiet row). */
    selfCompacting = false;
    /** `/better` here (PP-506): its run under way, and its last result. */
    better: { run?: BetterRun; last?: BetterResult } = {};
    /** Who is typing where, by user id. Memory only: it means nothing after a restart. */
    readonly #typing = new Map<string, { where: TypingPlace; timer: NodeJS.Timeout }>();
    parent: { id: ConversationId; title: string } | undefined;
    subagentName: string | undefined;

    constructor(app: PocketApp, id: ConversationId) {
        this.#app = app;
        this.id = id;
    }

    async open(conversation: Conversation): Promise<void> {
        try {
            await this.#open(conversation);
        } catch (error) {
            // A room that failed to open follows nothing: a retry opens its own watch.
            void this.#watch?.stop();
            this.#watch = undefined;

            throw error;
        }
    }

    async #open(conversation: Conversation): Promise<void> {
        const watch = await conversation.watch(context);

        this.#watch = watch;
        // Read after the watch starts: what lands between the two comes again as the window's appends.
        this.#view = {
            conversation: watch.value.conversation,
            docs: watch.value.docs,
            entries: await activeEntries(conversation),
        };
        watch.start(async (call) => {
            if (call.kind === "value") {
                await this.#follow(conversation, call.value);
            }
        });
        const harness = this.#app.harness;

        this.authors = {
            ...((await harness.snapshot(AuthorsDoc, this.id, context))?.entries ?? {}),
        };
        this.artifacts = {
            ...((await harness.snapshot(ArtifactsDoc, this.id, context))?.items ?? {}),
        } as Record<string, ArtifactMeta>;
        const subagents = await harness.snapshot(SubagentsDoc, this.id, context);

        this.subagents = { ...(subagents?.agents ?? {}) } as Record<string, SubagentRecord>;
        this.#reporting = reportingOf(subagents);
        this.#held = subagents?.held;
        this.#retired = subagents?.retired?.length ?? 0;
        this.chat = [
            ...((await harness.snapshot(ChatDoc, this.id, context))?.messages ?? []),
        ] as ChatMessage[];
        this.reactions = {
            ...((await harness.snapshot(ReactionsDoc, this.id, context))?.entries ?? {}),
        };
        this.pins = [
            ...((await harness.snapshot(PinsDoc, this.id, context))?.items ?? []),
        ] as Pin[];
        this.notes = {
            ...((await harness.snapshot(NotesDoc, this.id, context)) ?? { text: "", rev: 0 }),
        };
        const owner = this.#view.conversation.owner;
        // Take turns belongs to the session: a subagent's view shows (and follows) its session's.
        const root = owner === undefined ? this.id : this.#app.rootOf(owner.conversationId);

        this.turns = {
            ...((await harness.snapshot(TurnsDoc, root, context)) ?? { on: false, asks: [] }),
        } as Turns;
        this.decisions = {
            ...((await harness.snapshot(DecisionsDoc, this.id, context))?.calls ?? {}),
        };
        this.plan = { ...((await harness.snapshot(PlanDoc, this.id, context)) ?? { on: false }) };
        this.schedules = {
            ...((await harness.snapshot(ScheduleDoc, this.id, context))?.items ?? {}),
        };
        this.goal = (await harness.snapshot(GoalDoc, this.id, context))?.goal;
        this.guide = guideOf(await harness.snapshot(GuideDoc, this.id, context));
        this.ciWatches = { ...((await harness.snapshot(CiWatchesDoc, this.id, context))?.items ?? {}) };
        const selfCompact = await harness.snapshot(SelfCompactDoc, this.id, context);

        this.selfCompactions = [...(selfCompact?.done ?? [])];
        this.selfCompacting = selfCompact?.asked !== undefined || selfCompact?.ready !== undefined;
        this.better = { ...((await harness.snapshot(BetterDoc, this.id, context)) ?? {}) };

        if (owner !== undefined) {
            const siblings = await harness.snapshot(SubagentsDoc, owner.conversationId, context);

            // A `/better` helper (PP-506) is named for its command; a retired subagent keeps its name (PP-515).
            this.subagentName =
                subagentNameOf(siblings, this.id) ??
                (this.#app.better.sessionOf(this.id) === undefined ? undefined : "/better");
            this.parent = {
                id: owner.conversationId,
                title: await this.#app.conversationTitle(owner.conversationId),
            };
        }

        // Every update reads the branch; this catches a switch made in a terminal while nothing else changes. Started
        // last, so a room that failed to open leaves no timer behind.
        this.#readHead();
        this.#headTimer = setInterval(() => {
            const before = this.#head;

            if (JSON.stringify(this.#readHead()) !== before) {
                this.schedule();
            }
        }, HEAD_MS);
        this.#headTimer.unref();
    }

    setDoc(kind: string, value: Record<string, unknown> | null): void {
        if (kind === ChatDoc.definition.kind) {
            // Chat goes out on its own: new messages only, without resending the view.
            const messages = [...((value?.messages as ChatMessage[]) ?? [])];
            const known = new Set(this.chat.map((message) => message.id));
            const added = messages.filter((message) => !known.has(message.id));

            this.chat = messages;

            if (added.length > 0) {
                for (const client of this.clients) {
                    client.send("chat", { conversationId: this.id, messages: added });
                }
            }

            return;
        }

        if (kind === NotesDoc.definition.kind) {
            this.notes = { ...((value as Notes | null) ?? { text: "", rev: 0 }) };

            for (const client of this.clients) {
                client.send("notes", { conversationId: this.id, ...this.notes });
            }

            return;
        }

        if (kind === ReactionsDoc.definition.kind) {
            this.reactions = { ...((value?.entries as Room["reactions"]) ?? {}) };
        } else if (kind === PinsDoc.definition.kind) {
            this.pins = [...((value?.items as Pin[]) ?? [])];
        } else if (kind === TurnsDoc.definition.kind) {
            this.turns = { on: false, asks: [], ...((value as Turns | null) ?? {}) };
        } else if (kind === DecisionsDoc.definition.kind) {
            this.decisions = { ...((value?.calls as Record<string, Decision>) ?? {}) };
        } else if (kind === PlanDoc.definition.kind) {
            this.plan = { on: false, ...((value as Room["plan"] | null) ?? {}) };
        } else if (kind === ScheduleDoc.definition.kind) {
            this.schedules = { ...((value?.items as Record<string, Schedule>) ?? {}) };
        } else if (kind === GoalDoc.definition.kind) {
            this.goal = (value?.goal as Goal | undefined) ?? undefined;
        } else if (kind === GuideDoc.definition.kind) {
            this.guide = guideOf(value as { items?: GuideItem[]; finished?: boolean } | null);
        } else if (kind === CiWatchesDoc.definition.kind) {
            this.ciWatches = { ...((value?.items as Record<string, CiWatch>) ?? {}) };
        } else if (kind === SelfCompactDoc.definition.kind) {
            this.selfCompactions = [...((value?.done as SelfCompaction[] | undefined) ?? [])];
            this.selfCompacting = value?.asked !== undefined || value?.ready !== undefined;
        } else if (kind === BetterDoc.definition.kind) {
            this.better = { ...((value as Room["better"] | null) ?? {}) };
        }

        if (kind === AuthorsDoc.definition.kind) {
            this.authors = { ...((value?.entries as Record<string, string>) ?? {}) };
        } else if (kind === ArtifactsDoc.definition.kind) {
            this.artifacts = { ...((value?.items as Record<string, ArtifactMeta>) ?? {}) };
        } else if (kind === SubagentsDoc.definition.kind) {
            this.subagents = { ...((value?.agents as Record<string, SubagentRecord>) ?? {}) };
            this.#reporting = reportingOf(value as Parameters<typeof reportingOf>[0]);
            this.#held = typeof value?.held === "string" ? value.held : undefined;
            this.#retired = Array.isArray(value?.retired) ? value.retired.length : 0;
        }

        this.schedule();
    }

    /** What the folder has checked out now, null outside a repository; kept as the branch this view last read. */
    #readHead(): Head | null {
        const head = this.#app.workspace.head(this.id) ?? null;

        this.#head = JSON.stringify(head);

        return head;
    }

    get value(): ActiveView | undefined {
        return this.#view;
    }

    /**
     * The view's next value: its documents, and the active transcript with the entries the window added. A new head
     * marker (a compaction, a reset), or a window that starts after the newest entry this room has, reads the active
     * transcript again. Since Pi Durable 1.5, the view holds only a window of the newest entries of the whole history.
     */
    async #follow(conversation: Conversation, view: ConversationView): Promise<void> {
        try {
            const held = this.#view;

            if (held === undefined) {
                return;
            }

            // The head marker leads the transcript and is newer than the entries it keeps: the newest is first or last.
            const newest = Math.max(
                held.entries[0]?.id ?? Number.NEGATIVE_INFINITY,
                held.entries.at(-1)?.id ?? Number.NEGATIVE_INFINITY,
            );
            const added = view.entries.filter((entry) => entry.id > newest);
            let entries = held.entries;

            if ((view.before !== undefined && view.before > newest) || added.some((entry) => entry.head !== undefined)) {
                entries = await activeEntries(conversation);
            } else if (added.length > 0) {
                entries = [...held.entries, ...added];
            }

            if (this.#view !== undefined) {
                this.#view = { conversation: view.conversation, docs: view.docs, entries };
                this.schedule();
            }
        } catch (error) {
            // A listener that throws would end the watch: the view keeps what it has, and the next value tries again.
            this.#app.log(`The view of session ${this.id} did not update: ${describe(error)}`);
        }
    }

    /** Coalesce bursts of commits (streaming commits land every 100 ms) into one update per client. */
    schedule(): void {
        this.schedulePeek();

        if (this.#timer !== undefined) {
            return;
        }

        this.#timer = setTimeout(() => {
            this.#timer = undefined;

            for (const client of this.clients) {
                this.push(client, false);
            }
        }, 90);
    }

    #entry(entry: EntryRecord): ClientEntry | null {
        const id = entry.id as unknown as number;
        let projected = this.#projected.get(id);

        if (projected === undefined) {
            projected = projectEntry(entry) ?? null;
            this.#projected.set(id, projected);
        }

        return projected;
    }

    /** Send this client what changed since its last update, or everything with `full`. */
    push(client: Client, full: boolean): void {
        const view = this.#view;

        if (view === undefined) {
            return;
        }

        const sentFields = (client.sentFields ??= new Map());

        if (full) {
            client.sentEntries.clear();
            client.orderKey = "";
            sentFields.clear();
            client.liveBlocks = undefined;
            clearTimeout(client.parts?.timer);
            client.parts = undefined;

            // A tab that takes its view in parts gets the newest entries now, and the older ones part by part after.
            if ((client.protocol ?? 1) >= 4) {
                const from = this.#partFrom(view.entries, view.entries.length);

                if (from > 0) {
                    client.parts = { from, id: view.entries[from]!.id as unknown as number, timer: undefined };
                    this.#nextPart(client, 0);
                }
            }
        }

        // The entries before `from` wait for their parts: they are neither sent nor in the order yet.
        const from = this.#partsFrom(client, view.entries);
        const entries: ClientEntry[] = [];
        const order: number[] = [];

        for (let index = from; index < view.entries.length; index++) {
            const projected = this.#entry(view.entries[index]!);

            if (projected === null) {
                continue;
            }

            order.push(projected.id);

            if (!client.sentEntries.has(projected.id)) {
                client.sentEntries.add(projected.id);
                entries.push(projected);
            }
        }

        const orderKey = order.join(",");
        const orderChanged = orderKey !== client.orderKey;

        client.orderKey = orderKey;
        const agentState = (view.docs["pi.agent"] ?? {}) as AgentState;
        const inbox = (view.docs["pi.inbox"] ?? { items: [] }) as unknown as InboxState;
        // These grow with the session (authors has one item per message) but rarely change: streaming sends an update
        // every 90 ms, which would repeat them all each time. Send each only when it differs from what this client has.
        const queue = this.#inbox(inbox.items);
        const fields: Record<string, unknown> = {
            // A turn's updates would repeat it every 90 ms, and a waiting paste or batch of reports can be large.
            inbox: queue,
            artifacts: Object.entries(this.artifacts).map(([id, meta]) => ({
                id,
                title: meta.title,
                type: meta.type,
                versions: meta.versions.map((version) => ({
                    version: version.version,
                    size: version.size,
                    createdAt: version.createdAt,
                    ...(version.inline === true ? { inline: true } : {}),
                })),
            })),
            subagents: Object.entries(this.subagents).map(([name, record]) =>
                subagentView(
                    name,
                    record,
                    this.#app.isBusy(record.conversationId),
                    this.#reporting.has(name),
                    this.#app.limits.waitFor(Number(record.conversationId))?.until,
                    this.#app.subagentModel(record.conversationId),
                ),
            ),
            // The account cards of this session's wait for a limit, and its subagents' (PP-135).
            limitOffers: this.#app.limitOffersFor(this.id),
            // The cards of keys this person pasted into their messages here (PP-591): never a value.
            pastedKeys: this.#app.pastedKeys.forPerson(Number(this.id), client.user.id),
            // Reports on their way that a spend limit holds back, and why: the subagents bar says so.
            subagentsHeld: this.#reporting.size > 0 ? (this.#held ?? null) : null,
            subagentsRetired: this.#retired,
            authors: this.authors,
            reactions: this.reactions,
            pins: this.pins,
            turns: this.turns,
            decisions: this.decisions,
            plan: this.plan,
            schedules: Object.values(this.schedules)
                .sort((a, b) => a.next - b.next)
                .map(({ id, text, next, every, by, runs, skipped, skippedAt, spendSkipped, spendSkippedAt, paused, compactBefore }) => ({
                    id,
                    text,
                    next,
                    ...(every === undefined ? {} : { repeat: describeRepeat(every) }),
                    ...(by === undefined ? {} : { by }),
                    runs,
                    // Times skipped while its last message waited (PP-571).
                    ...(skipped === undefined ? {} : { skipped, skippedAt }),
                    // Times a spend limit held it back (PP-596).
                    ...(spendSkipped === undefined ? {} : { spendSkipped, spendSkippedAt }),
                    // Paused, and by whom (`pi` for Pi's tool); compacts before each sending (PP-574).
                    ...(paused === undefined ? {} : { paused: paused.at, pausedBy: paused.by }),
                    ...(compactBefore === true ? { compactBefore: true } : {}),
                })),
            goal:
                this.goal === undefined
                    ? null
                    : {
                          command: this.goal.command,
                          by: this.goal.by,
                          status: this.goal.status,
                          tries: this.goal.tries,
                          max: this.goal.max,
                          ...(this.goal.last === undefined ? {} : { last: this.goal.last }),
                      },
            guide: this.guide ?? null,
            ciWatches: Object.values(this.ciWatches).map(
                ({ repo, runId, label, workflow, number, branch, url, startedAt }) => ({
                    repo,
                    runId,
                    label,
                    workflow,
                    number,
                    branch,
                    url,
                    startedAt,
                }),
            ),
            // The transcript's line on each self-compaction (PP-473): by the compaction entry it placed.
            selfCompactions: this.selfCompactions.map(({ entry, reason, before, after, cost, saving }) => ({ entry, reason, before, after, cost, saving })),
            selfCompacting: this.selfCompacting,
            // `/better`'s run with its progress, and its last result (PP-506): the rows above the box, and the box.
            better: this.#app.better.view(this.id, this.better),
            // The branch is read from the repository each time, so one Pi or a person switched to shows on the next update.
            branch: this.#readHead(),
        };

        for (const [key, value] of Object.entries(fields)) {
            const json = JSON.stringify(value);

            if (sentFields.get(key) === json) {
                delete fields[key];
            } else {
                sentFields.set(key, json);
            }
        }

        // Older browser code drops a queue that an update leaves out: it gets the queue with each update, as before.
        if ((client.protocol ?? 1) < 2) {
            fields.inbox = queue;
        }

        client.send("view", {
            full,
            // How many older entries are still to come, while the view comes in parts: none named, it came whole.
            ...(from > 0 ? { more: from } : {}),
            conversation: this.#app.conversationInfo(this),
            entries,
            ...(orderChanged || full ? { order } : {}),
            // Last, so that nothing that throws before the send leaves the server thinking the tab has these blocks.
            live: this.#liveFor(client, view.docs["pi.live"] as LiveState | undefined),
            agent: agentInfo(
                this.#app.models,
                agentState,
                this.#app.defaultCwd,
                this.#app.signInNeeded,
            ),
            stats: projectStats(view.docs["pi.usage"] as UsageState | undefined, view.entries),
            clients: [...new Set([...this.clients].map((each) => each.id))].length,
            viewers: [...new Set([...this.clients].map((each) => each.user.name))],
            // A system prompt's card (PP-560) shows its texts to the owner alone.
            approvals: this.#app.approvals
                .forConversation(this.id)
                .map((request) => (request.form?.type === "system-prompt" && client.user.role !== "owner" ? { ...request, form: withoutTexts(request.form) } : request)),
            ...fields,
        });
    }

    /** An entry's size as JSON, measured once, for the parts of a view. */
    #size(entry: ClientEntry): number {
        let size = this.#sizes.get(entry);

        if (size === undefined) {
            size = JSON.stringify(entry).length;
            this.#sizes.set(entry, size);
        }

        return size;
    }

    /**
     * Where the part of a view that ends before place `end` starts: the entries down from there that fit
     * `viewParts.bytes`, at least one that shows. 0 when all of them fit.
     */
    #partFrom(entries: readonly EntryRecord[], end: number): number {
        let bytes = 0;
        let shown = false;

        for (let index = end - 1; index >= 0; index--) {
            const projected = this.#entry(entries[index]!);

            if (projected === null) {
                continue;
            }

            const size = this.#size(projected);

            if (shown && bytes + size > viewParts.bytes) {
                return index + 1;
            }

            bytes += size;
            shown = true;
        }

        return 0;
    }

    /**
     * Where the entries this tab was sent start in the view now: 0 once its view came whole. Entries come after the last
     * and leave places as they were; a transcript read again (a compaction, a reset) puts that entry elsewhere, or leaves
     * it out, and then what it has now goes whole.
     */
    #partsFrom(client: Client, entries: readonly EntryRecord[]): number {
        const parts = client.parts;

        if (parts === undefined) {
            return 0;
        }

        const at =
            (entries[parts.from]?.id as unknown as number | undefined) === parts.id
                ? parts.from
                : entries.findIndex((entry) => (entry.id as unknown as number) === parts.id);

        if (at > 0) {
            parts.from = at;

            return at;
        }

        clearTimeout(parts.timer);
        client.parts = undefined;

        return 0;
    }

    /**
     * Send the tab the next older part of its view after `wait` ms, as an update, and so on until the view came whole: one
     * part at a time, each while little waits to go to the tab, so the server's loop serves others between them (PP-607).
     */
    #nextPart(client: Client, wait: number): void {
        const parts = client.parts;

        if (parts === undefined) {
            return;
        }

        clearTimeout(parts.timer);
        parts.timer = setTimeout(() => {
            parts.timer = undefined;
            const view = this.#view;

            // A tab that went, a new full view, or a room that closed: these parts are over.
            if (client.parts !== parts || view === undefined || !this.clients.has(client)) {
                return;
            }

            if ((client.backlog?.() ?? 0) > viewParts.waiting) {
                return this.#nextPart(client, 5);
            }

            const from = this.#partsFrom(client, view.entries);

            if (from > 0) {
                const next = this.#partFrom(view.entries, from);

                if (next === 0) {
                    client.parts = undefined;
                } else {
                    parts.from = next;
                    parts.id = view.entries[next]!.id as unknown as number;
                }
            }

            this.push(client, false);
            this.#nextPart(client, 0);
        }, wait);
        // Parts left keep nothing running: a server that stops lets its tabs go.
        parts.timer.unref();
    }

    /** The live run as tabs get it, projected once for each state of it. */
    #projectLive(live: LiveState | undefined): ClientLive {
        // The wait for a provider's limit is not in the run's documents: it comes from the app's limit gate.
        const wait = this.#app.limits.waitFor(Number(this.id));
        const limit = wait === undefined ? undefined : projectLimit(wait, this.#app.models.getProvider(wait.provider)?.name ?? wait.provider);
        // Nor is its own retry after its own server error (PP-583).
        const own = limit === undefined ? this.#app.limits.retrying(Number(this.id)) : undefined;
        const retrying = own === undefined ? undefined : { provider: own.provider, providerName: this.#app.models.getProvider(own.provider)?.name ?? own.provider, until: own.until, tries: own.tries };
        const key = limit === undefined && retrying === undefined ? "" : JSON.stringify([limit, retrying]);

        if (this.#live === undefined || this.#live.from !== live || this.#live.limit !== key) {
            const projected = projectLive(live);

            this.#live = {
                from: live,
                limit: key,
                projected: limit !== undefined ? { ...projected, limit } : retrying !== undefined ? { ...projected, retrying } : projected,
            };
        }

        return this.#live.projected;
    }

    /**
     * The live run for this client. One whose code takes protocol 3 gets the message as what changed since its last
     * update; older code, the whole message each time.
     */
    #liveFor(client: Client, state: LiveState | undefined): ClientLiveUpdate {
        const live = this.#projectLive(state);
        const generation = live.generation;
        const sent = client.liveBlocks;

        client.liveBlocks = generation?.message?.blocks;

        if (generation?.message === undefined || sent === undefined || (client.protocol ?? 1) < 3) {
            return live;
        }

        return {
            ...live,
            generation: {
                ...generation,
                message: liveMessageDelta(sent, generation.message.blocks),
            },
        };
    }

    /** The queue as its rows show it: each message's start, who sent it, and the subagents a message of reports is from. */
    #inbox(items: InboxItem[]) {
        const waiting = new Set<number>();
        const rows = items.map((item) => {
            const id = item.id as unknown as number;

            waiting.add(id);

            if (item.mode === "write") {
                const command = String(
                    (item.entry.data as { command?: unknown } | undefined)?.command ?? "",
                );

                // A `!` command, or an extension command's card written while Pi works.
                return {
                    id,
                    mode: item.mode,
                    ...(item.entry.kind === SHELL_ENTRY
                        ? { text: cutQueued(`$ ${command}`) }
                        : item.entry.kind === COMMAND_ENTRY
                          ? { text: cutQueued(`/${command}`) }
                          : {}),
                };
            }

            let queued = this.#queued.get(id);

            if (queued === undefined) {
                const text = queuedText(item.content);

                queued = { text: cutQueued(text), reports: reportNames(text) };
                this.#queued.set(id, queued);
            }

            const submitter = this.#app.attribution.submitterOf(id, this);

            return {
                id,
                mode: item.mode,
                text: queued.text,
                ...submitter,
                // A person's message is not one of reports, whatever it starts with.
                ...(submitter.by === undefined && queued.reports !== undefined
                    ? { reports: queued.reports }
                    : {}),
            };
        });

        for (const id of this.#queued.keys()) {
            if (!waiting.has(id)) {
                this.#queued.delete(id);
            }
        }

        return rows;
    }

    /**
     * Update the peek tiles and the cards that show this conversation soon: at most once every `PEEK_MS`, and only for
     * tabs whose tile or card changed.
     */
    schedulePeek(): void {
        if (this.#peekTimer !== undefined || (this.peekers.size === 0 && this.talkers.size === 0)) {
            return;
        }

        this.#peekTimer = setTimeout(() => {
            this.#peekTimer = undefined;
            const summary = this.peekers.size === 0 ? undefined : this.peek();

            if (summary !== undefined) {
                // Made JSON once a beat for every tab that shows the tile (PP-727), as the talks and the session list.
                const json = encodeEvent("peek", summary);

                for (const client of this.peekers) {
                    this.#sendPeek(client, summary, json);
                }
            }

            const talk = this.talkers.size === 0 ? undefined : this.talk();

            if (talk !== undefined && this.#sendTalks([...this.talkers], talk)) {
                // A tab that did not keep up gets what changed meanwhile, folded, once it has taken what it had.
                this.schedulePeek();
            }
        }, PEEK_MS);
        this.#peekTimer.unref();
    }

    /** Send one talker the conversation now, whole, as its card starts showing it. */
    pushTalk(client: Client): void {
        const talk = this.talk();

        if (talk !== undefined) {
            this.#talkSent.delete(client);
            this.#sendTalks([client], talk, true);
        }
    }

    /**
     * Each talker gets what changed since what it has (PP-715): a tab of `TALK_OPS_PROTOCOL` as Chord's delta ops (whole
     * when they would be larger), an older tab the items only when they changed and what Pi writes now only when that
     * did. Tabs that have the same are diffed once, and each update is made JSON once. A tab that has more than
     * `TALK_BACKLOG` not taken yet is held (`now` sends anyway). Answers whether one was held.
     */
    #sendTalks(clients: readonly Client[], talk: TalkSummary, now = false): boolean {
        let value = this.#talkValues.get(talk);

        if (value === undefined) {
            value = { items: talk.items, start: talk.start, live: talk.live };
            this.#talkValues.set(talk, value);
        }

        const made = new Map<TalkValue | undefined, { payload: unknown; json: string; kind: "talk.whole" | "talk.ops" | "talk.live" } | null>();
        const madeOld = new Map<TalkValue | undefined, { payload: unknown; json: string; kind: "talk.whole" | "talk.live" } | null>();
        let held = false;

        for (const client of clients) {
            if (!now && (client.backlog?.() ?? 0) > TALK_BACKLOG) {
                countWork("talk.held");
                held = true;
                continue;
            }

            const had = this.#talkSent.get(client);
            const byOps = (client.protocol ?? 1) >= TALK_OPS_PROTOCOL;
            const cache = byOps ? made : madeOld;

            if (!cache.has(had)) {
                cache.set(had, byOps ? this.#talkOps(talk.conversationId, had, value) : this.#talkWhole(talk.conversationId, had, value));
            }

            const update = cache.get(had);

            this.#talkSent.set(client, value);

            if (update !== null && update !== undefined) {
                countWork(update.kind);
                countWork("talk.bytes", update.json.length);
                countWork("send:talk");
                client.send("talk", update.payload, update.json);
            }
        }

        return held;
    }

    /** The update from `had` to `value` as ops: the whole conversation for a tab that has none, nothing when it is the same. */
    #talkOps(conversationId: ConversationId, had: TalkValue | undefined, value: TalkValue) {
        const whole = () => {
            const payload = { conversationId, ...value };

            return { payload, json: encodeEvent("talk", payload), kind: "talk.whole" as const };
        };

        if (had === undefined) {
            return whole();
        }

        if (had === value) {
            return null;
        }

        countWork("talk.diff");
        // A conversation is strict JSON (`talkOf` leaves out what it does not have, never undefined).
        const ops = diffRevisions(had as unknown as JsonValue, value as unknown as JsonValue);

        if (ops.length === 0) {
            return null;
        }

        if (ops[0]![0] === "r") {
            return whole();
        }

        const payload = { conversationId, ops };

        return { payload, json: encodeEvent("talk", payload), kind: "talk.ops" as const };
    }

    /** The update from `had` to `value` for a tab below `TALK_OPS_PROTOCOL`: the items when they changed, else what Pi writes now. */
    #talkWhole(conversationId: ConversationId, had: TalkValue | undefined, value: TalkValue) {
        const json = this.#talkJsonOf(value);
        const was = had === undefined ? undefined : this.#talkJsonOf(had);

        if (was?.items === json.items && was.live === json.live) {
            return null;
        }

        const payload = was?.items === json.items ? { conversationId, live: value.live } : { conversationId, ...value };

        return { payload, json: encodeEvent("talk", payload), kind: was?.items === json.items ? ("talk.live" as const) : ("talk.whole" as const) };
    }

    #talkJsonOf(value: TalkValue): { items: string; live: string } {
        let json = this.#talkJson.get(value);

        if (json === undefined) {
            json = { items: JSON.stringify(value.items), live: JSON.stringify(value.live) };
            this.#talkJson.set(value, json);
        }

        return json;
    }

    /**
     * This session's conversation as a card shows it (PP-712): its newest items, from the newest entries, cheap however
     * long the session is.
     */
    talk(): TalkSummary | undefined {
        const view = this.#view;

        if (view === undefined) {
            return undefined;
        }

        // What a card shows follows only the view (its entries, and the live run in its documents), which is a new object
        // with each change: worked out once for it, however many tabs start showing it (PP-715).
        if (this.#talkMemo?.view === view) {
            return this.#talkMemo.talk;
        }

        countWork("talk.compute");
        const recent: ClientEntry[] = [];
        let index = view.entries.length - 1;

        for (; index >= 0 && recent.length < TALK_ENTRIES; index--) {
            const projected = this.#entry(view.entries[index]!);

            if (projected !== null) {
                recent.push(projected);
            }
        }

        recent.reverse();

        // Its start shows only when the first entry is the conversation's own, not a compaction's summary of what was before.
        const whole = index < 0 && recent[0]?.kind !== "compaction" && recent[0]?.kind !== "reset";

        const talk = { conversationId: this.id, ...talkOf(recent, this.#projectLive(view.docs["pi.live"] as LiveState | undefined), whole) };

        this.#talkMemo = { view, talk };

        return talk;
    }

    /** Send one peeker the tile now, as it starts showing it. */
    pushPeek(client: Client): void {
        const summary = this.peek();

        if (summary !== undefined) {
            this.#peekSent.delete(client);
            this.#sendPeek(client, summary, encodeEvent("peek", summary));
        }
    }

    #sendPeek(client: Client, summary: PeekSummary, json: string): void {
        if (this.#peekSent.get(client) === json) {
            return;
        }

        this.#peekSent.set(client, json);
        countWork("send:peek");
        client.send("peek", summary, json);
    }

    /** This session as a peek tile shows it, from the newest few entries: cheap however long the session is. */
    peek(): PeekSummary | undefined {
        const view = this.#view;

        if (view === undefined) {
            return undefined;
        }

        countWork("peek.compute");
        const recent: ClientEntry[] = [];

        for (let index = view.entries.length - 1; index >= 0; index--) {
            const projected = this.#entry(view.entries[index]!);

            if (projected !== null) {
                recent.push(projected);

                if (recent.length === PEEK_ENTRIES) {
                    break;
                }
            }
        }

        const approvals = this.#app.approvals.all();
        const waiting = new Set(
            approvals
                .filter((request) => request.conversationId !== this.id)
                .map((request) => request.conversationId),
        );

        return {
            conversationId: this.id,
            lines: peekLines(
                recent.reverse(),
                this.#projectLive(view.docs["pi.live"] as LiveState | undefined),
            ),
            // The subagents at work here, as the subagents bar lists them: the tile rows get what each does from
            // their own peeks, which the tab asks for while the rows are on its screen.
            agents: Object.entries(this.subagents)
                .filter(
                    ([, record]) =>
                        this.#app.isBusy(record.conversationId) ||
                        waiting.has(record.conversationId),
                )
                .sort(([, a], [, b]) => (b.askedAt ?? 0) - (a.askedAt ?? 0))
                .map(([name, record]) => ({
                    name,
                    conversationId: record.conversationId,
                    ...(record.asked === undefined ? {} : { asked: record.asked }),
                    ...(record.askedAt === undefined ? {} : { askedAt: record.askedAt }),
                    ...(record.step === undefined ? {} : { step: record.step }),
                })),
            // Its own calls waiting for someone; for a session, its subagents' too, as they make the session wait.
            approvals: approvals
                .filter(
                    (request) =>
                        request.conversationId === this.id ||
                        this.#app.rootOf(request.conversationId) === this.id,
                )
                .map((request) => ({
                    id: request.id,
                    conversationId: request.conversationId,
                    tool: request.tool,
                    subject: request.subject.slice(0, PEEK_SUBJECT),
                    reason: request.reason.slice(0, PEEK_REASON),
                    ...(request.requestedBy === undefined
                        ? {}
                        : { requestedBy: request.requestedBy }),
                    ...(request.allowedBy === undefined ? {} : { allowedBy: request.allowedBy }),
                    // The step its answer names (PP-729).
                    ...(request.step === undefined ? {} : { step: request.step }),
                })),
        };
    }

    /** Is this person here, in any tab? */
    has(userId: string): boolean {
        for (const client of this.clients) {
            if (client.user.id === userId) {
                return true;
            }
        }

        return false;
    }

    /**
     * The people here: the holders of this session's reference (PP-732), one row per person however many tabs and
     * devices they have open, and where each is typing.
     */
    presence(): { conversationId: ConversationId; people: Person[] } {
        const people: Person[] = this.#app.references.people(sessionRef(this.id));

        for (const person of people) {
            const typing = this.#typing.get(person.id);

            if (typing !== undefined) {
                person.typing = typing.where;
            }
        }

        return { conversationId: this.id, people };
    }

    /** Who is here, to the tabs here: the session's holders, so a tab whose link dropped hears nothing more. */
    pushPresence(): void {
        const presence = this.presence();

        for (const client of this.#app.references.holders(sessionRef(this.id))) {
            client.send("presence", presence);
        }
    }

    /** Someone started, kept, or stopped typing. Only changes are sent; a renewal just extends the timer. */
    setTyping(userId: string, where: TypingPlace | null): void {
        const current = this.#typing.get(userId);

        clearTimeout(current?.timer);

        if (where === null) {
            if (current === undefined) {
                return;
            }

            this.#typing.delete(userId);
        } else {
            const timer = setTimeout(() => {
                this.#typing.delete(userId);
                this.pushPresence();
            }, TYPING_MS);

            timer.unref();
            this.#typing.set(userId, { where, timer });

            if (current?.where === where) {
                return;
            }
        }

        this.pushPresence();
    }

    keepOpen(): void {
        clearTimeout(this.#closeTimer);
        this.#closeTimer = undefined;
    }

    /** Close shortly after the last client (and peeker) leaves, so a reload does not rebuild the view. */
    closeLater(onClose: () => void): void {
        clearTimeout(this.#closeTimer);
        this.#closeTimer = setTimeout(() => {
            if (this.clients.size === 0 && this.peekers.size === 0 && this.talkers.size === 0) {
                this.close();
                onClose();
            }
        }, 30_000);
        // Waiting to close keeps nothing running: a server that stops (its tabs leaving as it goes) exits at once.
        this.#closeTimer.unref();
    }

    close(): void {
        clearTimeout(this.#timer);
        clearTimeout(this.#closeTimer);
        clearInterval(this.#headTimer);
        clearTimeout(this.#peekTimer);
        this.#peekTimer = undefined;

        for (const state of this.#typing.values()) {
            clearTimeout(state.timer);
        }

        this.#typing.clear();
        void this.#watch?.stop();
        this.#watch = undefined;
        this.#view = undefined;
        this.#projected.clear();
        this.#queued.clear();
    }
}
