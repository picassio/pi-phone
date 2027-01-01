/**
 * Sessions as drop-ins read them (PP-706, `host.sessions.list`, `.on`, `.relations`, `.lastLines`): each session and
 * subagent a person may see, with its state in a word and what joins it to others, from what the app already keeps (its
 * session list and the subagents board's list); changes as they happen, each listener told only of what its person may
 * see; the messages sessions sent each other lately; and the last words of each, redacted. The first user is the Grid
 * (PP-701), a drop-in that comes with pi-phone.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ConversationId } from "@earendil-works/pi-durable";
import type { PocketApp, SubagentEntry } from "./app.ts";
import type { User } from "./config.ts";
import type { StepPlan } from "./docs.ts";
import { parsePlace } from "./places.ts";
import type { RouteEvent } from "./session-routes.ts";
import { countWork } from "./work.ts";

/** What a session or a subagent is doing, in a word. */
export type SessionState =
    | "idle"
    | "working"
    | "limited"
    | "waiting-approval"
    | "waiting-interview"
    | "failed"
    | "settled"
    | "archived"
    | "stopped"
    | "done";

/** A session or a subagent, as `host.sessions.list` gives it. Times are the server's, in milliseconds. */
export type SessionEntry = {
    id: number;
    kind: "session" | "subagent";
    title: string;
    /** A subagent's session. */
    parent?: number;
    /** Its folder (on a machine, the path there), and the machine's name when it works on one. */
    folder: string;
    machine?: string;
    model?: string;
    /** The board it belongs to, and its part there: the board's main session (lead) or a task session. */
    board?: { key: string; title: string; role: "lead" | "task" };
    /** The session (or subagent) it was forked from, and the session that started it (`session_start`). */
    forkOf?: number;
    startedFrom?: number;
    /**
     * A task session's: the session that ran its task (task_run) and hears its reports (PP-718, the board run's
     * `reportTo`), when it is another and the person may see it.
     */
    ranBy?: number;
    state: SessionState;
    /** What it waits for: Pi's questions' title, or the call waiting for approval. */
    waitingFor?: string;
    /** Pi's questions it waits on (PP-702: answered from the Grid): the conversation that asks (it or a subagent) and the call. */
    interview?: { conversationId: number; callId: string };
    failure?: string;
    /** The step a subagent said it is at, and when it said it. */
    step?: { text: string; at: number; eta?: number };
    /** The end of its last answer, when known (`lastLines` reads it). */
    lastLine?: string;
    createdAt?: number;
    /** When its run at work began, and when its last run ended. */
    startedAt?: number;
    endedAt?: number;
    lastActivityAt: number;
    /** A session's subagents by state. */
    subagents?: { working: number; waiting: number; failed: number; done: number };
    /** What its commands left running (PP-704): how many process trees, and the ports they listen on. */
    processes?: { count: number; ports: number[] };
    /**
     * The board task it works on (PP-724): its ref, title and state, what it waits for when Blocked, and its checklist's
     * items ticked (`done`) of all (`of`).
     */
    task?: { ref: string; title: string; state: string; blocked?: string; done: number; of: number };
    /** The plan Pi reported there (PP-742): its steps, how many are done, and when it said so (the Grid's plan line). */
    plan?: StepPlan;
    /** A subagent's name (its title), what it was asked, when it answered, and whether its report is on its way. */
    asked?: string;
    answeredAt?: number;
    reporting?: boolean;
};

/** Which sessions: every one, a board's (`PP`), those in no board (`none`), or these (ids). */
export type SessionScope = string | readonly number[] | undefined;

/** Whose eyes: a session (the person Pi works for there), or a person by id (a route's caller). */
export type SessionSource = ConversationId | number | { person: string };

/** A message one session sent another (`session_send`) or a session it started (`session_start`). */
export type SessionSend = { from: number; to: number; at: number };

/**
 * What joins sessions: a subagent to its session, a fork to its origin, a task session to its board's main session and
 * to the session that ran its task (`run`, PP-718), a started session to its starter.
 */
