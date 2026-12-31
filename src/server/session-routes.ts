/**
 * Lines that carry messages between two sessions, with the answer coming back along them (PP-702, epic PP-700; the
 * owner's form ACAGNWAQ). A person draws a line between two sessions on the Grid; from then on what one sends the other
 * with `session_send` goes along it, and when the person chose "answers come back", the other's answer to it is sent back
 * to the sender as a message of its own.
 *
 * How this differs from pi-pocket's linked sessions and Agent Teams, removed on 2026-10-17 (DESIGN.md "Lines that carry
 * messages"): those reported every started session's end to its lead by themselves, kept reports in queues that a stop,
 * a failed run, a spend limit or a restart could lose or send twice (pi-pocket #557, #558, #578, #586), and let a lead
 * start teams on its own. Here:
 *
 * - Nothing routes until a person draws the line, between two sessions they may see and steer; a line they cut stays cut
 *   for Pi (`cuts`): only a person draws it again.
 * - Each message that waits for an answer is delivered in a run of its own, only when its session is idle and no other
 *   such message is out there (Pi reads queued messages together and answers them in one, so one answer for several
 *   would be no one's). Later ones wait here, on the line, not in the session's queue.
 * - Its answer is what the durable submission says answered it (`SubmissionRecord.answer`), read after the run ends; the
 *   message and the answer go with request ids made from the message's number, so a retry after a restart finds the
 *   first and nothing is sent twice. Delivered messages are watched again at a start.
 * - A stopped or failed run tells the sender at once; a stopped session gets no more of them by itself (held) until it
 *   runs again or the person lets them go. The sender (or the person) takes back a message: one not delivered is never
 *   seen; one delivered tells the other side nobody waits for its answer.
 * - Every message counts toward the sender's hourly limit (`session-control.ts`); an answer coming back waits for none.
 *
 * Replies with no line (PP-722): a `session_send` that wants its answer back (by default from the session that started the
 * other, or ran its task) goes as any message goes, and the answer of the run it joins (its submission's) comes back to
 * the sender once, as `[reply from #N …]`, waking it if idle; one taken back (`session_unsend`) gets none. A later run's
 * answers do not come back. Watched again at a start, as delivered messages are.
 *
 * Kept in `<data>/session-routes.json`, written whole and renamed into place: the lines, the cuts, the newest
 * `KEEP_MESSAGES` messages (the Grid's Activity), and the replies still out with the newest `KEEP_REPLIES` settled.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, SubmissionId } from "@earendil-works/pi-durable";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { PocketApp } from "./app.ts";
import type { User } from "./config.ts";

const context = BACKGROUND_CONTEXT;

/** The messages kept: the newest, beyond those still out. */
export const KEEP_MESSAGES = 500;
/** The settled replies kept, beyond those still out. */
const KEEP_REPLIES = 200;
/** How long a message's words are, at most. */
const MAX_TEXT = 100_000;
/** How much of an answer the ledger keeps (the Activity's and a line's label); the sender gets it whole. */
const ANSWER_KEPT = 600;
/** The answer sent back, at most. */
const ANSWER_SENT = 60_000;
/** A check of every line now and then, for an end this process did not hear. */
const CHECK_EVERY_MS = 5_000;

/** A line two sessions message each other along; `replies`: the answer to each message comes back along it. */
export type RouteLine = { id: string; a: number; b: number; replies: boolean; by: string; at: number };
/**
 * A pair cut: one a person cut, Pi does not draw again (only a person does); one Pi cut (`session`: the session that cut
 * it, for its person, PP-705) holds nobody back.
 */
export type RouteCut = { a: number; b: number; by: string; at: number; session?: number };
/**
 * Where a message is: waiting on the line, delivered (its run is on), answered, failed or stopped before an answer,
 * withdrawn (taken back, or its line cut), or sent (a line without answers: it went as any message goes).
 */
