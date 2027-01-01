/**
 * Pi Pocket's own durable documents. They live next to the transcripts in the same storage and change in the same
 * commits, so a crash never leaves them disagreeing with the conversation.
 *
 * Kinds are part of the stored data: rename one and old sessions lose it.
 */
import type { ContextPolicy } from "./context-policy.ts";
import type { SubagentDefaults } from "./subagent-defaults.ts";
import type { PiLink } from "./pi-handoff.ts";
import type { ReviewMeta } from "./review.ts";
import type { ReviewLoopState } from "./review-loop.ts";
import {
    type CheckpointInfo,
    type ConversationId,
    defineDoc,
    defineDocFamily,
    type EntryId,
    type TaskId,
} from "@earendil-works/pi-durable";
import type { Repeat } from "./when.ts";
import type { Worktree } from "./worktrees.ts";

/**
 * Every document here keeps only its current value, so its stored history is one base and the deltas after it, and a
 * cold read replays them all: without a new base now and then, a busy one (spend, the sessions list) replays tens of
 * thousands. Writing a base drops the revisions before it. Not part of the stored semantics, so safe to change
 * (pi-pocket cfe0ddc).
 */
export const rebased = {
    checkpointWhen: (_value: unknown, _ops: unknown, info: CheckpointInfo) => info.deltasSinceBase >= 64,
};

/** A group of sessions: what it is (`project:PP`), what the list calls it, and the session's part in it. */
export type SessionGroup = { id: string; title: string; role: "lead" | "task" };

export type SessionMeta = {
    title?: string;
    cwd: string;
    createdAt: number;
    updatedAt: number;
    createdBy?: string;
    archived?: boolean;
    /** The session this one was forked from, and the last entry it inherited; no entry: forked before the first message. */
    forkedFrom?: { id: number; entryId?: number };
    /** The session that started this one (`linked-sessions.ts`): a link only, which gives no access and owns nothing. */
    linkedFrom?: { id: number };
    /** The most Pi may spend here, in dollars, subagents included. */
    budget?: number;
    /** The git worktree the session works in, when it has one of its own. */
    worktree?: Worktree;
    /** The session of Pi's in the terminal this one continues, and how many messages its file had then. */
    fromPi?: { session: string; count: number };
    /**
     * How many messages and new sessions this session may send other sessions in an hour (`session-control.ts`):
     * a number, or null for no limit. Absent: the owner's setting for all sessions.
     */
    sendLimit?: number | null;
    /** When this session compacts by itself (`auto-compact.ts`): a percentage of the context, or "full". Absent: the setting for all. */
    compactAt?: number | "full";
    /** How long this session's prompt cache lasts (`cache-retention.ts`): short or long. Absent: the setting for all. */
    cacheRetention?: "short" | "long";
    /** What of the wiki, secrets, and skills goes into this session's prompt (`context-policy.ts`). Absent: the setting for all. */
    contextPolicy?: Partial<ContextPolicy>;
    /** The model and thinking level Pi starts this session's subagents on (`subagent-defaults.ts`). Absent: the setting for all. */
    subagentDefaults?: SubagentDefaults;
    /** Whether the secrets' values are hidden in this session's output (`secrets.ts`, PP-657). Absent: the owner's setting. */
    redactSecrets?: boolean;
    /** Who thinks in this session's voice calls (`voice.ts`): work, chat, or think. Absent: Settings › Voice's mode. */
    voiceMode?: "work" | "chat" | "think";
    /** The run model for this session's `browser_run`: "session" or a Jev model's OpenRouter id. Absent: the owner's. */
    browserRunModel?: string;
    /** Stealth in this session's Pi's browser (PP-665, `browser.sessionStealth`), its subagents' too. Absent: `browser.stealth`. */
    browserStealth?: boolean;
    /** The "Wiki capture" session (`para-capture.ts`): captures of the others run there. */
    wikiCapture?: boolean;
    /** Where the session went in Pi on a machine, and how far the two agree (`pi-handoff.ts`). */
    piLink?: PiLink;
    /**
     * The id of the person whose PiP this is: their assistant, which looks after their other sessions (`pip.ts`). PiP is
     * kept out of the session list; an older Pi Pocket, which does not know this field, lists it as a session.
     */
    pip?: string;
    /**
     * A group the session belongs to, set by an extension (a project's team: its main session and task sessions). The
     * list shows a group's sessions together, folded in Recent, and in a tab of their own.
     */
    group?: SessionGroup;
    /**
     * Settled by hand or by an extension (a task session whose run ended), or kept active by hand (Un-settle), and when.
     * The list settles a session that sat idle for a day on its own; activity after `at` (`updatedAt`) brings it back.
     */
    settle?: { state: "settled" | "active"; at: number; reason?: string };
    /** The plan Pi reported here (PP-742, `step-plans.ts`): its steps, how many are done, and when it said so. */
    plan?: StepPlan;
};