export type SessionLink = { kind: "subagent" | "fork" | "task" | "run" | "started"; from: number; to: number };

/** A scope as a drop-in gave it, checked: none, `"none"`, a board's key, or up to 1000 session ids. */
export function checkScope(scope: unknown): SessionScope {
    if (scope === undefined || scope === "none" || (typeof scope === "string" && /^[A-Z][A-Z0-9]{1,5}$/.test(scope))) {
        return scope;
    }

    if (Array.isArray(scope) && scope.length <= 1000 && scope.every((id) => Number.isSafeInteger(id))) {
        return scope as number[];
    }

    throw new Error('A scope is a board\'s key ("PP"), "none" (sessions in no board), or a list of session ids.');
}

type Item = ReturnType<PocketApp["sessions"]>[number];
/**
 * What a drop-in may hear: entries changed or removed, a message between sessions, the lines that carry messages (PP-702),
 * and sessions just made from another (PP-718).
 */
export type FeedEvent = "changed" | "removed" | "sent" | "routes" | "created";
type Listener = { person: string; event: FeedEvent; run: (value: unknown) => void; scope: SessionScope; last: Map<number, string> };

/**
 * A session just made from another (`created`, PP-718): a fork (`forkOf`), one a session started (`startedFrom`), or a
 * task session of a board (`board`, with the board's main session as `lead`). What the Grid puts by the card it hangs from.
 */
export type MadeSession = { id: number; forkOf?: number; startedFrom?: number; ranBy?: number; board?: { key: string; role: "lead" | "task" }; lead?: number };

/** How new a session is still heard as made: a task session is put in its board a moment after it starts. */
export const MADE_MS = 120_000;

/** How long a message between sessions is kept, and how many at most. */
export const SEND_KEEP_MS = 30 * 60_000;
const MAX_SENDS = 200;
/** How much of Pi's last words an entry carries, and how many sessions one `lastLines` reads (each reads a context). */
const LINE_CHARS = 160;
/** Where the last lines are kept across restarts (PP-739), in the app's data folder, and how soon after a change. */
const LINES_FILE = "last-lines.json";
const LINES_SAVE_MS = 2000;
export const LINES_AT_ONCE = 12;
/** Settled by hand stays so through activity this soon after (its run's own end); idle a day settles (`web/session-settle.js`). */
const SETTLE_GRACE_MS = 10_000;
const SETTLE_IDLE_MS = 86_400_000;

/** Whether a session is settled now, as the session list says it (without a browser's pins). */
function settled(item: Item, now: number): boolean {
    if (item.busy || item.waiting || item.archived === true) {
        return false;
    }

    const updated = item.updatedAt ?? 0;

    if (item.settle?.state === "settled" && updated <= item.settle.at + SETTLE_GRACE_MS) {
        return true;
    }

    if (item.settle?.state === "active" && updated <= item.settle.at + SETTLE_GRACE_MS && now - item.settle.at < SETTLE_IDLE_MS) {
        return false;
    }

    return now - updated >= SETTLE_IDLE_MS;
}

function sessionState(item: Item, now: number): SessionState {
    if (item.archived === true) {
        return "archived";
    }

    if (item.waiting) {
        return item.asks === undefined ? "waiting-approval" : "waiting-interview";
    }

    if (item.busy) {
        return "working";
    }

    if (item.limited !== undefined) {
        return "limited";
    }

    if ((item as { failed?: boolean }).failed === true) {
        return "failed";
    }

    return settled(item, now) ? "settled" : "idle";
}

function agentState(agent: SubagentEntry): SessionState {
    if (agent.waiting === true) {
        return "waiting-approval";
    }

    if (agent.busy) {
        return "working";
    }

    if (agent.limited !== undefined) {
        return "limited";
    }

    if (agent.failed === true) {
        return agent.stopped === true ? "stopped" : "failed";
    }

    return "done";
}

