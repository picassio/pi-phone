/**
 * Sessions controlling other sessions (DESIGN.md section 4), the part of pi-pocket's PiP that stays: Pi in one
 * session lists the others, reads one, starts one, sends one a message, waits for its run to end, stops it, and sees
 * the calls waiting for approval there and denies them (never allows: that stays a person's). To test the app in a
 * session of its own, or to help its person look after the others.
 *
 * Every action is the person's whose message led to the calling session's work (`requesterOf`), with exactly their
 * rights: the checks are the ones their own requests meet. A session does not message or stop itself (its root, for a
 * subagent). Messages say where they come from (`[via session #N "title"]`), and at most `SENDS_PER_HOUR` messages and
 * starts leave a session in an hour, so two sessions messaging each other cannot spend without end. What a tool reads
 * from another session is data, fenced as such (`fence.ts`).
 */
import type { ConversationId, Cursor } from "@earendil-works/pi-durable";
import type { Message } from "@earendil-works/pi-ai";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { PocketApp } from "./app.ts";
import { claudeSlug, describeKept } from "./claude-sessions.ts";
import type { Attachment } from "./commands.ts";
import type { User } from "./config.ts";
import { HttpError } from "./errors.ts";
import { clip, defang, quoted } from "./fence.ts";
import type { SessionsApi, SessionStart } from "./host.ts";
import { formatPlace } from "./places.ts";
import { checkScope, type FeedEvent, type SessionEntry, type SessionLink, type SessionScope, type SessionSend, type SessionSource } from "./session-feed.ts";
import type { RouteLine, RouteMessage, RouteView } from "./session-routes.ts";
import type { SessionGroup, SessionGroupsRequest, SessionGroupsView } from "./session-groups.ts";
import type { RemovalOutcome, RemovalPlan } from "./session-remove.ts";

/** A Pi session file changed this recently may still be written by a `pi` running there: listed as busy. */
const BUSY_MS = 2 * 60_000;

/** One of Pi's own sessions (from the terminal), on this phone or a machine, as the pi_sessions tool lists it. */
export type PiSessionListing = {
    path: string;
    title: string;
    cwd: string;
    modified: number;
    /** Bytes (a machine's, or a Claude Code session's) or messages (the phone's): what each list knows. */
    size?: number;
    messages?: number;
    /** A Claude Code session (PP-496): it continues converted. */
    claudeCode?: boolean;
    /** A Claude Code session without a request in its first lines: its title is its folder and start (PP-498). */
    noRequest?: boolean;
    /** The session here that continues it. */
    continuedIn?: number;
    busy: boolean;
};

const context = BACKGROUND_CONTEXT;

/** The longest a wait for a run lasts. */
export const MAX_WAIT_MS = 30 * 60_000;
/** A run that has not started this long after a wait began is taken as not coming: the session is idle. */
const START_GRACE_MS = 5_000;
export const READ_OPEN = "<session-transcript>";
export const READ_CLOSE = "</session-transcript>";

/** A session as the tools list it. */
export type SessionLine = {
    id: number;
    title: string;
    state: "working" | "waiting for approval" | "failed" | "idle";
    folder: string;
    model?: string;
    archived: boolean;
    updatedAt: number;
};

function textOf(message: Message): string {
    if (typeof message.content === "string") {
        return message.content;
    }

    return message.content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n");
}

/** One message of a transcript, in a line or a few, cut to what a look needs. */
function messageLine(message: Message): string {
    if (message.role === "user") {
        return `person: ${clip(textOf(message), 1500)}`;
    }

    if (message.role === "assistant") {
        const calls = message.content.flatMap((part) =>
            part.type === "toolCall" ? [`${part.name}(${clip(JSON.stringify(part.arguments), 200)})`] : [],
        );
        const text = clip(textOf(message), 2000);

        return `pi: ${text}${calls.length === 0 ? "" : `${text === "" ? "" : "\n"}[calls ${calls.join(", ")}]`}`;
    }

    if (message.role === "toolResult") {
        return `result of ${message.toolName}${message.isError ? " (error)" : ""}: ${clip(textOf(message), 600)}`;
    }

    return "";
}

export class SessionControl implements SessionsApi {
    readonly #app: PocketApp;
    /** When each session sent or started something, for the hourly limit. */
    readonly #sent = new Map<number, number[]>();

    constructor(app: PocketApp) {
        this.#app = app;
    }

    /**
     * The person the calling session works for now, and the session it is part of; or, from a drop-in's route
     * (`{ person }`, PP-702: the Grid acting for the person who pressed), that person, and no session.
     */
    #caller(caller: SessionSource): { user: User; root: ConversationId | undefined } {
        if (typeof caller === "object") {
            return { user: this.#app.sessionFeed.person(caller), root: undefined };
        }

        const userId = this.#app.attribution.requesterOf(caller as ConversationId);
        const user = userId === undefined ? undefined : this.#app.config.userById(userId);

        if (user === undefined) {
            throw new Error("Nobody asked for this work, so there is nobody to act for in other sessions.");
        }

        return { user, root: this.#app.rootOf(caller as ConversationId) };
    }

    /** The calling session, for what only a session does (it starts, it counts toward a limit). */
    #session(caller: SessionSource): { user: User; root: ConversationId } {
        const { user, root } = this.#caller(caller);

        if (root === undefined) {
            throw new Error("Only a session does this.");
        }

        return { user, root };
    }