/**
 * A plan as Pi said it (PP-742, Kurowire's `Plan`, `shapes.ts`): its steps in order, each in a few words, the first
 * `done` of them done, and when it last said how far it is. Nothing more than Pi said of it: never a guess.
 */
export type StepPlan = { steps: string[]; done: number; at: number };

/** The catalogue of user-facing sessions: ownerless conversations created by the app. Subagents are not listed. */
export const SessionsDoc = defineDoc<{ items: Record<string, SessionMeta> }>({
    kind: "pocket.sessions",
    version: 1,
    ...rebased,
    scope: "session",
    initial: () => ({ items: {} }),
});

/**
 * A session the owner removed (`session-remove.ts`, PP-573): out of the app, its files gone (`done`), and its rows in
 * the database until a cleanup at a start purges them (`purged`; `kept`: the purge left them, as a conversation that
 * stays needs them). `conversations`: the session and the subagents the app knew of; the purge finds the rest.
 */
export type RemovedSession = {
    title?: string;
    cwd: string;
    conversations: number[];
    by: string;
    at: number;
    worktree?: Worktree;
    done?: number;
    /** What could not go, and why. */
    left?: string[];
    purged?: number;
    kept?: number;
};

export const DeletedDoc = defineDoc<{ items: Record<string, RemovedSession> }>({
    kind: "pocket.deleted",
    version: 1,
    ...rebased,
    scope: "session",
    initial: () => ({ items: {} }),
});

/** Favorite working folders in shortcut order, private to each person and shared by their devices. */
export const FolderFavoritesDoc = defineDoc<{ users: Record<string, string[]> }>({
    kind: "pocket.folder-favorites",
    version: 1,
    ...rebased,
    scope: "session",
    initial: () => ({ users: {} }),
});

/**
 * Artifacts each person keeps as pages (PP-370), in their rail's order: the conversation the artifact is in (a session or
 * one of its subagents), and the artifact's id. Private to each person and shared by their devices (`kept-pages.ts`).
 */
export type KeptPage = { conversation: number; artifact: string };

export const KeptPagesDoc = defineDoc<{ users: Record<string, KeptPage[]> }>({
    kind: "pocket.kept-pages",
    version: 1,
    ...rebased,
    scope: "session",
    initial: () => ({ users: {} }),
});

/** One person's folder groups in the session list (PP-76): the groups in their order, and each session's group. */
export type SessionGroupsOf = { groups: { id: string; name: string; pinned: boolean; folded: boolean; usedAt?: number }[]; members: Record<string, string> };

export const SessionGroupsDoc = defineDoc<{ users: Record<string, SessionGroupsOf> }>({
    kind: "pocket.session-groups",
    version: 1,
    ...rebased,
    scope: "session",
    initial: () => ({ users: {} }),
});

/**
 * Who wrote each user message, by entry id. `requesters` holds, for a message no person wrote (a parent's message to
 * its subagent), whose work it is: the person the parent worked for then. `requests` is unused.
 */