export class SessionFeed {
    readonly #app: PocketApp;
    readonly #listeners = new Set<Listener>();
    #sends: SessionSend[] = [];
    /** The end of each session's last answer, with the run's end it is of: read once, kept. */
    #lines: Map<number, { text: string; endedAt: number | undefined }> | undefined;
    #saving: ReturnType<typeof setTimeout> | undefined;
    /** The sessions made in the last `MADE_MS`, with what they were made from as last told (`created`); none while nobody listens. */
    readonly #made = new Map<number, { key: string; at: number }>();

    constructor(app: PocketApp) {
        this.#app = app;
        // A run that ends says its last words to the phone (redacted): its entry carries them at once.
        app.phoneEvents.subscribe((event) => {
            if (event.kind === "done" && event.session > 0) {
                this.#keep(event.session, event.text.slice(0, LINE_CHARS), app.sessionState(event.session as unknown as ConversationId)?.endedAt);
                this.changed();
            }
        });
    }

    /**
     * The last lines as kept, read from `LINES_FILE` the first time (PP-739, Kurowire 0.18: looking at the grid wakes
     * nobody, a restart too): one from before the restart holds until the session's next run ends, as no run has ended
     * since (`endedAt` unknown).
     */
    #kept(): Map<number, { text: string; endedAt: number | undefined }> {
        if (this.#lines === undefined) {
            const file = join(this.#app.dataDir, LINES_FILE);
            let saved: Record<string, string> = {};

            // A file that does not read (cut short, written by hand) is as none: the lines are read again as they are asked.
            try {
                saved = existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : {};
            } catch {
                saved = {};
            }

            this.#lines = new Map(Object.entries(saved).map(([id, text]) => [Number(id), { text, endedAt: undefined }]));
        }

        return this.#lines;
    }

    /** Keep session `id`'s last line, and write them all down a moment later (`LINES_SAVE_MS`), of the sessions still there. */
    #keep(id: number, text: string, endedAt: number | undefined): void {
        this.#kept().set(id, { text, endedAt });