    /** A session the person may see, or with `subagents` a subagent of one (PP-697): not this one when `acting`. */
    #target(caller: SessionSource, id: number, acting: boolean, subagents = false): { user: User; root: ConversationId | undefined; target: ConversationId } {
        const { user, root } = this.#caller(caller);
        const target = id as unknown as ConversationId;

        if (this.#app.sessionMeta(target) === undefined && !(subagents && this.#app.parentOf(target) !== undefined)) {
            throw new Error(`There is no session #${id}.`);
        }

        this.#app.requireSee(user, target);

        if (acting && target === root) {
            throw new Error("That is this session: act here instead.");
        }

        return { user, root, target };
    }

    /** A session's hourly limit: its own, else the owner's for all sessions; null, none. */
    limitOf(root: ConversationId): { limit: number | null; own: boolean } {
        const own = this.#app.sessionMeta(root)?.sendLimit;

        return own === undefined ? { limit: this.#app.config.sessionSendLimit, own: false } : { limit: own, own: true };
    }

    /** How many messages and starts a session sent in the last hour. */
    used(root: ConversationId): number {
        const now = Date.now();

        return (this.#sent.get(Number(root)) ?? []).filter((at) => now - at < 3_600_000).length;
    }

    /** Count a message or start against the hourly limit, or refuse it. */
    #spend(root: ConversationId): void {
        const now = Date.now();
        const recent = (this.#sent.get(Number(root)) ?? []).filter((at) => now - at < 3_600_000);
        const { limit, own } = this.limitOf(root);

        if (limit !== null && recent.length >= limit) {
            throw new Error(
                `This session sent or started ${limit} times in the last hour, the most ${own ? "it may" : "a session may"}: ask your person before more (they can change the limit in the session menu, Other sessions).`,
            );
        }

        recent.push(now);
        this.#sent.set(Number(root), recent);
    }

    #via(root: ConversationId): string {
        return `session #${String(root)} ${quoted(this.#app.sessionMeta(root)?.title ?? "", 60)}`;
    }

    #line(item: ReturnType<PocketApp["sessions"]>[number]): SessionLine {
        const failed = (item as { failed?: boolean }).failed === true;

        return {
            id: item.id,
            title: item.title ?? "New session",
            state: item.waiting ? "waiting for approval" : item.busy ? "working" : failed ? "failed" : "idle",
            folder: item.cwd,
            ...(item.model === undefined ? {} : { model: item.model }),
            archived: item.archived === true,
            updatedAt: item.updatedAt,
        };
    }

    /**
     * The `sessions` tool's lines (a query of words, archived ones or not); or, given `{ scope }`, every session and
     * subagent the person `source` means may see, with its state and what joins it to others, as drop-ins read them
     * (PP-706, `session-feed.ts`): `scope` a board's key, `"none"` (in no board), session ids, or none for all.
     */
    list(caller: ConversationId, query?: string, archived?: boolean): SessionLine[];
    list(source: SessionSource, options: { scope?: SessionScope }): SessionEntry[];
    list(caller: SessionSource, query: string | { scope?: SessionScope } = "", archived = false): SessionLine[] | SessionEntry[] {
        if (typeof query === "object") {
            return this.#app.sessionFeed.list(this.#app.sessionFeed.person(caller), checkScope(query.scope));
        }

        const { user } = this.#caller(caller as ConversationId);
        const needle = query.trim().toLowerCase();

        return this.#app
            .sessions(user)
            .filter((item) => (item.archived === true) === archived)
            .filter((item) => needle === "" || `${item.title ?? ""}\n${item.cwd}`.toLowerCase().includes(needle))
            .map((item) => this.#line(item));
    }

    /**
     * Hear what changes among the sessions the person `source` means may see (PP-706): `changed` (an entry), `removed`
     * (`{ id }`), `sent` (`{ from, to, at }`, a message between two of them), `routes` (PP-702: the lines that carry
     * messages as they change, `{ kind: "lines" }`, and each message along them, `{ kind: "message" }`), `created` (PP-718:
     * the sessions just made from another, `MadeSession[]`, once a beat). Answers how to stop.
     */
    on(source: SessionSource, event: FeedEvent, run: (value: unknown) => void, options: { scope?: SessionScope } = {}): () => void {
        if (event !== "changed" && event !== "removed" && event !== "sent" && event !== "routes" && event !== "created") {
            throw new Error("host.sessions.on hears changed, removed, sent, routes or created.");
        }

        if (typeof run !== "function") {
            throw new Error("host.sessions.on: give it a function to call.");
        }

        return this.#app.sessionFeed.on(this.#app.sessionFeed.person(source), event, run, checkScope(options.scope));
    }

    /** What joins the sessions the person `source` means may see: links, and the messages of the last half hour (PP-706). */
    relations(source: SessionSource): { links: SessionLink[]; sends: SessionSend[] } {
        return this.#app.sessionFeed.relations(this.#app.sessionFeed.person(source));
    }

    /** The end of the last answer of each of these sessions the person may see, redacted; up to 12 at once (PP-706). */
    async lastLines(source: SessionSource, ids: readonly number[]): Promise<Record<string, string>> {
        if (!Array.isArray(ids) || ids.some((id) => !Number.isSafeInteger(id))) {
            throw new Error("host.sessions.lastLines: give it session ids.");
        }

        return await this.#app.sessionFeed.lastLines(this.#app.sessionFeed.person(source), ids);
    }

    /**
     * Every artifact in the sessions the person can see (All artifacts, PP-349), newest first, one line each: its session,
     * id, title, type, current version and how many, and whether the person keeps it as a page on their rail.
     */
    async artifacts(caller: ConversationId, query = "", limit = 50): Promise<string> {
        const { user } = this.#caller(caller);
        const needle = query.trim().toLowerCase();
        const kept = new Set((await this.#app.keptPages.list(user)).pages.map((page) => `${page.conversation}/${page.artifact}`));
        const found = (await this.#app.artifactOverview(user)).filter(
            (entry) => needle === "" || `${entry.title}\n${entry.id}\n${entry.sessionTitle}`.toLowerCase().includes(needle),
        );
        const shown = found.slice(0, Math.max(1, Math.min(200, limit)));

        if (shown.length === 0) {
            return "No artifacts match.";
        }

        return (
            shown
                .map(
                    (entry) =>
                        `#${entry.session} ${quoted(entry.sessionTitle, 60)} · ${entry.id} ${quoted(entry.title, 80)} · ${entry.type} · v${entry.current} of ${entry.versions}${kept.has(`${entry.session}/${entry.id}`) ? " · kept as a page" : ""}`,
                )
                .join("\n") + (found.length > shown.length ? `\n(${found.length - shown.length} more)` : "")
        );
    }

    /** A session's state now, in a line. */
    status(caller: ConversationId, id: number): string {
        const { user } = this.#target(caller, id, false);
        const item = this.#app.sessions(user).find((each) => each.id === id);

        if (item === undefined) {
            throw new Error(`There is no session #${id}.`);
        }

        const line = this.#line(item);

        return `#${line.id} ${quoted(line.title)} · ${line.state} · ${line.folder}${line.model === undefined ? "" : ` · ${line.model}`}`;
    }

    /**
     * Why its latest run failed (PP-499): the error of the newest answer, when that answer failed and no message from
     * people came after it. The model's context leaves failed answers out, so only the entries have it.
     */
    async #failure(target: ConversationId): Promise<string | undefined> {
        const conversation = await this.#app.conversation(target);
        let cursor: Cursor | undefined;

        do {
            const page = await conversation.entries({}, 64, cursor, context);

            for (const entry of page.items) {
                if (entry.kind === "pi.user") {
                    return undefined;
                }

                if (entry.kind === "pi.assistant") {
                    const message = entry.model?.[0] as { stopReason?: unknown; errorMessage?: unknown } | undefined;

                    return message?.stopReason === "error" && typeof message.errorMessage === "string"
                        ? `pi (its run failed): ${clip(message.errorMessage, 2000)}`
                        : undefined;
                }
            }

            cursor = page.next;
        } while (cursor !== undefined);

        return undefined;
    }

    /** The end of a session's conversation as its model has it, and why its latest run failed, fenced as data. */
    async read(caller: ConversationId, id: number, count = 30): Promise<string> {
        const { target } = this.#target(caller, id, false);
        const view = await (await this.#app.harness.conversation(target, context))!.context(context);
        const failure = await this.#failure(target);
        const lines = [
            ...view.messages
                .filter((message) => message.role !== "system")
                .slice(-Math.max(1, Math.min(200, count)))
                .map(messageLine),
            ...(failure === undefined ? [] : [failure]),
        ].filter((line) => line !== "");
        const waiting = this.#app.approvals
            .all()
            .filter((request) => this.#app.rootOf(request.conversationId) === target)
            .map((request) => `waiting for approval: ${request.id} ${request.tool} ${quoted(request.subject, 200)}`);

        return [
            this.status(caller, id),
            ...waiting,
            READ_OPEN,
            defang(lines.join("\n\n")),
            READ_CLOSE,
        ].join("\n");
    }

    /**
     * An ordinary session an extension starts for the person Pi works for in `source` (`host.sessions.start`, PP-380,
     * as pi-pocket 0.28.0 names it): `extension-sessions.ts`.
     */
    start(source: ConversationId, request: SessionStart, key: string): Promise<{ session: ConversationId }> {
        return this.#app.extensionSessions.start(source, request, key);
    }

    /** Pi's session_start: a session linked to the calling one (it shows under it), sent `message` as from that session. */
    async startLinked(
        caller: ConversationId,
        request: { cwd: string; message: string; title?: string; key: string },
    ): Promise<{ id: number }> {
        const { user, root } = this.#session(caller);

        if (this.#app.freeze.isFrozen(root)) {
            throw new Error("Your person froze this session: it starts no session until they unfreeze it.");
        }

        this.#spend(root);
        // Linked to the session that started it (PP-157): it shows under that one, and its spend counts toward its limit.
        const { id } = await this.#app.commands.createSession(
            user,
            {
                cwd: request.cwd,
                ...(request.title === undefined ? {} : { title: request.title }),
            },
            { linkedFrom: root },
        );

        await this.#app.commands.submit(id, user, { text: request.message, requestId: request.key }, this.#via(root));
        // Drop-ins hear it (PP-706): the Grid draws it along the line between the two.
        this.#app.sessionFeed.sent(Number(root), Number(id));

        return { id: Number(id) };
    }

    /**
     * Pi's own sessions (the terminal's, `pi-sessions.ts`) on this phone or on a machine, newest first, those with
     * `query` in their title or folder. The owner's, as the Pi sessions sheet is.
     */
    async piSessions(caller: ConversationId, machineId: string | undefined, query: string): Promise<PiSessionListing[]> {
        const { user } = this.#caller(caller);
        const now = Date.now();
        const wanted = query.trim().toLowerCase();

        if (machineId === undefined) {
            return (await this.#app.piSessions.list(user, query)).sessions.map((each) => ({
                path: each.path,
                title: each.title,
                cwd: each.cwd,
                modified: each.modified,
                ...(each.messages === undefined ? {} : { messages: each.messages }),
                ...(each.claudeCode === undefined ? {} : { size: each.claudeCode.size, claudeCode: true }),
                ...(each.claudeCode?.noRequest === true ? { noRequest: true } : {}),
                ...(each.pocket === undefined ? {} : { continuedIn: each.pocket.id }),
                busy: now - each.modified < BUSY_MS,
            }));
        }

        return (await this.#app.piSessions.listOnMachine(user, machineId)).sessions
            .filter((each) => wanted === "" || `${each.title}\n${each.cwd}`.toLowerCase().includes(wanted))
            .sort((a, b) => b.modified - a.modified)
            .map((each) => ({
                path: each.path,
                title: each.title,
                cwd: each.cwd,
                modified: each.modified,
                size: each.size,
                ...(each.claudeCode === undefined ? {} : { claudeCode: true }),
                ...(each.noRequest === undefined ? {} : { noRequest: true }),
                ...(each.phoneSession === undefined ? {} : { continuedIn: each.phoneSession }),
                ...(each.continuedIn === undefined ? {} : { continuedIn: each.continuedIn }),
                busy: now - each.modified < BUSY_MS,
            }));
    }

    /**
     * Continue one of Pi's sessions here, as the Pi sessions sheet does: a machine's is copied in first (with where it came
     * from), then a new session continues it in its folder (on that machine), or in `folder`. Counts as a start. A Claude
     * Code session (PP-496) is converted into a Pi session first; `kept` then says what continues of it.
     */
    async importPiSession(
        caller: ConversationId,
        request: { machineId?: string; path: string; folder?: string },
    ): Promise<{ id: number; cwd: string; title: string; model?: string; kept?: string }> {
        const { user, root } = this.#session(caller);
        const pi = this.#app.piSessions;
        const local =
            request.machineId !== undefined
                ? (await pi.importFromMachine(user, request.machineId, request.path)).path
                : claudeSlug(this.#app.home, request.path) !== undefined
                  ? (await pi.importClaude(user, request.path)).path
                  : request.path;
        const preview = await pi.preview(user, local);
        const cwd =
            request.folder === undefined
                ? preview.cwd
                : request.machineId === undefined
                  ? request.folder
                  : formatPlace({ machineId: request.machineId, path: request.folder });

        if (request.folder === undefined && !preview.cwdExists) {
            throw new Error(`The folder this Pi session worked in is not there any more: ${preview.cwd}. Give folder.`);
        }

        this.#spend(root);
        const { id } = await this.#app.commands.continuePiSession(user, local, cwd);
        const model = (await this.#app.agentState(id))?.model;

        return {
            id: Number(id),
            cwd: this.#app.cwdOf(id),
            title: preview.title,
            ...(model === undefined ? {} : { model: `${model.provider}/${model.modelId}` }),
            ...(preview.claudeCode === undefined ? {} : { kept: describeKept(preview.claudeCode) }),
        };
    }

    /** Hand a session to Pi in a machine's terminal (Continue in Pi): a new Pi session file in `folder` there. */
    async continueInPi(caller: ConversationId, id: number, machineId: string, folder: string): Promise<{ machine: string; path: string; cwd: string }> {
        const { user, target } = this.#target(caller, id, true);

        return this.#app.piHandoff.continueInPi(user, target, formatPlace({ machineId, path: folder }));
    }

    /** What Pi did in the terminal since a session went there, into that session (Bring back), or as a new one. */
    async bringBack(caller: ConversationId, id: number, asNew: boolean): Promise<{ id: number; added: number }> {
        const { user, target } = this.#target(caller, id, true);

        return this.#app.piHandoff.bringBack(user, target, asNew);
    }

    /**
     * Send a message; answers its number, by which `unsend` takes it back while it waits. Along a line whose answers come
     * back (PP-702, `session-routes.ts`), it waits on the line for a run of its own there, and its answer comes back as a
     * message; along a line without, it goes as any message and the line notes it. From a drop-in for a person
     * (`{ person }`): the person's own words, as the composer sends them. `replies` (PP-722; default `repliesByDefault`):
     * off such a line, the answer of the run the message joins comes back to the sender once, as `[reply from #N …]`.
     */
    async send(caller: SessionSource, id: number, message: string, now: boolean, key: string, replies?: boolean): Promise<number> {
        const { user, root, target } = this.#target(caller, id, true);

        if (root === undefined) {
            const { submissionId } = await this.#app.commands.submit(target, user, { text: message, requestId: key, mode: now ? "steer" : "followUp" });

            return Number(submissionId);
        }

        this.#spend(root);
        const wants = replies ?? this.repliesByDefault(caller, id);

        // Either end frozen (PP-723): it waits, and goes as sent once both are unfrozen.
        if (this.#app.freeze.isFrozen(target) || this.#app.freeze.isFrozen(root)) {
            return this.#app.freeze.hold({ kind: "send", from: Number(root), to: Number(target), by: user.id, text: message, key, mode: now ? "steer" : "followUp", replies: wants });
        }

        return await this.#deliver(user, root, target, message, now, key, wants);
    }

    /** Whether a number `send` answered is a message held for a frozen session (PP-723), not one sent. */
    isHeld(number: number): boolean {
        return number < 0;
    }

    /** A message held while a session was frozen (PP-723), sent now as it was sent then; it counted once already. */
    async deliverHeld(held: { from?: number; to: number; by: string; text: string; key: string; mode?: "steer" | "followUp"; replies?: boolean }): Promise<void> {
        const user = this.#app.config.userById(held.by);

        if (user === undefined || held.from === undefined) {
            return;
        }

        await this.#deliver(user, held.from as unknown as ConversationId, held.to as unknown as ConversationId, held.text, held.mode === "steer", held.key, held.replies === true);
    }

    async #deliver(user: User, root: ConversationId, target: ConversationId, message: string, now: boolean, key: string, replies: boolean): Promise<number> {
        const routes = this.#app.sessionRoutes;
        const line = routes.lineBetween(Number(root), Number(target));

        if (line?.replies === true) {
            const routed = await routes.queue({ from: Number(root), to: Number(target), by: user.id, text: message, key });

            this.#app.sessionFeed.sent(Number(root), Number(target));

            return routed.id;
        }

        const { submissionId } = await this.#app.commands.submit(
            target,
            user,
            { text: message, requestId: key, mode: now ? "steer" : "followUp" },
            this.#via(root),
        );

        this.#app.sessionFeed.sent(Number(root), Number(target));

        if (line !== undefined) {
            await routes.queue({ from: Number(root), to: Number(target), by: user.id, text: message, key, submission: Number(submissionId) });
        }

        if (replies) {
            await routes.expectReply({ from: Number(root), to: Number(target), by: user.id, submission: Number(submissionId), text: message });
        }

        return Number(submissionId);
    }

    /**
     * Whether the answer to what the calling session sends session `id` comes back to it by default (PP-722): it started
     * that session (`session_start`), or that session runs a task it ran (`task_run`, the run's `reportTo`).
     */
    repliesByDefault(caller: SessionSource, id: number): boolean {
        const { root } = this.#caller(caller);

        if (root === undefined) {
            return false;
        }

        return this.#app.sessionMeta(id as unknown as ConversationId)?.linkedFrom?.id === Number(root) || this.#app.taskRunReporters().get(id) === Number(root);
    }

    /** Whether a line joins the calling session and session `id`, and whether answers come back along it (PP-702). */
    lineTo(caller: SessionSource, id: number): { replies: boolean } | undefined {
        const { root } = this.#caller(caller);
        const line = root === undefined ? undefined : this.#app.sessionRoutes.lineBetween(Number(root), id);

        return line === undefined ? undefined : { replies: line.replies };
    }

    /**
     * Take back a message this session sent that still waits in that session's queue (PP-344: the composer's Edit for
     * Pi): its words and files, to send again changed. One along a line (PP-702) is taken back from there: `read` when
     * Pi there had it already, and is told nobody waits for its answer.
     */
    async unsend(caller: SessionSource, id: number, message: number): Promise<{ text: string; attachments: Attachment[]; read?: boolean }> {
        const { user, root, target } = this.#target(caller, id, true);

        // One held for a frozen session (PP-723): it never went.
        if (message < 0) {
            const held = this.#app.freeze.take(message, root === undefined ? undefined : Number(root));

            if (held === undefined || held.to !== Number(target)) {
                throw new Error(`No message ${message} of this session's waits for #${id}.`);
            }

            return { text: held.text, attachments: [] };
        }

        const routed = root === undefined ? undefined : this.#app.sessionRoutes.message(message);

        if (routed !== undefined && routed.from === Number(root) && routed.to === Number(target) && routed.wants) {
            const was = await this.#app.sessionRoutes.withdraw({ user, from: Number(root) }, message);

            return { text: was.text, attachments: [], read: was.state !== "waiting" };
        }

        // One whose answer would come back (PP-722): none comes once it is taken back.
        const replying = root !== undefined && this.#app.sessionRoutes.reply(message)?.from === Number(root);

        if (!replying) {
            return await this.#app.commands.editQueued(target, user, message, root);
        }

        await this.#app.sessionRoutes.unsending(message, Number(root), "taking");

        try {
            const back = await this.#app.commands.editQueued(target, user, message, root);

            await this.#app.sessionRoutes.unsending(message, Number(root), "done");

            return back;
        } catch (error) {
            await this.#app.sessionRoutes.unsending(message, Number(root), "failed");
            throw error;
        }
    }

    // ─── Lines that carry messages (PP-702, `session-routes.ts`): for drop-ins, for a person ───

    /** The lines between sessions the person sees, their cuts, the stopped sessions holding messages, and the messages. */
    routes(source: SessionSource, limit = 200): RouteView {
        return this.#app.sessionRoutes.view(this.#caller(source).user, limit);
    }

    /**
     * Draw a line between two sessions, or change whether answers come back along it. A person draws any line; a session
     * (Pi) never one a person cut.
     */
    async connect(source: SessionSource, a: number, b: number, replies: boolean): Promise<RouteLine> {
        const { user, root } = this.#caller(source);

        if (root !== undefined && this.#app.sessionRoutes.isCut(a, b)) {
            throw new Error(`Your person cut the line between #${a} and #${b}: only they draw it again.`);
        }

        return await this.#app.sessionRoutes.connect(user, a, b, replies === true);
    }

    /**
     * Cut a line: one a person cuts, Pi does not draw again; one a session cuts (Pi, PP-705) it may draw again. What waits
     * on it is withdrawn, and its senders told.
     */
    async cut(source: SessionSource, line: string): Promise<{ line: RouteLine; withdrawn: number }> {
        const { user, root } = this.#caller(source);

        return await this.#app.sessionRoutes.cut(user, String(line), root === undefined ? undefined : Number(root));
    }

    /** Let a stopped session's waiting messages go to it again. */
    async release(source: SessionSource, to: number): Promise<void> {
        await this.#app.sessionRoutes.release(this.#caller(source).user, to);
    }

    // ─── Freeze (PP-723, `session-freeze.ts`): for drop-ins, for a person ───

    /**
     * Freeze sessions the person `source` means may steer (no new run starts in them; what runs goes on to its end, and
     * what would start one waits), or unfreeze them, sending what waited. Answers the sessions that changed and how many
     * held messages went.
     */
    async freeze(source: SessionSource, ids: readonly number[], frozen: boolean): Promise<{ changed: number[]; released: number }> {
        if (!Array.isArray(ids) || ids.length > 500) {
            throw new Error("host.sessions.freeze: give it up to 500 session ids.");
        }

        return await this.#app.freeze.set(this.#caller(source).user, ids, frozen === true);
    }

    /** The frozen sessions the person `source` means may see, and the messages that wait for them (PP-723). */
    frozen(source: SessionSource): { ids: number[]; held: { id: number; from?: number; to: number; text: string; at: number }[] } {
        const ids = this.#app.freeze.frozen(this.#caller(source).user);

        return { ids, held: this.#app.freeze.held(ids).map((each) => ({ id: -each.id, ...(each.from === undefined ? {} : { from: each.from }), to: each.to, text: clip(each.text, 200), at: each.at })) };
    }

    /**
     * What waits in each of these sessions' queues (PP-723: a Kill names what it withdraws), the person `source` means may
     * see: how many messages, and the first words of each.
     */
    async queued(source: SessionSource, ids: readonly number[]): Promise<Record<string, { count: number; texts: string[] }>> {
        const { user } = this.#caller(source);
        const out: Record<string, { count: number; texts: string[] }> = {};

        for (const id of ids.slice(0, 300)) {
            const target = id as unknown as ConversationId;

            if (this.#app.sessionMeta(target) === undefined || !this.#app.canSee(user, target)) {
                continue;
            }

            const texts = await this.#app.commands.queuedTexts(target);

            if (texts.length > 0) {
                out[String(id)] = { count: texts.length, texts: texts.slice(0, 5).map((text) => clip(text, 120)) };
            }
        }

        return out;
    }

    /** Take a message on a line back, as a person: one not delivered is never seen; one delivered, nobody waits for it. */
    async withdraw(source: SessionSource, message: number): Promise<RouteMessage> {
        const { user, root } = this.#caller(source);

        return await this.#app.sessionRoutes.withdraw(root === undefined ? { user } : { user, from: Number(root) }, message);
    }

    /**
     * A new session for a person, as New session makes it (`{ person }`, from a drop-in: the Grid's New session): in
     * `cwd` (the app's default without one), with its first message as their own words. Answers its id.
     */
    async create(source: SessionSource, request: { cwd?: string; title?: string; message?: string; key: string }): Promise<{ id: number }> {
        const { user, root } = this.#caller(source);

        if (root !== undefined) {
            throw new Error("A session starts sessions with session_start.");
        }

        const { id } = await this.#app.commands.createSession(user, {
            ...(request.cwd === undefined || request.cwd.trim() === "" ? {} : { cwd: request.cwd }),
            ...(request.title === undefined || request.title.trim() === "" ? {} : { title: request.title }),
        });

        if (request.message !== undefined && request.message.trim() !== "") {
            await this.#app.commands.submit(id, user, { text: request.message, requestId: request.key });
        }

        return { id: Number(id) };
    }

    /**
     * The folder groups (PP-76) of the person the calling session works for: theirs to see and change, with sessions they
     * can see. Without an action, what they are now, with each session's title.
     */
    async groups(caller: ConversationId, request: SessionGroupsRequest): Promise<SessionGroupsView & { group?: SessionGroup; titles: Record<string, string> }> {
        const { user } = this.#caller(caller);

        for (const id of Array.isArray(request.sessions) ? request.sessions : []) {
            if (this.#app.sessionMeta(Number(id) as never) === undefined) {
                throw new Error(`There is no session #${String(id)}.`);
            }

            this.#app.requireSee(user, Number(id) as never);
        }

        const answer = request.action === undefined ? await this.#app.sessionGroups.list(user) : await this.#app.sessionGroups.change(user, request);
        const titles = Object.fromEntries(this.#app.sessions(user).map((item) => [String(item.id), item.title ?? "New session"]));

        return { ...answer, titles };
    }

    /**
     * Archive or bring back, settle or un-settle a session, as the person the calling session works for. Answers how many
     * repeating schedules keep running in a session it archived (PP-338).
     */
    async update(caller: SessionSource, id: number, patch: { archived?: boolean; settled?: boolean; folder?: string }): Promise<{ repeating: number }> {
        const { user, target } = this.#target(caller, id, false);
        const { folder, ...rest } = patch;

        // Its folder (PP-723: a card moved into a sector works in the sector's): Pi works there from its next step.
        if (folder !== undefined) {
            if (typeof folder !== "string" || folder.trim() === "") {
                throw new Error("folder is a folder: a path, or machine:<id>:<path>.");
            }

            await this.#app.commands.configure(target, user, { cwd: folder });
        }

        return Object.keys(rest).length === 0 ? { repeating: 0 } : await this.#app.commands.updateSession(target, user, rest);
    }

    /**
     * Archived sessions removed for good (PP-573, `session-remove.ts`), as the person the calling session works for: the
     * owner only. `plan` says, before the card, what each removal does and what stops one; `remove` does it.
     */
    async removalPlan(caller: ConversationId, ids: readonly number[]): Promise<RemovalPlan[]> {
        return await this.#app.sessionRemoval.plan(this.#removing(caller, ids), [...ids]);
    }

    async remove(caller: ConversationId, ids: readonly number[]): Promise<RemovalOutcome[]> {
        return await this.#app.sessionRemoval.remove(this.#removing(caller, ids), [...ids]);
    }

    #removing(caller: ConversationId, ids: readonly number[]): User {
        for (const id of ids) {
            this.#target(caller, id, true);
        }

        return this.#caller(caller).user;
    }

    async stop(caller: ConversationId, id: number): Promise<void> {
        const { user, target } = this.#target(caller, id, true);

        await this.#app.commands.abort(target, user);
    }

    /**
     * Before the card that asks the person: refused at once when it is this session, or when the person may not do it
     * there (`drive`: compact and New context need the session's driver, as from its menu). Answers its line.
     */
    async checkRescue(caller: ConversationId, id: number, drive: boolean, self = false): Promise<string> {
        const { user, target } = this.#target(caller, id, !self);

        if (drive) {
            await this.#app.requireDriver(target, user);
        }

        return this.status(caller, id);
    }

    /**
     * Before session_fork's card: what it forks, in a line, or why not at once. Without `message` (to its end, PP-697) a
     * subagent of a session the person sees too, and nothing that is working now: this session is, on this very call.
     */
    checkFork(caller: ConversationId, id: number, message: number | undefined): string {
        const { target } = this.#target(caller, id, false, true);
        const app = this.#app;
        const subagent = app.sessionMeta(target) === undefined;

        if (subagent && message !== undefined) {
            throw new Error("A subagent is forked to its end only: leave message out.");
        }

        if (message === undefined && app.isBusy(target)) {
            throw new Error(
                target === caller || target === app.rootOf(caller)
                    ? "This session is working, on this very call: fork it before one of the person's messages (message), or to its end from another session once it is idle."
                    : `#${id} is working: wait until it is idle, or stop it, then fork it.`,
            );
        }

        if (!subagent) {
            return this.status(caller, id);
        }

        const parent = app.parentOf(target)!;
        const name = app.subagentsOf(parent).findLast((each) => each.conversationId === target)?.name ?? "subagent";
        const root = app.rootOf(target);

        return `the subagent ${quoted(name, 60)} #${id} of #${String(root)} ${quoted(app.sessionMeta(root)?.title ?? "New session", 60)} · ${app.isBusy(target) ? "working" : "idle"} · ${app.cwdOf(target)}`;
    }

    /**
     * A new session with the history before one of the person messages there (1: the latest), as the person (PP-99);
     * without `message`, all of it to its end, and then a subagent too, which becomes a session of its own (PP-697).
     * This session too (the owner, 2026-10-26): a fork leaves the session it came from as it is, so Pi may branch off
     * its own work, and hand the fork its task with session_send.
     */
    async fork(caller: ConversationId, id: number, message: number | undefined, title?: string): Promise<{ id: number }> {
        const { user, target } = this.#target(caller, id, false, message === undefined);
        const commands = this.#app.commands;
        const made = message === undefined ? await commands.forkToEnd(target, user, { title }) : await commands.forkBefore(target, user, message, title);

        return { id: Number(made.id) };
    }

    /** The menu's New context, as the person: Pi there no longer sees what came before; everyone still can. */
    async newContext(caller: ConversationId, id: number): Promise<void> {
        const { user, target } = this.#target(caller, id, true);

        await this.#app.commands.reset(target, user, undefined);
    }

    /** The menu's Compact, as the person, with what the summary should keep (`focus`). */
    async compact(caller: ConversationId, id: number, focus: string | undefined): Promise<void> {
        const { user, target } = this.#target(caller, id, true);

        await this.#app.commands.compact(target, user, focus);
    }

    /**
     * Wait until the session's run ends (or, when none starts within a few seconds, that it is idle), up to `timeoutMs`;
     * answers its state then and its last answer, or why its run failed.
     */
    async wait(caller: ConversationId, id: number, timeoutMs: number, signal: AbortSignal): Promise<string> {
        const { target } = this.#target(caller, id, false);
        const since = Date.now();
        const until = since + Math.min(MAX_WAIT_MS, Math.max(1000, timeoutMs));
        let ended = false;

        while (!signal.aborted && Date.now() < until) {
            const busy = this.#app.isBusy(target);

            if (!busy && ((this.#app.endedAt(target) ?? 0) >= since || Date.now() - since > START_GRACE_MS)) {
                ended = true;
                break;
            }

            await new Promise((resolve) => setTimeout(resolve, 1000));
        }

        signal.throwIfAborted();
        const view = await (await this.#app.harness.conversation(target, context))!.context(context);
        const last = view.messages.findLast((message) => message.role === "assistant");
        const answer = (await this.#failure(target)) ?? (last === undefined ? undefined : messageLine(last));

        return [
            ended ? "Its run ended." : `Still working after ${Math.round((Date.now() - since) / 1000)} s.`,
            this.status(caller, id),
            ...(answer === undefined ? [] : [READ_OPEN, defang(answer), READ_CLOSE]),
        ].join("\n");
    }

    /** The calls waiting for approval in the sessions the person sees. */
    approvals(caller: ConversationId): string[] {
        const { user } = this.#caller(caller);

        return this.#app.approvals
            .all()
            .filter((request) => this.#app.canSee(user, this.#app.rootOf(request.conversationId)))
            .map(
                (request) =>
                    `${request.id}: session #${String(this.#app.rootOf(request.conversationId))} · ${request.tool} ${quoted(request.subject, 200)} · ${quoted(request.reason, 200)}`,
            );
    }

    async deny(caller: ConversationId, approvalId: string): Promise<void> {
        const { user } = this.#caller(caller);

        try {
            if (!(await this.#app.answerApproval(approvalId, false, user))) {
                throw new Error(`No call waits as ${approvalId}.`);
            }
        } catch (error) {
            throw new Error(error instanceof HttpError ? error.message : String(error));
        }
    }
}