export const AuthorsDoc = defineDoc<{
    requests: Record<string, string>;
    entries: Record<string, string>;
    requesters?: Record<string, string>;
}>({
    kind: "pocket.authors",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: () => ({ requests: {}, entries: {} }),
});

/** `openui`: an interactive answer in OpenUI Lang, drawn by the Intelligent UI frame (`http/artifacts.ts`). */
export type ArtifactType = "html" | "markdown" | "svg" | "openui";

export type ArtifactVersion = {
    version: number;
    /** The tool task that wrote it; a replayed call finds its version instead of writing another. */
    taskId: TaskId;
    /**
     * The call within that task. One codemode task makes many calls; versions from before this field match on the task
     * alone.
     */
    callId?: string;
    size: number;
    createdAt: number;
    /** Shown in the chat above Pi's reply, in the app's theme (PP-255, `inline-artifact.ts`): an HTML version only. */
    inline?: true;
};

export type ArtifactMeta = {
    title: string;
    type: ArtifactType;
    versions: ArtifactVersion[];
};

/**
 * The artifacts of one conversation, newest version last. Bodies live in `ArtifactBodyDoc`. `ended`: the last version
 * of each deleted artifact (`artifact-delete.ts`), so its id starts again after it.
 */
export const ArtifactsDoc = defineDoc<{ items: Record<string, ArtifactMeta>; ended?: Record<string, number> }>({
    kind: "pocket.artifacts",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: () => ({ items: {} }),
});

/** One artifact version's content, keyed `<artifactId>@<version>`. */
export const ArtifactBodyDoc = defineDocFamily<{ content: string }, { content: string }>({
    kind: "pocket.artifact-body",
    version: 1,
    ...rebased,
    family: true,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: (seed) => ({ content: seed.content }),
});


export type SubagentRecord = {
    conversationId: ConversationId;
    /** Answers already reported to the parent: several messages can end in one answer, reported once. */
    reported: EntryId[];
    /** What the parent asked it last, the start of it, and when. */
    asked?: string;
    askedAt?: number;
    /**
     * When it last answered, or failed to (`failed`), what the parent asked, or, once it failed, a person's own message to
     * it; and why it failed, or that it was stopped.
     */
    answeredAt?: number;
    failed?: boolean;
    error?: string;
    /**
     * The failure a person dealt with (seen, or dismissed), by its `answeredAt`: it needs nobody now. A later failure has
     * a later time, so it needs them again.
     */
    dealtAt?: number;
    /** A model the owner allowed on a card for this subagent alone (PP-281): work may go to it there. */
    approvedModel?: string;
    /** What it reviews, when the `review` tool started it (PP-357): the card's title, and what posting it needs. */
    review?: ReviewMeta;
    /**
     * The compaction before the newest work its cache had gone cold for (PP-511, `cold-subagent.ts`), by the reporter
     * that delivers that work: its context before and after, how long it had been idle, what it cost and saved; or why
     * it failed, or that it had nothing old enough to compact. The send waits for it, and says it.
     */
    compacted?: ColdCompacted;
    /**
     * It is compacting itself after its work (PP-513, `cold-subagent.ts`), by the reporter that delivered that work: its
     * summary turn, then the compaction. Work sent meanwhile waits for it to end, then goes.
     */
    finishing?: { reporter: number; at: number };
    /**
     * The stall watch's marks (PP-570, `stall-facts.ts`): since when it made no progress, and whether its parent was told
     * of this quiet spell, and its call stopped for it. A spell with progress after it starts over.
     */
    stall?: { since: number; told?: true; stopped?: true };
    /** How often the watch stopped its work for the message sent at `askedAt`: `STALL.maxStops` at most, then a person decides. */
    stops?: { askedAt: number; count: number };
    /**
     * The step it said it is at (PP-600, after pi-pocket 0.33's `team step`): one line, when it said so, and when it
     * expects to be done (`eta`, a time), if it knew. New work clears it.
     */
    step?: { text: string; at: number; eta?: number };
    /** The plan it reported (PP-742, `step-plans.ts`): it stays with the subagent across its work, until it says another. */
    plan?: StepPlan;
    /**
     * A file another subagent of its parent at work changed too, within the hour (PP-600, after pi-pocket 0.33's same-file
     * note): the file as its folder names it, the other's name, and when. The parent was told once. New work clears it.
     */
    overlap?: { file: string; with: string; at: number };
    /**
     * The git worktree it was spawned in (`worktree: true`, PP-600): its folder (a place) and branch, which its reports
     * name. Never removed without a person.
     */
    worktree?: { folder: string; branch: string };
};