export type RouteState = "waiting" | "delivering" | "delivered" | "answered" | "failed" | "stopped" | "withdrawn" | "sent";
export type RouteMessage = {
    id: number;
    line: string;
    from: number;
    to: number;
    /** The person the sender worked for: the message goes as theirs, sent by the session. */
    by: string;
    text: string;
    at: number;
    /** Its answer comes back along the line. */
    wants: boolean;
    state: RouteState;
    /** The session call's key that sent it (a retried call finds it). */
    key?: string;
    submission?: number;
    deliveredAt?: number;
    endedAt?: number;
    /** The start of its answer, as the sender got it. */
    answer?: string;
    /** Why it failed, stopped, or was withdrawn. */
    why?: string;
};
/** What a person sees of the lines: those between sessions they may see, and the messages along them. */
export type RouteView = { lines: RouteLine[]; cuts: RouteCut[]; messages: RouteMessage[]; held: number[] };
/** What drop-ins hear (`host.sessions.on(…, "routes")`): the lines changed, or a message did. */
export type RouteEvent = { kind: "lines"; lines: RouteLine[]; cuts: RouteCut[]; held: number[] } | { kind: "message"; message: RouteMessage };

/**
 * A `session_send` message whose answer comes back with no line (PP-722), by its submission's number (`id`): out (its run
 * is to come or on), being taken back (`unsending`), answered, failed or stopped before an answer, or withdrawn.
 */
export type SendReply = {
    id: number;
    from: number;
    to: number;
    by: string;
    /** The start of the message, as the reply names it. */
    text: string;
    at: number;
    state: "out" | "unsending" | "answered" | "failed" | "stopped" | "withdrawn";
    endedAt?: number;
};

type Store = { seq: number; lines: RouteLine[]; cuts: RouteCut[]; messages: RouteMessage[]; held: number[]; replies: SendReply[] };
/** Who a message to tell is about: a line's message, or a reply's. */
type About = { id: number; from: number; to: number; by: string };

const pairOf = (a: number, b: number) => (a < b ? `${a}|${b}` : `${b}|${a}`);
const clip = (text: string, most: number) => (text.length > most ? `${text.slice(0, most - 1)}…` : text);
const quoted = (text: string, most = 60) => `"${clip(text.replace(/\s+/g, " ").trim(), most)}"`;
const OUT: readonly RouteState[] = ["waiting", "delivering", "delivered"];

export class SessionRoutes {
    readonly #app: PocketApp;
    readonly #file: string;
    #store: Store;
    /** One change to the store at a time: delivering, settling, and people's changes go in turn. */
    #turn: Promise<unknown> = Promise.resolve();
    /** Delivered messages whose end is awaited now, by number. */
    readonly #watched = new Set<number>();
    readonly #stops: (() => void)[] = [];
    #closed = false;

    constructor(app: PocketApp, dataDir: string) {
        this.#app = app;
        this.#file = join(dataDir, "session-routes.json");
        this.#store = existsSync(this.#file) ? (JSON.parse(readFileSync(this.#file, "utf8")) as Store) : { seq: 0, lines: [], cuts: [], messages: [], held: [], replies: [] };
        this.#store.held ??= [];
        this.#store.replies ??= [];
    }