        if (this.#saving === undefined) {
            this.#saving = setTimeout(() => this.#save(), LINES_SAVE_MS);
            this.#saving.unref();
        }
    }

    #save(): void {
        clearTimeout(this.#saving);
        this.#saving = undefined;
        const app = this.#app;
        const file = join(app.dataDir, LINES_FILE);
        const out: Record<string, string> = {};

        for (const [session, line] of this.#kept()) {
            if (app.sessionState(session as unknown as ConversationId) === undefined) {
                this.#kept().delete(session);
            } else {
                out[String(session)] = line.text;
            }
        }

        writeFileSync(`${file}.tmp`, JSON.stringify(out));
        renameSync(`${file}.tmp`, file);
    }

    /** The server stops: what is to be written down is, now. */
    close(): void {
        if (this.#saving !== undefined) {
            this.#save();
        }
    }

    /** The person whose eyes `source` means; a session without anyone to act for, or no such person, is refused. */
    person(source: SessionSource): User {
        if (typeof source === "object") {
            const user = this.#app.config.userById(source.person);

            if (user === undefined) {
                throw new Error(`There is no person ${source.person}.`);
            }

            return user;
        }

        const id = this.#app.attribution.requesterOf(source as ConversationId);
        const user = id === undefined ? undefined : this.#app.config.userById(id);

        if (user === undefined) {
            throw new Error("Nobody asked for this work, so there is nobody whose sessions to list.");
        }

        return user;
    }

    /** Every session and subagent `user` may see, in `scope`; archived sessions only when named by id. */
    list(user: User, scope: SessionScope, now = Date.now()): SessionEntry[] {
        const app = this.#app;

        countWork("feed.read");
        const items = app.sessions(user);
        const shown = new Set(items.map((item) => item.id));
        const wanted = (item: Item) =>
            scope === undefined
                ? item.archived !== true
                : Array.isArray(scope)
                  ? scope.includes(item.id)
                  : scope === "none"
                    ? item.archived !== true && !(item.group?.id.startsWith("project:") === true)
                    : item.archived !== true && item.group?.id === `project:${String(scope)}`;
        const chosen = items.filter(wanted);
        // The session each task session runs a task for (PP-718): one read of the boards' runs for the whole list.
        const reporters = app.taskRunReporters();
        // The board task each works on (PP-724): the Grid's sectors say from it what is ready, blocked, and how far.
        const tasks = app.sessionTasks();
        // The oldest of Pi's questions each session waits on, there or in a subagent of it.
        const interviews = new Map<number, { conversationId: number; callId: string; at: number }>();

        for (const request of app.approvals.all()) {
            const root = Number(app.rootOf(request.conversationId));
            const known = interviews.get(root);

            if (request.form?.type === "interview" && (known === undefined || known.at > request.createdAt)) {
                interviews.set(root, { conversationId: Number(request.conversationId), callId: request.form.callId, at: request.createdAt });
            }
        }
        const entries: SessionEntry[] = chosen.map((item) => {
            const { path, machineId } = parsePlace(item.cwd);
            const machine = machineId === undefined ? undefined : app.places.machineOf(item.cwd)?.name;
            const counts = (item as { subagents?: Partial<Record<string, number>> }).subagents ?? {};
            const line = this.#kept().get(item.id);
            const failure = (item as { failure?: string }).failure;
            const forkOf = item.forkedFrom?.id;
            const startedFrom = item.linkedFrom?.id;
            const ranBy = reporters.get(item.id);

            return {
                id: item.id,
                kind: "session",
                title: item.title ?? "New session",
                folder: path,
                ...(machine === undefined ? {} : { machine }),
                ...(item.model === undefined ? {} : { model: item.model }),
                ...(item.group?.id.startsWith("project:") === true && (item.group.role === "lead" || item.group.role === "task")
                    ? { board: { key: item.group.id.slice("project:".length), title: item.group.title, role: item.group.role } }
                    : {}),
                // Only an origin the person may see: linking does not share it.
                ...(forkOf === undefined || !(shown.has(forkOf) || app.canSee(user, forkOf as unknown as ConversationId)) ? {} : { forkOf }),
                ...(startedFrom === undefined ? {} : { startedFrom }),
                ...(ranBy === undefined || ranBy === item.id || !(shown.has(ranBy) || app.canSee(user, ranBy as unknown as ConversationId)) ? {} : { ranBy }),
                state: sessionState(item, now),
                ...(item.asks !== undefined ? { waitingFor: item.asks } : item.approval !== undefined ? { waitingFor: `${item.approval.tool} ${item.approval.subject}`.trim() } : {}),
                ...(interviews.has(item.id) ? { interview: { conversationId: interviews.get(item.id)!.conversationId, callId: interviews.get(item.id)!.callId } } : {}),
                ...(failure === undefined ? {} : { failure }),
                ...(line === undefined || line.text === "" ? {} : { lastLine: line.text }),
                createdAt: item.createdAt,
                ...(item.busySince === undefined ? {} : { startedAt: item.busySince }),
                ...(item.endedAt === undefined ? {} : { endedAt: item.endedAt }),
                lastActivityAt: item.updatedAt,
                ...(Object.keys(counts).length === 0
                    ? {}
                    : { subagents: { working: counts.working ?? 0, waiting: counts.waiting ?? 0, failed: counts.failed ?? 0, done: (counts.done ?? 0) + (counts.stopped ?? 0) } }),
                ...(item.processes === undefined ? {} : { processes: item.processes }),
                ...(tasks.has(item.id) ? { task: tasks.get(item.id)! } : {}),
                ...(item.plan === undefined ? {} : { plan: item.plan }),
            };
        });

        const byId = new Map(chosen.map((item) => [item.id, item]));

        for (const agent of app.subagents(user)) {
            const parent = byId.get(agent.id);

            if (parent === undefined) {
                continue;
            }

            const { path, machineId } = parsePlace(parent.cwd);
            const machine = machineId === undefined ? undefined : app.places.machineOf(parent.cwd)?.name;

            entries.push({
                id: Number(agent.conversationId),
                kind: "subagent",
                title: agent.name,
                parent: agent.id,
                folder: path,
                ...(machine === undefined ? {} : { machine }),
                ...(agent.runsOn === undefined ? {} : { model: agent.runsOn.name }),
                state: agentState(agent),
                ...(agent.waiting === true && agent.approval !== undefined ? { waitingFor: `${agent.approval.tool} ${agent.approval.subject}`.trim() } : {}),
                ...(agent.error === undefined ? {} : { failure: agent.error }),
                ...(agent.step === undefined ? {} : { step: agent.step }),
                ...(agent.plan === undefined ? {} : { plan: agent.plan }),
                ...(agent.askedAt === undefined ? {} : { createdAt: agent.askedAt }),
                lastActivityAt: agent.answeredAt ?? agent.askedAt ?? parent.updatedAt,
                ...(agent.asked === undefined ? {} : { asked: agent.asked }),
                ...(agent.answeredAt === undefined ? {} : { answeredAt: agent.answeredAt }),
                ...(agent.reporting === true ? { reporting: true } : {}),
            });
        }

        return entries;
    }

    /** What joins the sessions `user` may see: their links, and the messages of the last half hour between them. */
    relations(user: User, now = Date.now()): { links: SessionLink[]; sends: SessionSend[] } {
        const entries = this.list(user, undefined, now);
        const ids = new Set(entries.map((entry) => entry.id));
        const links: SessionLink[] = [];
        const leads = new Map(entries.filter((entry) => entry.board?.role === "lead").map((entry) => [entry.board!.key, entry.id]));

        for (const entry of entries) {
            if (entry.parent !== undefined) {
                links.push({ kind: "subagent", from: entry.id, to: entry.parent });
            }

            if (entry.forkOf !== undefined && ids.has(entry.forkOf)) {
                links.push({ kind: "fork", from: entry.id, to: entry.forkOf });
            }

            const lead = entry.board?.role === "task" ? leads.get(entry.board.key) : undefined;

            if (lead !== undefined && lead !== entry.id) {
                links.push({ kind: "task", from: entry.id, to: lead });
            }

            if (entry.ranBy !== undefined && ids.has(entry.ranBy)) {
                links.push({ kind: "run", from: entry.id, to: entry.ranBy });
            }

            if (entry.startedFrom !== undefined && ids.has(entry.startedFrom)) {
                links.push({ kind: "started", from: entry.id, to: entry.startedFrom });
            }
        }

        return { links, sends: this.sends(user, now) };
    }

    /** The messages between sessions of the last half hour that `user` sees both ends of. */
    sends(user: User, now = Date.now()): SessionSend[] {
        return this.#sends.filter(
            (send) =>
                now - send.at < SEND_KEEP_MS &&
                this.#app.canSee(user, send.from as unknown as ConversationId) &&
                this.#app.canSee(user, send.to as unknown as ConversationId),
        );
    }

    /** A session sent another a message, or started it: kept for half an hour, and told to whoever sees both. */
    sent(from: number, to: number, at = Date.now()): void {
        const send = { from, to, at };

        this.#sends = [...this.#sends.filter((each) => at - each.at < SEND_KEEP_MS), send].slice(-MAX_SENDS);

        for (const listener of this.#listeners) {
            const user = this.#app.config.userById(listener.person);

            if (
                listener.event === "sent" &&
                user !== undefined &&
                this.#app.canSee(user, from as unknown as ConversationId) &&
                this.#app.canSee(user, to as unknown as ConversationId)
            ) {
                safely(() => listener.run(send));
            }
        }
    }

    /**
     * The lines that carry messages changed (`ends` null: each listener hears the lines, cuts and held sessions it sees),
     * or a message along one did (`ends`: its two sessions; heard by whoever sees both).
     */
    routed(event: RouteEvent, ends: readonly [number, number] | number[] | null): void {
        for (const listener of this.#listeners) {
            const user = listener.event === "routes" ? this.#app.config.userById(listener.person) : undefined;

            if (user === undefined) {
                continue;
            }

            if (ends === null) {
                const { lines, cuts, held } = this.#app.sessionRoutes.view(user, 1);

                safely(() => listener.run({ kind: "lines", lines, cuts, held }));
            } else if (ends.every((id) => this.#app.canSee(user, id as unknown as ConversationId))) {
                safely(() => listener.run(event));
            }
        }
    }

    /**
     * The end of the last answer of each of `ids` (sessions `user` sees), redacted: read from its context the first
     * time, then kept until its next run ends. Up to `LINES_AT_ONCE`, one after the other.
     */
    async lastLines(user: User, ids: readonly number[]): Promise<Record<string, string>> {
        const app = this.#app;
        const out: Record<string, string> = {};

        for (const id of [...new Set(ids)].slice(0, LINES_AT_ONCE)) {
            const conversation = id as unknown as ConversationId;
            const state = app.sessionState(conversation);

            if (state === undefined || !app.canSee(user, conversation)) {
                continue;
            }

            const kept = this.#kept().get(id);

            if (kept !== undefined && kept.endedAt === state.endedAt) {
                out[String(id)] = kept.text;
                continue;
            }

            countWork("lines.read");
            const text = app.secrets.redact(await app.lastAnswer(conversation), id).slice(0, LINE_CHARS);

            this.#keep(id, text, state.endedAt);
            out[String(id)] = text;
        }

        return out;
    }

    /**
     * Hear changes: `changed` with an entry each time one changes (or comes), `removed` with `{ id }` when one goes from
     * what the person sees (removed, archived out of scope, or no longer theirs to see), `sent` with each message between
     * sessions they see both ends of, `routes` with the lines that carry messages as they change and each message along
     * them (PP-702, `session-routes.ts`), of the sessions they see, and `created` with the sessions just made from
     * another (`MadeSession[]`, PP-718) they may see, once a beat. Answers how to stop.
     */
    on(user: User, event: FeedEvent, run: (value: unknown) => void, scope?: SessionScope): () => void {
        const listener: Listener = { person: user.id, event, run, scope, last: new Map() };

        if (event === "changed" || event === "removed") {
            for (const entry of this.list(user, scope)) {
                listener.last.set(entry.id, JSON.stringify(entry));
            }
        }

        // What was made before anyone listened is not heard as made now.
        if (event === "created" && ![...this.#listeners].some((each) => each.event === "created")) {
            this.#made.clear();
            this.#madeIn(this.#app.sessions(), Date.now());
        }

        this.#listeners.add(listener);

        return () => this.#listeners.delete(listener);
    }

    /**
     * The sessions of `all` (the app's whole list, as a beat has it) made in the last `MADE_MS` that came, or were joined
     * to another, since the last look: a fork, one a session started, a task session put in its board. Kept so each is
     * told once for each way it is joined.
     */
    #madeIn(all: readonly Item[], now: number): MadeSession[] {
        const made: MadeSession[] = [];
        let leads: Map<string, number> | undefined;
        let reporters: Map<number, number> | undefined;

        for (const [id, kept] of this.#made) {
            if (now - kept.at > MADE_MS) {
                this.#made.delete(id);
            }
        }

        for (const item of all) {
            const at = item.createdAt ?? 0;

            if (item.archived === true || now - at > MADE_MS) {
                continue;
            }

            const forkOf = item.forkedFrom?.id;
            const startedFrom = item.linkedFrom?.id;
            const board =
                item.group?.id.startsWith("project:") === true && (item.group.role === "lead" || item.group.role === "task")
                    ? { key: item.group.id.slice("project:".length), role: item.group.role }
                    : undefined;
            // The boards' runs are read only when a session was made lately (a task session's run gets it a moment after).
            reporters ??= this.#app.taskRunReporters();
            const ranBy = reporters.get(item.id);
            const key = `${forkOf ?? ""}|${startedFrom ?? ""}|${ranBy ?? ""}|${board?.role === "task" ? board.key : ""}`;

            if (this.#made.get(item.id)?.key === key) {
                continue;
            }

            this.#made.set(item.id, { key, at });

            if (key === "|||") {
                continue;
            }

            if (board?.role === "task") {
                leads ??= new Map(all.filter((each) => each.group?.role === "lead" && each.archived !== true).map((each) => [each.group!.id.slice("project:".length), each.id]));
            }

            const lead = board?.role === "task" ? leads?.get(board.key) : undefined;

            made.push({
                id: item.id,
                ...(forkOf === undefined ? {} : { forkOf }),
                ...(startedFrom === undefined ? {} : { startedFrom }),
                ...(ranBy === undefined ? {} : { ranBy }),
                ...(board === undefined ? {} : { board }),
                ...(lead === undefined || lead === item.id ? {} : { lead }),
            });
        }

        return made;
    }

    /** Tell those who hear `created` of the sessions just made, each of what its person may see (an origin too). */
    #tellMade(all: readonly Item[], now: number): void {
        const listeners = [...this.#listeners].filter((each) => each.event === "created");

        if (listeners.length === 0) {
            this.#made.clear();

            return;
        }

        const made = this.#madeIn(all, now);

        if (made.length === 0) {
            return;
        }

        for (const listener of listeners) {
            const user = this.#app.config.userById(listener.person);
            const sees = (id: number | undefined) => id !== undefined && user !== undefined && this.#app.canSee(user, id as unknown as ConversationId);
            const theirs = made
                .filter((each) => sees(each.id))
                .map(({ forkOf, startedFrom, ranBy, lead, ...each }) => ({
                    ...each,
                    ...(sees(forkOf) ? { forkOf } : {}),
                    ...(sees(startedFrom) ? { startedFrom } : {}),
                    ...(sees(ranBy) ? { ranBy } : {}),
                    ...(sees(lead) ? { lead } : {}),
                }));

            if (theirs.length > 0) {
                countWork("feed.created", theirs.length);
                safely(() => listener.run(theirs));
            }
        }
    }

    /** How many listeners there are now (`on` not stopped yet). */
    listening(): number {
        return this.#listeners.size;
    }

    /**
     * The app's sessions changed (its list's own beat, with the whole list it read, `all`): each listener hears what
     * changed for its person, and those who hear `created` the sessions just made (only from a beat's list: a look
     * through it that reads nothing more).
     */
    changed(all?: readonly Item[]): void {
        const now = Date.now();

        if (all !== undefined) {
            this.#tellMade(all, now);
        }
        // Each person's list in each scope is read, and each entry made JSON, once a beat, whoever listens to it.
        const lists = new Map<string, { entry: SessionEntry; json: string }[]>();

        for (const listener of this.#listeners) {
            if (listener.event === "sent" || listener.event === "routes") {
                continue;
            }

            const user = this.#app.config.userById(listener.person);
            const key = `${listener.person}\0${JSON.stringify(listener.scope ?? null)}`;
            let entries = lists.get(key);

            if (entries === undefined) {
                entries = user === undefined ? [] : this.list(user, listener.scope, now).map((entry) => ({ entry, json: JSON.stringify(entry) }));
                countWork("feed.list");
                countWork("feed.entries", entries.length);
                lists.set(key, entries);
            }

            const seen = new Set<number>();

            for (const { entry, json } of entries) {
                seen.add(entry.id);

                if (listener.last.get(entry.id) !== json) {
                    listener.last.set(entry.id, json);

                    if (listener.event === "changed") {
                        safely(() => listener.run(entry));
                    }
                }
            }

            for (const id of [...listener.last.keys()]) {
                if (!seen.has(id)) {
                    listener.last.delete(id);

                    if (listener.event === "removed") {
                        safely(() => listener.run({ id }));
                    }
                }
            }
        }

        if (lists.size > 0) {
            countWork("feed.beat");
        }
    }
}

/** A listener's trouble is its own: the others still hear. */
function safely(run: () => void): void {
    try {
        run();
    } catch {
        // Its own.
    }
}