/** What became of compacting a subagent before work (PP-511): done, nothing to compact, or failed. */
export type ColdCompacted = { reporter: number; before: number; idleMs: number } & (
    | { after: number; cost: number; saving: number }
    | { nothing: true }
    | { error: string }
);

/** A subagent's report waiting to go to its parent: all those waiting go together, as one message. */
export type PendingReport = { name: string; text: string };

/**
 * A subagent that left its session's registry, idle too long (PP-515, `subagent-retire.ts`): its conversation is kept,
 * and opens from the subagents bar's Retired list or by link. `idleSince`: its last message or answer before then.
 */
export type RetiredSubagent = {
    name: string;
    conversationId: ConversationId;
    retiredAt: number;
    idleSince: number;
    asked?: string;
};

/** The name a subagent conversation has, or had, in its parent's subagents: a retired one's too. */
export function subagentNameOf(
    doc: { agents?: Readonly<Record<string, { conversationId: ConversationId }>>; retired?: readonly RetiredSubagent[] } | null | undefined,
    id: ConversationId,
): string | undefined {
    const named = Object.entries(doc?.agents ?? {}).find(([, record]) => record.conversationId === id)?.[0];

    return named ?? doc?.retired?.findLast((each) => each.conversationId === id)?.name;
}

/** A conversation's named background subagents, and the reporter task of each message sent to them. */
export const SubagentsDoc = defineDoc<{
    agents: Record<string, SubagentRecord>;
    reporters: Record<string, TaskId>;
    /** Reports not yet sent to the parent. */
    outbox?: PendingReport[];
    /** The task sending them, while there is one. */
    courier?: TaskId;
    /** The stall watch (PP-570), while subagents are at work. */
    stallWatch?: TaskId;
    /**
     * The batch taken from the outbox, kept until it has left the parent's queue, with the request id it goes with: a
     * courier that stops before then leaves it to the next, which sends it again under that id, so it goes once.
     */
    sending?: {
        request: string;
        reports: PendingReport[];
        /** A person took it out of the parent's queue (the queue's ×, or Stop): it is gone, not sent again. */
        discarded?: true;
    };
    /** How many batches went so far, for their request ids. */
    batches?: number;
    /**
     * Why the reports wait, while a spend limit holds them back: the parent would start a turn for them that its
     * session, or whoever pays there, may not pay for. They go when the limit is raised.
     */
    held?: string;
    /** An earlier build's names of the batch in the queue: no longer written, and cleared where found. */
    delivering?: string[];
    /** Subagents retired from `agents`, oldest first (PP-515): their conversations are kept, and stay this session's. */
    retired?: RetiredSubagent[];
}>({
    kind: "pocket.subagents",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    // A fork starts without subagents: they belong to the conversation that spawned them.
    fork: "initial",
    initial: () => ({ agents: {}, reporters: {} }),
});

export type ChatMessage = {
    /** Made from the client's request id, so a retried send does not post twice. */
    id: string;
    userId: string;
    /** The sender's name when sent, for people removed since. */
    name: string;
    text: string;
    at: number;
    /** "event": a line of activity ("Alex stopped the run"), not something someone wrote. */
    kind?: "event";
    /** People named with `@Name` in the text. */
    mentions?: string[];
    /** A transcript message this one discusses. */
    quote?: { entryId: number; text: string };
};