    /** From when work resumes: delivered messages are watched again, a run's end delivers the next, and a check now and then. */
    start(): void {
        this.#stops.push(
            this.#app.phoneEvents.subscribe((event) => {
                if ((event.kind === "done" || event.kind === "failed") && event.session > 0) {
                    void this.pump();
                }
            }),
        );

        const timer = setInterval(() => void this.pump(), CHECK_EVERY_MS);

        timer.unref();
        this.#stops.push(() => clearInterval(timer));

        for (const message of this.#store.messages) {
            if (message.state === "delivered" && message.submission !== undefined) {
                this.#watch(message.id, message.submission);
            }
        }

        for (const each of this.#store.replies) {
            if (each.state === "out" || each.state === "unsending") {
                this.#watchReply(each.id);
            }
        }

        void this.pump();
    }

    close(): void {
        this.#closed = true;

        for (const stop of this.#stops.splice(0)) {
            stop();
        }
    }

    // ─── Reading ───

    /** The line between two sessions, if one is drawn. */
    lineBetween(a: number, b: number): RouteLine | undefined {
        const pair = pairOf(a, b);

        return this.#store.lines.find((line) => pairOf(line.a, line.b) === pair);
    }

    /** Whether a person cut the line between two sessions (Pi does not draw it again); a cut of Pi's own does not count. */
    isCut(a: number, b: number): boolean {
        const pair = pairOf(a, b);

        return this.#store.cuts.some((cut) => cut.session === undefined && pairOf(cut.a, cut.b) === pair);
    }

    /** The lines, cuts and messages between sessions `user` may see both ends of; messages newest last, up to `limit`. */
    view(user: User, limit = 200): RouteView {
        const sees = (id: number) => this.#app.canSee(user, id as unknown as ConversationId);
        const both = (a: number, b: number) => sees(a) && sees(b);

        return {
            lines: this.#store.lines.filter((line) => both(line.a, line.b)),
            cuts: this.#store.cuts.filter((cut) => both(cut.a, cut.b)),
            messages: this.#store.messages.filter((message) => both(message.from, message.to)).slice(-Math.max(1, Math.min(KEEP_MESSAGES, limit))),
            held: this.#store.held.filter(sees),
        };
    }

    /** A message by number. */
    message(id: number): RouteMessage | undefined {
        return this.#store.messages.find((each) => each.id === id);
    }

    // ─── People's changes ───

    /** Draw a line between two sessions (or change whether answers come back along it): a person who sees and steers both. */
    connect(user: User, a: number, b: number, replies: boolean): Promise<RouteLine> {
        return this.#queue(() => {
            this.#steers(user, [a, b]);

            if (a === b) {
                throw new Error("A line joins two sessions: these are one.");
            }

            const pair = pairOf(a, b);
            const known = this.lineBetween(a, b);

            this.#store.cuts = this.#store.cuts.filter((cut) => pairOf(cut.a, cut.b) !== pair);

            if (known !== undefined) {
                known.replies = replies;
                this.#linesChanged();

                return { ...known };
            }

            const line: RouteLine = { id: `l${++this.#store.seq}`, a, b, replies, by: user.id, at: Date.now() };

            this.#store.lines.push(line);
            this.#linesChanged();

            return { ...line };
        });
    }

    /**
     * Cut a line: it stays cut for Pi, when a person cut it (`session`: the session that cut it for `user`, whose cut
     * holds nobody back, PP-705). What waits on it is withdrawn; what is out there gets its answer no more: each sender
     * is told.
     */
    cut(user: User, lineId: string, session?: number): Promise<{ line: RouteLine; withdrawn: number }> {
        return this.#queue(async () => {
            const line = this.#store.lines.find((each) => each.id === lineId);

            if (line === undefined) {
                throw new Error(`There is no line ${lineId}.`);
            }

            this.#steers(user, [line.a, line.b]);
            this.#store.lines = this.#store.lines.filter((each) => each !== line);
            this.#store.cuts = [
                ...this.#store.cuts.filter((cut) => pairOf(cut.a, cut.b) !== pairOf(line.a, line.b)),
                { a: line.a, b: line.b, by: user.id, at: Date.now(), ...(session === undefined ? {} : { session }) },
            ];

            const out = this.#store.messages.filter((message) => message.line === line.id && OUT.includes(message.state));

            for (const message of out) {
                const read = message.state !== "waiting";

                this.#set(message, { state: "withdrawn", why: "its line was cut", endedAt: Date.now() });
                await this.#tell(
                    message.from,
                    message,
                    read
                        ? `The line to #${message.to} was cut: the answer to your message ${message.id} (${quoted(message.text)}) will not come back.`
                        : `The line to #${message.to} was cut before your message ${message.id} (${quoted(message.text)}) went: #${message.to} never saw it.`,
                    "cut",
                );

                if (read) {
                    await this.#tell(message.to, message, `Nobody waits for your answer to message ${message.id} from #${message.from} any more: its line was cut.`, "unwaited", "steer");
                }
            }

            this.#linesChanged();

            return { line: { ...line }, withdrawn: out.length };
        });
    }

    /** Let a stopped session's waiting messages go to it again. */
    release(user: User, to: number): Promise<void> {
        return this.#queue(() => {
            this.#steers(user, [to]);
            this.#release(to);
        }).then(() => this.pump());
    }

    /**
     * Take a message back: the sender session (`from`, its own only) or a person who sees both ends. One still waiting is
     * never seen; one delivered stays where it is, its session told nobody waits for its answer. Answers it as it was.
     */
    withdraw(who: { user: User; from?: number }, id: number): Promise<RouteMessage> {
        return this.#queue(async () => {
            const message = this.message(id);

            if (message === undefined || (who.from !== undefined && message.from !== who.from)) {
                throw new Error(`There is no message ${id} of yours on a line.`);
            }

            this.#steers(who.user, [message.from, message.to]);

            if (!OUT.includes(message.state)) {
                throw new Error(`Message ${id} is ${message.state} already: there is nothing to take back.`);
            }

            const read = message.state !== "waiting";
            const was = { ...message };

            this.#set(message, { state: "withdrawn", why: who.from === undefined ? "taken back by a person" : "taken back by its sender", endedAt: Date.now() });

            if (read) {
                await this.#tell(message.to, message, `Nobody waits for your answer to message ${message.id} from #${message.from} any more: it was taken back.`, "unwaited", "steer");
            }

            if (who.from === undefined) {
                await this.#tell(message.from, message, `Your message ${message.id} to #${message.to} (${quoted(message.text)}) was taken back by your person${read ? "; its answer will not come back" : " before it went"}.`, "taken");
            }

            return was;
        }).finally(() => void this.pump());
    }

    // ─── Sessions' messages ───

    /**
     * A message from session `from` to `to`, along their line (`session_send`): one whose answer comes back waits here
     * for its turn; on a line without answers it went already (`submission`), and is noted. A retried call (`key`) finds
     * the first. Answers its number.
     */
    queue(request: { from: number; to: number; by: string; text: string; key: string; submission?: number }): Promise<RouteMessage> {
        return this.#queue(() => {
            const line = this.lineBetween(request.from, request.to);

            if (line === undefined) {
                throw new Error(`No line joins #${request.from} and #${request.to}.`);
            }

            const known = this.#store.messages.find((each) => each.key === request.key && each.from === request.from);

            if (known !== undefined) {
                return { ...known };
            }

            const message: RouteMessage = {
                id: ++this.#store.seq,
                line: line.id,
                from: request.from,
                to: request.to,
                by: request.by,
                text: clip(request.text, MAX_TEXT),
                at: Date.now(),
                wants: line.replies && request.submission === undefined,
                state: line.replies && request.submission === undefined ? "waiting" : "sent",
                key: request.key,
                ...(request.submission === undefined ? {} : { submission: request.submission, deliveredAt: Date.now() }),
            };

            this.#store.messages.push(message);
            this.#trim();
            this.#messageChanged(message);

            return { ...message };
        }).finally(() => void this.pump());
    }

    // ─── Replies with no line (PP-722) ───

    /** A reply that waits, or came, by its message's submission number. */
    reply(id: number): SendReply | undefined {
        return this.#store.replies.find((each) => each.id === id);
    }

    /**
     * The answer to message `submission` (sent from `from` to `to` as any message goes) comes back to `from` once, when the
     * run it joins ends. A retried call finds the first.
     */
    expectReply(request: { from: number; to: number; by: string; submission: number; text: string }): Promise<SendReply> {
        return this.#queue(() => {
            const known = this.reply(request.submission);

            if (known !== undefined) {
                return { ...known };
            }

            const each: SendReply = {
                id: request.submission,
                from: request.from,
                to: request.to,
                by: request.by,
                text: clip(request.text, ANSWER_KEPT),
                at: Date.now(),
                state: "out",
            };

            this.#store.replies.push(each);
            this.#trimReplies();
            this.#save();
            this.#watchReply(each.id);

            return { ...each };
        });
    }

    /**
     * Its sender takes message `id` back (`session_unsend`): `taking` while it does (the run's end, if it comes meanwhile
     * as taken back, says nothing), then `done` whether it went: taken back, no reply comes; else it goes on as it was.
     */
    unsending(id: number, from: number, step: "taking" | "done" | "failed"): Promise<void> {
        return this.#queue(() => {
            const each = this.reply(id);

            if (each === undefined || each.from !== from) {
                return;
            }

            if (step === "taking" && each.state === "out") {
                each.state = "unsending";
            } else if (step === "done" && (each.state === "out" || each.state === "unsending")) {
                Object.assign(each, { state: "withdrawn", endedAt: Date.now() });
            } else if (step === "failed" && each.state === "unsending") {
                each.state = "out";
            } else {
                return;
            }

            this.#save();
        });
    }

    /** Await the run's end of a reply's message, then send its answer back, or say why there is none. */
    #watchReply(id: number): void {
        const key = -id;

        if (this.#watched.has(key)) {
            return;
        }

        this.#watched.add(key);
        void (async () => {
            const handle = await this.#app.harness.submission(id as unknown as SubmissionId, context);
            const record = handle === undefined ? undefined : await handle.wait(context);

            await this.#queue(() => this.#settleReply(id, record));
        })()
            .catch((error: unknown) => this.#app.log(`routes: reply to ${id}: ${error instanceof Error ? error.message : String(error)}`))
            .finally(() => this.#watched.delete(key));
    }

    async #settleReply(id: number, record: { status: "done" | "unanswered"; answer?: unknown; reason?: string; detail?: unknown } | undefined): Promise<void> {
        const each = this.reply(id);

        if (this.#closed || each === undefined || (each.state !== "out" && each.state !== "unsending")) {
            return;
        }

        const to = each.to;
        const title = quoted(this.#app.sessionMeta(to as unknown as ConversationId)?.title ?? "");

        if (record?.status === "done" && record.answer !== undefined) {
            const answer = (await this.#answerText(to, record.answer)) || "(no words: it answered with what it did)";

            await this.#tell(each.from, each, `[reply from #${to} ${title} to your message ${id} (${quoted(each.text)})]\n\n${clip(answer, ANSWER_SENT)}`, "reply", "followUp", false);
            Object.assign(each, { state: "answered", endedAt: Date.now() });
            this.#save();

            return;
        }

        const stopped = record?.status === "unanswered" && record.reason === "aborted";

        // Taken back by its sender: nobody is told.
        if (stopped && each.state === "unsending") {
            Object.assign(each, { state: "withdrawn", endedAt: Date.now() });
            this.#save();

            return;
        }

        const why = record === undefined ? "its message is gone" : stopped ? "it was stopped" : describeReason(record.reason, record.detail);

        await this.#tell(
            each.from,
            each,
            stopped
                ? `[reply from #${to} ${title}: it was stopped before it answered your message ${id} (${quoted(each.text)})]`
                : `[reply from #${to} ${title}: its run failed before it answered your message ${id} (${quoted(each.text)}): ${why}]`,
            "reply-ended",
            "followUp",
            false,
        );
        Object.assign(each, { state: stopped ? "stopped" : "failed", endedAt: Date.now() });
        this.#save();
    }

    /** Deliver what waits, to each session that is free for it: one message out at a time to each. */
    pump(): Promise<void> {
        if (this.#closed) {
            return Promise.resolve();
        }

        return this.#queue(async () => {
            // A stopped session that runs again (someone sent it something) takes what waits for it once it is free.
            for (const to of this.#store.held) {
                if (this.#app.isBusy(to as unknown as ConversationId) && !this.#store.messages.some((each) => each.to === to && each.state === "delivered")) {
                    this.#release(to);
                }
            }

            const targets = [...new Set(this.#store.messages.filter((each) => each.state === "waiting" || each.state === "delivering").map((each) => each.to))];

            for (const to of targets) {
                await this.#deliverNext(to);
            }
        }).catch((error: unknown) => this.#app.log(`routes: ${error instanceof Error ? error.message : String(error)}`));
    }

    async #deliverNext(to: number): Promise<void> {
        const app = this.#app;
        const target = to as unknown as ConversationId;
        const waiting = this.#store.messages.filter((each) => each.to === to && (each.state === "waiting" || each.state === "delivering"));
        // One a restart cut off while it went: the same request id finds what went, if it did.
        const next = waiting.find((each) => each.state === "delivering") ?? waiting[0];

        if (next === undefined || this.#store.messages.some((each) => each.to === to && each.state === "delivered")) {
            return;
        }

        const meta = app.sessionMeta(target);

        if (meta === undefined || meta.archived === true) {
            for (const message of waiting) {
                this.#set(message, { state: "failed", why: meta === undefined ? "its session is gone" : "its session was archived", endedAt: Date.now() });
                await this.#tell(message.from, message, `Your message ${message.id} to #${to} (${quoted(message.text)}) did not go: #${to} ${meta === undefined ? "is gone" : "was archived"}.`, "gone");
            }

            return;
        }

        // A frozen session (PP-723, `session-freeze.ts`) gets none until it is unfrozen; then `pump` delivers again.
        if (next.state === "waiting" && (this.#store.held.includes(to) || app.freeze.isFrozen(target) || app.isBusy(target) || app.sessionState(target)?.waiting === true)) {
            return;
        }

        const user = app.config.userById(next.by);

        if (user === undefined) {
            this.#set(next, { state: "failed", why: "its person is no longer in the app", endedAt: Date.now() });

            return;
        }

        this.#set(next, { state: "delivering" });
        this.#save();

        try {
            const { submissionId } = await app.commands.submit(
                target,
                user,
                {
                    text: `${next.text}\n\n(Message ${next.id}, along the grid's line from #${next.from}: your last answer in this run goes back to it as the answer.)`,
                    requestId: `route-${next.id}`,
                    mode: "followUp",
                },
                `session #${next.from} ${quoted(app.sessionMeta(next.from as unknown as ConversationId)?.title ?? "")}`,
            );

            this.#set(next, { state: "delivered", submission: Number(submissionId), deliveredAt: Date.now() });
            this.#watch(next.id, Number(submissionId));
        } catch (error) {
            const why = error instanceof Error ? error.message : String(error);

            this.#set(next, { state: "failed", why, endedAt: Date.now() });
            await this.#tell(next.from, next, `Your message ${next.id} to #${to} (${quoted(next.text)}) did not go: ${why}`, "refused");
        }
    }

    /** Await a delivered message's end (its run's), then send its answer back, or say why there is none. */
    #watch(id: number, submission: number): void {
        if (this.#watched.has(id)) {
            return;
        }

        this.#watched.add(id);
        void (async () => {
            const handle = await this.#app.harness.submission(submission as unknown as SubmissionId, context);
            const record = handle === undefined ? undefined : await handle.wait(context);

            await this.#queue(() => this.#settle(id, record));
        })()
            .catch((error: unknown) => this.#app.log(`routes: message ${id}: ${error instanceof Error ? error.message : String(error)}`))
            .finally(() => {
                this.#watched.delete(id);
                void this.pump();
            });
    }

    async #settle(id: number, record: { status: "done" | "unanswered"; answer?: unknown; reason?: string; detail?: unknown } | undefined): Promise<void> {
        const message = this.message(id);

        // Taken back, or its line cut, meanwhile: its answer goes nowhere. A closed router leaves it to the next process.
        if (this.#closed || message === undefined || message.state !== "delivered") {
            return;
        }

        const to = message.to;

        if (record?.status === "done" && record.answer !== undefined) {
            const answer = (await this.#answerText(to, record.answer)) || "(no words: it answered with what it did)";

            // The answer goes first, then the note that it went: a restart in between sends it again with the same request
            // id, which finds the first.
            await this.#tell(
                message.from,
                message,
                `Answer from #${to} to your message ${message.id} (${quoted(message.text)}), along the grid's line:\n\n${clip(answer, ANSWER_SENT)}`,
                "answer",
            );
            this.#set(message, { state: "answered", answer: clip(answer.replace(/\s+/g, " ").trim(), ANSWER_KEPT), endedAt: Date.now() });

            return;
        }

        const stopped = record?.status === "unanswered" && record.reason === "aborted";
        const why = record === undefined ? "its message is gone" : stopped ? "it was stopped" : describeReason(record.reason, record.detail);

        if (stopped) {
            // A stopped session does not go on by itself: the rest wait until it runs again, or the person lets them go.
            if (!this.#store.held.includes(to)) {
                this.#store.held.push(to);
                this.#linesChanged();
            }
        }

        await this.#tell(
            message.from,
            message,
            stopped
                ? `#${to} was stopped before it answered your message ${message.id} (${quoted(message.text)}). What else waits for it there waits until it runs again.`
                : `#${to}'s run failed before it answered your message ${message.id} (${quoted(message.text)}): ${why}`,
            "ended",
        );
        this.#set(message, { state: stopped ? "stopped" : "failed", why, endedAt: Date.now() });
    }

    /** The words of an answer entry. */
    async #answerText(to: number, entry: unknown): Promise<string> {
        const conversation = await this.#app.harness.conversation(to as unknown as ConversationId, context);
        const page = await conversation?.entries({ minEntryId: entry as never, maxEntryId: entry as never }, 1, undefined, context);
        const found = page?.items[0] as { kind?: string; model?: { content?: { type: string; text?: string }[] }[] } | undefined;
        const text = (found?.model?.[0]?.content ?? []).flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : [])).join("\n").trim();

        return this.#app.secrets.redact(text, to);
    }

    /**
     * A message to a session about one of these, sent once (`what` names it in its request id); a session gone hears
     * nothing. `steer`: into the run that works on it now, for one that need not start a run of its own. `along`: it
     * says it came along the grid's line.
     */
    async #tell(session: number, message: About, text: string, what: string, mode: "followUp" | "steer" = "followUp", along = true): Promise<void> {
        const app = this.#app;
        const target = session as unknown as ConversationId;
        const user = app.config.userById(message.by);
        const meta = app.sessionMeta(target);

        if (user === undefined || meta === undefined || meta.archived === true) {
            return;
        }

        const other = session === message.from ? message.to : message.from;

        try {
            await app.commands.submit(
                target,
                user,
                { text, requestId: `route-${what}-${message.id}`, mode },
                `session #${other} ${quoted(app.sessionMeta(other as unknown as ConversationId)?.title ?? "")}${along ? " (along the grid's line)" : ""}`,
            );
        } catch (error) {
            app.log(`routes: could not tell #${session} of message ${message.id}: ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    // ─── The store ───

    /** In the store's queue, right before its change (PP-730's step check): the person as they are now. */
    #steers(user: User, ids: readonly number[]): void {
        this.#app.requireSteer(user);

        for (const id of ids) {
            if (this.#app.sessionMeta(id as unknown as ConversationId) === undefined) {
                throw new Error(`There is no session #${id}.`);
            }

            this.#app.rightNow(user, id as unknown as ConversationId, "steer");
        }
    }

    #release(to: number): void {
        if (this.#store.held.includes(to)) {
            this.#store.held = this.#store.held.filter((each) => each !== to);
            this.#linesChanged();
        }
    }

    #set(message: RouteMessage, patch: Partial<RouteMessage>): void {
        Object.assign(message, patch);
        this.#save();
        this.#messageChanged(message);
    }

    /** The newest messages stay, and every one still out. */
    #trim(): void {
        const extra = this.#store.messages.length - KEEP_MESSAGES;

        if (extra <= 0) {
            return;
        }

        let dropping = extra;

        this.#store.messages = this.#store.messages.filter((message) => {
            if (dropping > 0 && !OUT.includes(message.state)) {
                dropping -= 1;

                return false;
            }

            return true;
        });
    }

    /** The newest settled replies stay, and every one still out. */
    #trimReplies(): void {
        let dropping = this.#store.replies.length - KEEP_REPLIES;

        if (dropping <= 0) {
            return;
        }

        this.#store.replies = this.#store.replies.filter((each) => {
            if (dropping > 0 && each.state !== "out" && each.state !== "unsending") {
                dropping -= 1;

                return false;
            }

            return true;
        });
    }

    #save(): void {
        mkdirSync(dirname(this.#file), { recursive: true });
        const temporary = `${this.#file}.tmp`;

        writeFileSync(temporary, JSON.stringify(this.#store));
        renameSync(temporary, this.#file);
    }

    #linesChanged(): void {
        this.#save();
        this.#app.sessionFeed.routed({ kind: "lines", lines: this.#store.lines, cuts: this.#store.cuts, held: this.#store.held }, null);
    }

    #messageChanged(message: RouteMessage): void {
        this.#app.sessionFeed.routed({ kind: "message", message: { ...message } }, [message.from, message.to]);
    }

    /** Run `work` after what was asked before it: changes to the store go one at a time. */
    #queue<T>(work: () => T | Promise<T>): Promise<T> {
        const run = this.#turn.then(work, work);

        this.#turn = run.catch(() => undefined);

        return run;
    }
}

/** Why a run ended without an answer, in words. */
function describeReason(reason: string | undefined, detail: unknown): string {
    const words: Record<string, string> = {
        run_failed: "its run failed",
        turn_limit: "it reached its turn limit",
        nothing_to_answer: "it had nothing to answer",
    };
    const said = detail === undefined ? "" : `: ${clip(typeof detail === "string" ? detail : JSON.stringify(detail), 400)}`;

    return `${words[reason ?? ""] ?? reason ?? "it ended without an answer"}${said}`;
}