/** The people's side chat in one conversation, oldest first, with activity lines. Pi does not see it. */
export const ChatDoc = defineDoc<{ messages: ChatMessage[] }>({
    kind: "pocket.chat",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: () => ({ messages: [] }),
});

/** Messages a chat keeps; older ones drop off. */
export const CHAT_LIMIT = 500;

/** Emoji reactions to transcript entries: entry id → emoji → user ids. */
export const ReactionsDoc = defineDoc<{ entries: Record<string, Record<string, string[]>> }>({
    kind: "pocket.reactions",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: () => ({ entries: {} }),
});

export type Pin = {
    /** `e<entryId>` or `c<chatId>`: pinning the same thing again unpins it. */
    id: string;
    entryId?: number;
    chatId?: string;
    /** A snippet of what was pinned, taken when pinned. */
    text: string;
    /** Who wrote the pinned message: a person's name or "Pi". */
    author: string;
    by: string;
    at: number;
};

/** Pinned messages of one conversation, newest last. */
export const PinsDoc = defineDoc<{ items: Pin[] }>({
    kind: "pocket.pins",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: () => ({ items: [] }),
});

export type Notes = { text: string; rev: number; by?: string; at?: number };

/** One shared notes page per conversation. `rev` rises with every save, so two editors cannot overwrite each other unseen. */
export const NotesDoc = defineDoc<Notes>({
    kind: "pocket.notes",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: () => ({ text: "", rev: 0 }),
});

export type Turns = { on: boolean; driver?: string; asks: string[] };

/** Take turns: while on, only the driver sends to Pi or changes its settings. */
export const TurnsDoc = defineDoc<Turns>({
    kind: "pocket.turns",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ on: false, asks: [] }),
});

/** `ask`: the call waited for an answer to an extension's question (`host.ask`), answered or declined. */
export type Decision = { allow: boolean; by: string; userId: string; at: number; ask?: true };

/** Who allowed or denied each tool call Lancet Guard asked about, by tool call id. */
export const DecisionsDoc = defineDoc<{ calls: Record<string, Decision> }>({
    kind: "pocket.decisions",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: () => ({ calls: {} }),
});

/** The text a subagent report starts with; the UI renders these as report cards. */
export const REPORT_PREFIX = "[subagent ";

/** Why a subagent that was stopped did not answer, in its report and its record. */
export const STOPPED = "stopped before it answered";

/** Plan mode: while on, Pi reads and proposes, and anything that would change something is blocked. */
export const PlanDoc = defineDoc<{ on: boolean; by?: string; at?: number }>({
    kind: "pocket.plan",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: () => ({ on: false }),
});

/** What the wiki's remote embeddings cost so far: dollars, tokens, requests, and since when it was counted. */
export type WikiSpend = { cost: number; tokens: number; requests: number; since: number };

/** One day's voice, in seconds. */
export type VoiceDay = { call: number; dictation: number };

/**
 * What Pi spent for each person, in dollars: the work goes to whoever asked for it. `counted` is how much of each
 * conversation's spend is in `people` already, so every dollar is counted once, also across restarts.
 */
export const SpendDoc = defineDoc<{
    people: Record<string, number>;
    counted: Record<string, number>;
    /** The wiki's search by meaning: its remote embeddings (indexing pages, and queries), nobody's in particular. */
    wiki?: WikiSpend;
    /**
     * The part of `people` and `counted` spent on the team server's accounts (PP-73): the team server counts it against
     * the role's team spend limit, so the role's own monthly cap leaves it out.
     */
    team?: Record<string, number>;
    teamCounted?: Record<string, number>;
    /** Seconds of voice with the ChatGPT sign-in (PP-185) by day (`YYYY-MM-DD`, the server's): calls and Codex dictation. */
    voice?: Record<string, VoiceDay>;
    /** Images made with the ChatGPT sign-in (PP-275) by day (`YYYY-MM-DD`): the plan pays for them, so a count. */
    images?: Record<string, number>;
    /** Self-compactions (PP-473, `self-compact.ts`): how many, what they cost and saved in all, and the newest ones. */
    selfCompactions?: { count: number; cost: number; saved: number; recent: SelfCompaction[] };
    /**
     * The cache keeper (PP-209, `cache-keeper.ts`): warm requests sent while a tool ran, what they cost, and what they
     * saved in all (the misses they avoided less their cost, `WarmSettlement`). Their cost is in `people` and `counted`
     * too, as the conversation's usage.
     */
    cacheWarms?: { count: number; cost: number; saved: number; calls: number };
}>({
    kind: "pocket.spend",
    version: 1,
    ...rebased,
    scope: "session",
    initial: () => ({ people: {}, counted: {} }),
});

/**
 * The extensions' commands one person ran here, keyed by the person's id: each request id with its task, oldest first.
 * A request sent again, also after a restart, finds its task. A fork starts without them.
 */
export const CommandRequestsDoc = defineDocFamily<{ items: Record<string, number> }, null>({
    kind: "pocket.extension-command-request",
    version: 1,
    ...rebased,
    family: true,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ items: {} }),
});

/**
 * The `!` commands people started here, by request id (`user:request`), oldest first: a request sent again after its
 * reply was lost runs its command once, also across a restart. A fork starts without them.
 */
export const ShellRequestsDoc = defineDoc<{ items: Record<string, number> }>({
    kind: "pocket.shell-requests",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ items: {} }),
});

export type Schedule = {
    /** Short and stable: what people and Pi use to cancel it. */
    id: string;
    /** What was asked for, as shown in the list. */
    text: string;
    /** What Pi gets: the text marked as scheduled, with who set it when several people use this server. */
    content: string;
    /** When it goes out next. */
    next: number;
    every?: Repeat;
    /** The time zone its clock times are in. */
    zone: string;
    /** Who set it; absent when Pi did. */
    by?: string;
    /** For one Pi set up: whom Pi worked for then. It goes out as Pi's, but as their work. */
    requestedBy?: string;
    createdAt: number;
    /** How many times it went out: each time sends with its own request id, so a restart never sends one twice. */
    runs: number;
    /** The durable task that sends it. */
    taskId: TaskId;
    /** Set by the same call already, when a tool call is replayed: its `taskId:callId`. */
    key?: string;
    /** Times a repeat skipped because its last message still waited in the queue (PP-571), and the newest. */
    skipped?: number;
    skippedAt?: number;
    /** Times a repeat skipped because a spend limit held it back (PP-596), and the newest. */
    spendSkipped?: number;
    spendSkippedAt?: number;
    /** Paused (PP-574): it sends nothing until resumed. When, and by whom (`pi` for Pi's tool). */
    paused?: { at: number; by: string };
    /** Summarize everything before the message it sent last, before each sending (PP-574, `schedules.ts`). */
    compactBefore?: true;
    /** While this schedule compacts: another schedule of the session does not compact meanwhile. */
    compacting?: true;
};

/** Messages that go to Pi later, or on repeat. A fork starts without them: they belong to who set them up. */
export const ScheduleDoc = defineDoc<{ items: Record<string, Schedule> }>({
    kind: "pocket.schedules",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ items: {} }),
});

/** One `host.sessions.start` call of an extension (PP-380): the session it made, and the person it acted for. */
export type ExtensionSessionCall = { at: number; conversationId?: number; by?: string };

/**
 * The `host.sessions.start` calls made from a conversation, by the hash of their key (`extension-sessions.ts`): a repeat
 * of a key finds the session its first call made. Kept to the newest 1000, 30 days at most.
 */
export const ExtensionSessionCallsDoc = defineDoc<{ items: Record<string, ExtensionSessionCall> }>({
    kind: "pocket.extension-session-calls",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ items: {} }),
});

/** The last check of a goal: whether it passed, its exit code, and the end of its output. */
export type GoalCheck = { passed: boolean; code: number; at: number; tail: string };

/**
 * "Done when": Pi keeps working until a check command passes, up to `max` checks. `counted` holds the generation
 * tasks whose answer was checked already, so an answer replayed after a restart is not counted twice.
 */
export type Goal = {
    command: string;
    by: string;
    max: number;
    tries: number;
    status: "working" | "met" | "gave-up";
    last?: GoalCheck;
    counted: string[];
};

export const GoalDoc = defineDoc<{ goal?: Goal }>({
    kind: "pocket.goal",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({}),
});

/** One part of a Getting started guide (PP-235): what it is, and whether it is done. */
export type GuideItem = { text: string; done: boolean };

/**
 * A session's Getting started checklist (`extensions/onboarding.ts`, the `guide` tool): the parts the person picked, each
 * ticked as Pi finishes it; `finished` once Pi closed the guide. The checklist bar under the session's header shows it.
 */
export const GuideDoc = defineDoc<{ items: GuideItem[]; finished?: boolean }>({
    kind: "pocket.guide",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ items: [] }),
});


/** A GitHub Actions run a conversation watches (`extensions/ci-watch.ts`): the task that looks at it, and what it is. */
export type CiWatch = {
    taskId: number;
    repo: string;
    runId: number;
    /** The workflow, its run number, and the branch: `Build APK #42 on master`. */
    label: string;
    workflow: string;
    number: number;
    branch: string;
    url: string;
    startedAt: number;
};

/** The runs a conversation watches, by `repo#runId`. Removing one stops its task at its next look. Forks start empty. */
/** Review's checkpoint and unsent comments (PP-358, `review-loop.ts`): with the session, and a fork takes them along. */
export const ReviewLoopDoc = defineDoc<ReviewLoopState>({
    kind: "phone.review-loop",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "current",
    initial: () => ({ comments: [] }),
});

/**
 * Why a session compacted itself (PP-473): Pi chose to (`compact_self`), or its cache was about to expire; or a subagent
 * finished its work with a context worth compacting while its cache was warm (PP-513).
 */
export type SelfCompactReason = "pi" | "expiry" | "finish";

/** Why a compaction was recorded: a self-compaction's reason, or a subagent compacted before work (PP-511). */
export type SelfCompactionReason = SelfCompactReason | "cold";

/**
 * One self-compaction (PP-473): the context before and after, in tokens; what it cost (the summary turn); what it saved
 * (`savingOf`); the compaction entry it placed, for the transcript's line.
 */
export type SelfCompaction = {
    session: number;
    entry: number;
    at: number;
    reason: SelfCompactionReason;
    before: number;
    after: number;
    cost: number;
    saving: number;
    /** The summary request's prompt: read from the warm cache, and written (new tokens and uncached input). */
    read: number;
    written: number;
    model: string;
};

/**
 * A session's self-compaction (PP-473, `self-compact.ts`): one asked for and waiting for its turn to end (`queued`), the
 * summary turn under way (`asked`), the summary written and waiting for the run to end (`ready`), the wait the compact
 * reminder went out for (`reminded`), and the compactions done here (`done`, newest last). A fork starts without them.
 */
export type SelfCompactState = {
    queued?: { reason: SelfCompactReason; focus?: string; at: number };
    asked?: { reason: SelfCompactReason; focus?: string; at: number };
    ready?: { reason: SelfCompactReason; summary: string; before: number; cost: number; read: number; written: number; model: string; at: number };
    reminded?: string;
    /** The model, `provider/modelId`, the session was told is not in the catalogue: it is told once (`SelfCompact.onYield`). */
    unknownModel?: string;
    done: SelfCompaction[];
};

export const SelfCompactDoc = defineDoc<SelfCompactState>({
    kind: "phone.self-compact",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ done: [] }),
});

export const CiWatchesDoc = defineDoc<{ items: Record<string, CiWatch> }>({
    kind: "phone.ci-watches",
    version: 1,
    ...rebased,
    scope: "conversation",
    history: "latest",
    fork: "initial",
    initial: () => ({ items: {} }),
});
