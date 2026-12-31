/**
 * Messages to Pi that go out later, or on repeat. Each schedule is a durable task that sleeps until its time, sends
 * its message, and for a repeat goes back to sleep until the next time. A restart while it sleeps continues the
 * sleep, and one that comes after the time sends at once. Each sending has its own request id, so a restart in the
 * middle of one never sends twice. A schedule goes out only while its person may still steer the session and no
 * spend limit is reached; otherwise it is cancelled, with a line in the chat saying why. A repeat that a spend limit
 * holds back skips that time instead (PP-596, from pi-pocket 0.33's c7ed30fb, #513 by Tanner Middleton): counted on
 * the schedule, said in the chat, and it goes out again once the limit is raised or a new month starts. A repeat whose last message
 * still waits in the session's queue sends no other (PP-571, from pi-pocket 0.29, John Ross and Tanner Middleton): that
 * time is skipped, counted on the schedule, and said in the chat, so messages do not pile up behind a session that cannot
 * answer.
 *
 * PP-574 (from pi-pocket 0.29–0.30: #303 by vitalNohj, #324 by Tanner Middleton, #342 by zahradil): a schedule can be
 * paused and resumed (a new task takes it over, so a sending under way when it was paused is the last); a repeat every
 * so many minutes can run only inside a time window (`when.ts`); and a repeat can compact the session before each
 * sending, keeping its last run and what came since. The schedules extension (`extensions/schedules.ts`) installs the
 * task and gives Pi a tool to schedule its own follow-ups; while it is off, nothing goes out.
 */
import { randomUUID } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import {
    AgentDoc,
    type CompactionResult,
    type CompactionSettings,
    type ConversationId,
    configure,
    defineTask,
    LiveDoc,
    type Task,
    type TaskId,
    type TaskRuntime,
    type Tx,
} from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import { addActivity } from "./collab.ts";
import { ChatDoc, type ChatMessage, type Schedule, ScheduleDoc } from "./docs.ts";
import { describe, HttpError } from "./errors.ts";
import { FROM_PREFIX } from "./entry-format.ts";
import type { StepCheck } from "./step-check.ts";
import { snippet } from "./projection.ts";
import { ownRequest, requestFor } from "./requests.ts";
import { FROZEN_RETRY_MS } from "./session-freeze.ts";
import { afterStops } from "./stop-gate.ts";
import { nextRepeat, outsideWindow, parseWhen } from "./when.ts";

const context = BACKGROUND_CONTEXT;

/** How a scheduled message starts, so Pi (and people reading along) know it was set up earlier. */
export const SCHEDULED_PREFIX = "[scheduled] ";
/** The extension that runs schedules; while it is off, none go out and none can be set up. */
export const SCHEDULES_EXTENSION = "pocket-schedules";
const MAX_SCHEDULES = 50;
const MAX_TEXT = 4000;

/**
 * `last`: given by a pause that handed the schedule to this task, the request id of the message it sent last (while it
 * has sent `runs` in all), so the check for a message that still waits finds that one too.
 */
type ScheduleInput = { scheduleId: string; last?: { runs: number; request: string } };
/** `restore`: the conversation's own compaction settings from before, null for none. */
type ScheduleState =
    | { phase: "wait" }
    | { phase: "send"; compacted?: true }
    | { phase: "compact"; restore: CompactionSettings | null; compaction?: TaskId<CompactionResult> };
type Runtime = TaskRuntime<ScheduleInput, ScheduleState, null, object>;

/** The schedule as stored now; undefined once it was cancelled, or handed to another task by a pause or a resume. */
async function stored(runtime: Runtime, scheduleId: string, context: Context): Promise<Schedule | undefined> {
    const schedule = (await runtime.snapshot(ScheduleDoc, runtime.conversationId, context))?.items[scheduleId];

    return ownedBy(schedule, runtime) ? schedule : undefined;
}

/** Whether `runtime`'s task is the one that sends `schedule` now: a pause or a resume hands it to a new task. */
const ownedBy = (schedule: Schedule | undefined, runtime: Runtime): schedule is Schedule =>
    schedule !== undefined && String(schedule.taskId) === String(runtime.taskId);

/** A schedule by the id someone gave: only one of its own, never an object's built-in (`__proto__`, `constructor`). */
const own = (items: Record<string, Schedule>, id: string): Schedule | undefined => (Object.hasOwn(items, id) ? items[id] : undefined);

/** How long a paused schedule's task sleeps before it looks again: it keeps a live task, so the board still finds it. */
const PAUSED_RECHECK_MS = 30 * 24 * 60 * 60_000;

const finished = { status: "terminal", outcome: { status: "completed", result: null } } as const;

/**
 * The request id of a schedule's sending number `run`. Sent as the person who set it up, so it shows as theirs. Pi's own
 * are sent as Pi's, but as the work of whom Pi worked for when it set them up.
 */
function sendingRequest(schedule: Schedule, run: number): string {
    const sending = `${String(schedule.taskId)}-${run}`;

    return schedule.by !== undefined
        ? ownRequest(schedule.by, `schedule-${sending}`)
        : schedule.requestedBy !== undefined
          ? requestFor(schedule.requestedBy, `schedule-${sending}`)
          : `schedule:${sending}`;
}

/** The request id of the message a schedule sent last, from the task that sends it now; undefined before the first. */
function lastSending(schedule: Schedule, input: ScheduleInput | undefined): string | undefined {
    if (input?.last !== undefined && input.last.runs === schedule.runs) {
        return input.last.request;
    }

    return schedule.runs > 0 ? sendingRequest(schedule, schedule.runs - 1) : undefined;
}

/** Who the chat names for a skipped time: no person did it. */
const SCHEDULER = { id: "pi", name: "Schedules" };

/**
 * Say in the chat that a schedule skipped a time. Times are 10 minutes apart at least, so a session that cannot take its
 * messages for hours would get a line for each: while nothing else is said, the last line counts them instead.
 */
function sayWhatWasSkipped(chat: { messages: ChatMessage[] }, text: string, now: number, reason: string): void {
    const what = `skipped “${snippet(text, 60)}”`;
    const why = `${reason}.`;
    const last = chat.messages.at(-1);
    const times = /^skipped “.*” (\d+) times:/s.exec(last?.text ?? "");

    if (last?.kind === "event" && last.userId === SCHEDULER.id && last.name === SCHEDULER.name && last.text.startsWith(what) && last.text.endsWith(why)) {
        last.text = `${what} ${(times === null ? 1 : Number(times[1])) + 1} times: ${why}`;
        last.at = now;

        return;
    }

    addActivity(chat, SCHEDULER, `${what}: ${why}`, now);
}

export type ScheduleRequest = {
    /** When it goes out (`in 30m`, `every weekday 8:00`, …), followed by the message unless `text` is given. */
    when: string;
    text?: string;
    /** The time zone its clock times mean; the server's when absent. */
    zone?: string;
    /** Who sets it up; absent for Pi. */
    by?: { id: string; name: string };
    /** When Pi sets it up: whom Pi works for. */
    requestedBy?: string;
    /** The same key sets up the same schedule once: a tool call replayed after a restart finds the one it made. */
    key?: string;
    /** Before each sending, summarize everything before its last message (only a repeat has one). */
    compactBefore?: boolean;
};

export class Schedules {
    readonly #app: PocketApp;
    /** The durable task behind each schedule; the schedules extension installs it. */
    readonly task: Task<ScheduleInput, ScheduleState, null, object>;

    constructor(app: PocketApp) {
        this.#app = app;
        this.task = defineTask<ScheduleInput, ScheduleState, null>({
            name: "pocket.schedule",
            version: 1,
            initial: () => ({ phase: "wait" }),
            phases: {
                wait: async (task, runtime, context) => {
                    const schedule = await stored(runtime, task.input.scheduleId, context);

                    if (schedule === undefined) {
                        return runtime.commit(() => finished, context);
                    }

                    // Paused: it waits for a resume, which hands it to a new task; this one only looks again now and then.
                    if (schedule.paused !== undefined) {
                        return runtime.sleepUntil(runtime.now() + PAUSED_RECHECK_MS, { phase: "wait" }, context);
                    }

                    // A durable sleep (Pi Durable 1.4): the task holds nothing until then, and a restart keeps the time.
                    return runtime.sleepUntil(schedule.next, { phase: "send" }, context);
                },
                send: (task, runtime, context) =>
                    this.#send(task.input, runtime, context, task.state.checkpoint.phase === "send" && task.state.checkpoint.compacted === true),
                compact: (task, runtime, context) =>
                    this.#compact(task.input.scheduleId, task.state.checkpoint as Extract<ScheduleState, { phase: "compact" }>, runtime, context),
            },
            abort: (task, runtime, context) =>
                runtime.commit(async (tx) => {
                    const doc = await tx.doc(ScheduleDoc, runtime.conversationId);
                    const checkpoint = (task.state as { checkpoint?: ScheduleState }).checkpoint;

                    // Stopped while it compacted: the conversation gets its own settings back.
                    if (checkpoint?.phase === "compact") {
                        await configure(tx, runtime.conversationId, { compaction: checkpoint.restore });
                        delete doc.items[task.input.scheduleId]?.compacting;
                    }

                    // Replaced by a pause or a resume: the schedule is the new task's, and stays.
                    if (ownedBy(doc.items[task.input.scheduleId], runtime)) {
                        delete doc.items[task.input.scheduleId];
                    }

                    return { status: "terminal", outcome: { status: "aborted" } };
                }, context),
        });
    }

    /** Send a schedule's message, unless it may not go out anymore; then wait for the next time, or finish. */
    async #send(input: ScheduleInput, runtime: Runtime, context: Context, compacted = false): Promise<void> {
        const id = input.scheduleId;
        const conversationId = runtime.conversationId;
        const schedule = await stored(runtime, id, context);
        const conversation = await runtime.conversation(conversationId, context);

        if (schedule === undefined || conversation === undefined) {
            return runtime.commit(() => finished, context);
        }

        // Due in its window but late past its end (the server was down): it waits for the window's next run.
        if (schedule.every !== undefined && outsideWindow(schedule.every, runtime.now(), schedule.zone)) {
            return runtime.commit(async (tx) => {
                const item = (await tx.doc(ScheduleDoc, conversationId)).items[id];

                if (!ownedBy(item, runtime)) {
                    return finished;
                }

                if (item.paused === undefined && item.every !== undefined) {
                    item.next = nextRepeat(item.every, runtime.now(), item.zone);
                }

                return { status: "running", checkpoint: { phase: "wait" } } as const;
            }, context);
        }

        // A frozen session (PP-723, `session-freeze.ts`) starts no run: the message waits, and looks again a little later
        // (a durable sleep: a restart keeps it); its time stays as it was.
        if (this.#app.freeze.isFrozen(conversationId)) {
            return runtime.sleepUntil(runtime.now() + FROZEN_RETRY_MS, { phase: "send" }, context);
        }

        const requestId = sendingRequest(schedule, schedule.runs);
        const stopped = this.#stopped(conversationId, schedule);
        const last = lastSending(schedule, input);
        // A repeat's last message, not yet taken into a run: the session has not answered it, so another would only wait
        // too. Run again after a crash, this phase may find its own message sent already: that one counts as sent.
        const waiting =
            stopped === undefined &&
            schedule.every !== undefined &&
            last !== undefined &&
            (await this.#queued(runtime, last, context)) &&
            !(await this.#queued(runtime, requestId, context, true));

        if (waiting) {
            return this.#skip(id, runtime, context);
        }

        if (!compacted && schedule.compactBefore === true && stopped === undefined && last !== undefined && (await this.#startCompaction(id, last, runtime, context))) {
            return;
        }

        // Sent in the commit that reads the schedule again, so a pause or cancel either comes first, and nothing goes out,
        // or after, and the message went out as it was. The request id makes a run again after a crash send once. A Stop
        // under way would withdraw a message that goes in now, and a one-time schedule would be gone with it: it waits for
        // the Stop, then reads the schedule again (PP-646, from pi-pocket 0.34.0 #564).
        await afterStops(() => runtime.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = doc.items[id];

            if (!ownedBy(item, runtime)) {
                return finished;
            }

            if (item.paused !== undefined) {
                return { status: "running", checkpoint: { phase: "wait" } };
            }

            const refusal = this.#stopped(conversationId, item);

            // Run again after a crash, this phase may find a limit that the message it sent already crossed: the message
            // went out all the same, and the schedule goes on to its next time, where it is checked again.
            if (refusal !== undefined && (await tx.submissionByRequest(conversationId, requestId)) === undefined) {
                // A spend limit ends with the month or when it is raised: a repeat skips this time and waits for its next.
                if (refusal.spend === true && item.every !== undefined) {
                    const now = runtime.now();

                    item.spendSkipped = (item.spendSkipped ?? 0) + 1;
                    item.spendSkippedAt = now;
                    item.next = nextRepeat(item.every, now, item.zone);
                    sayWhatWasSkipped(await tx.doc(ChatDoc, conversationId), item.text, now, refusal.why);

                    return { status: "running", checkpoint: { phase: "wait" } };
                }

                delete doc.items[id];
                addActivity(await tx.doc(ChatDoc, conversationId), refusal.who, `scheduled “${snippet(item.text, 60)}”, which was cancelled: ${refusal.why}.`, runtime.now());

                return finished;
            }

            if (refusal === undefined) {
                // A queue lookup or a commit's wait can pass the window's end after the first check.
                if (item.every !== undefined && outsideWindow(item.every, runtime.now(), item.zone)) {
                    item.next = nextRepeat(item.every, runtime.now(), item.zone);

                    return { status: "running", checkpoint: { phase: "wait" } };
                }

                // Admitted once: a run again after a crash finds the request id taken, and the admission is a no-op then.
                if ((await tx.submissionByRequest(conversationId, requestId)) === undefined) {
                    await this.#app.commands.stops.check(tx, conversationId);
                    await conversation.admit(tx, { type: "input", content: item.content, whenBusy: "followUp", requestId });
                }
            }

            if (item.every === undefined) {
                delete doc.items[id];

                return finished;
            }

            item.runs += 1;
            item.next = nextRepeat(item.every, runtime.now(), item.zone);

            return { status: "running", checkpoint: { phase: "wait" } };
        }, context));
    }

    /**
     * Start compacting before a sending: Pi Durable keeps the newest `keepRecentTokens`, so until the compaction is done
     * that setting is the estimate of the last message and all after it, for its model too (a model's setting beats a
     * conversation's). False when the session is busy or compacting (the cut would move meanwhile), when nothing comes
     * before, or when another schedule of the session compacts now: it sends without compacting then.
     */
    async #startCompaction(id: string, last: string, runtime: Runtime, context: Context): Promise<boolean> {
        const app = this.#app;
        const conversationId = runtime.conversationId;
        const live = await runtime.snapshot(LiveDoc, conversationId, context);

        // A run resumed after a restart is in the live document before the app counts it busy.
        if (app.isBusy(conversationId) || live?.run !== undefined || (live?.compactions?.length ?? 0) > 0) {
            app.log(`Schedule ${id} in session ${String(conversationId)} sends without compacting first: the session is busy.`);

            return false;
        }

        const record = await app.harness.commit((tx) => tx.submissionByRequest(conversationId, last), context);
        const view = await runtime.context(conversationId, context);
        const from = view.entries.findIndex((entry) => entry.id === record?.entry);
        const ref = (await runtime.agent(context)).model;

        // Not in the context anymore, or nothing before it to compact.
        if (from <= (view.head === undefined ? 0 : 1) || ref === undefined) {
            return false;
        }

        let keep = 0;

        for (const messages of view.contributions.slice(from)) {
            for (const message of messages) {
                keep += estimateMessageTokens(message);
            }
        }

        if (keep === 0) {
            return false;
        }

        const model = `${ref.provider}/${ref.modelId}`;
        let moved = false;

        await runtime.commit(async (tx) => {
            const items = (await tx.doc(ScheduleDoc, conversationId)).items;
            const item = items[id];

            if (!ownedBy(item, runtime)) {
                return finished;
            }

            moved = true;

            // Another schedule of this session compacts now: the settings are not the conversation's own, so this one
            // sends without compacting, as for a busy session.
            if (this.#stopped(conversationId, item) !== undefined || Object.values(items).some((each) => each.compacting === true)) {
                return { status: "running", checkpoint: { phase: "send", compacted: true } };
            }

            item.compacting = true;
            const own = (await tx.doc(AgentDoc, conversationId)).compaction;
            const restore = own === undefined ? null : (JSON.parse(JSON.stringify(own)) as CompactionSettings);

            await configure(tx, conversationId, {
                compaction: {
                    ...restore,
                    keepRecentTokens: keep,
                    modelOverrides: { ...restore?.modelOverrides, [model]: { ...restore?.modelOverrides?.[model], keepRecentTokens: keep } },
                },
            });

            return { status: "running", checkpoint: { phase: "compact", restore } };
        }, context);

        return moved;
    }

    /**
     * Compact, wait for the summary to be placed, give the conversation its own settings back, and send. A compaction
     * that fails or finds nothing to compact sends all the same. A restart before its task is in the checkpoint starts
     * another: it finds nothing to compact once the first is placed, or is stale.
     */
    async #compact(id: string, state: Extract<ScheduleState, { phase: "compact" }>, runtime: Runtime, context: Context): Promise<void> {
        const app = this.#app;
        const conversationId = runtime.conversationId;

        if (state.compaction === undefined) {
            let compaction: TaskId<CompactionResult> | undefined;

            try {
                const conversation = await app.conversation(conversationId);
                const item = await stored(runtime, id, context);

                if (item !== undefined && this.#stopped(conversationId, item) === undefined) {
                    compaction = await conversation.compact(undefined, context);
                }
            } catch (error) {
                app.log(`A schedule in session ${String(conversationId)} did not compact before sending: ${describe(error)}`);
            }

            if (compaction !== undefined) {
                return runtime.commit(() => ({ status: "running", checkpoint: { ...state, compaction } }), context);
            }
        } else {
            try {
                const { outcome } = (await runtime.waitForTask(state.compaction, context)).state;
                const submissionId = outcome.status === "completed" ? outcome.result.submissionId : undefined;

                // The summary goes in once the conversation is idle: the message goes after it.
                if (submissionId !== undefined) {
                    await (await app.harness.submission(submissionId, context))?.wait(context);
                }
            } catch (error) {
                // Ended by a stop or a restart: the next run of this phase, or the abort, restores the settings.
                if (runtime.signal.aborted) {
                    throw error;
                }

                app.log(`A schedule in session ${String(conversationId)} did not wait for its compaction: ${describe(error)}`);
            }
        }

        return runtime.commit(async (tx) => {
            await configure(tx, conversationId, { compaction: state.restore });
            delete (await tx.doc(ScheduleDoc, conversationId)).items[id]?.compacting;

            return { status: "running", checkpoint: { phase: "send", compacted: true } };
        }, context);
    }

    /** Whether the message sent with `requestId` waits in the session's queue, not yet in a run; `any`: sent at all. */
    async #queued(runtime: Runtime, requestId: string, context: Context, any = false): Promise<boolean> {
        const conversationId = runtime.conversationId;
        const record = await this.#app.harness.commit((tx) => tx.submissionByRequest(conversationId, requestId), context);

        return record !== undefined && (any || record.status === "queued");
    }

    /**
     * Skip this time of a repeat whose last message still waits: count it on the schedule, say so in the chat (one line,
     * updated while the skips go on), and wait for the next time. `runs` stays, so the message that waits keeps its
     * request id and the next check finds it.
     */
    async #skip(id: string, runtime: Runtime, context: Context): Promise<void> {
        const conversationId = runtime.conversationId;

        await runtime.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = doc.items[id];

            if (!ownedBy(item, runtime) || item.every === undefined) {
                return finished;
            }

            const now = runtime.now();

            item.skipped = (item.skipped ?? 0) + 1;
            item.skippedAt = now;
            item.next = nextRepeat(item.every, now, item.zone);
            sayWhatWasSkipped(await tx.doc(ChatDoc, conversationId), item.text, now, "its last message still waits in the queue");

            return { status: "running", checkpoint: { phase: "wait" } };
        }, context);
        this.#app.log(`Schedule ${id} in session ${String(conversationId)} skipped a time: its last message still waits in the queue.`);
    }

    /**
     * Why a schedule may not go out anymore, and who set it up: the person it is for can no longer steer here, or a
     * spend limit is reached (`spend`: a repeat skips that time). Undefined when it may go out.
     */
    #stopped(
        conversationId: ConversationId,
        schedule: Schedule,
    ): { who: { id: string; name: string }; why: string; spend?: true } | undefined {
        const app = this.#app;
        const pi = { id: "pi", name: "Pi" };
        const userId = schedule.by ?? schedule.requestedBy;

        if (userId === undefined) {
            const why = app.spend.heldBack(conversationId);

            return why === undefined ? undefined : { who: pi, why, spend: true };
        }

        const person = app.config.userById(userId);
        // Someone removed since is named as the message names them.
        const named = person ?? {
            id: userId,
            name: FROM_PREFIX.exec(schedule.content)?.[1] ?? "Someone",
        };
        const who = schedule.by === undefined ? pi : named;

        if (
            person === undefined ||
            person.role === "viewer" ||
            !app.canSee(person, conversationId)
        ) {
            return {
                who,
                why: `${schedule.by === undefined ? named.name : "they"} can no longer steer here`,
            };
        }

        const why = app.spend.heldBack(conversationId, person.id);

        return why === undefined ? undefined : { who, why, spend: true };
    }

    /**
     * Why a schedule would not go out now, were it its time (a spend limit, or nobody left to steer), and whether it
     * skips that time (a repeat held back by a spend limit) rather than being cancelled.
     */
    held(conversationId: ConversationId, schedule: Schedule): { why: string; skips: boolean } | undefined {
        const stopped = this.#stopped(conversationId, schedule);

        return stopped === undefined ? undefined : { why: stopped.why, skips: stopped.spend === true && schedule.every !== undefined };
    }

    /** Whether schedules run now: their extension is on. */
    get running(): boolean {
        return this.#app.loader.extensionNames().includes(SCHEDULES_EXTENSION);
    }

    /**
     * Set up a message to Pi. Throws an HttpError a person can act on when the time or the message will not do. `check`:
     * the right it needs, last in its commit (PP-730).
     */
    async add(conversationId: ConversationId, request: ScheduleRequest, check: StepCheck): Promise<Schedule> {
        const app = this.#app;

        if (!this.running) {
            throw new HttpError(409, "Schedules are turned off in Extensions.");
        }

        // A subagent's would show in no session's list.
        if (app.sessionMeta(conversationId) === undefined) {
            throw new HttpError(400, "Only sessions can have scheduled messages.");
        }

        const zone = request.zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
        let parsed: ReturnType<typeof parseWhen>;

        try {
            parsed = parseWhen(request.when, app.now(), zone);
        } catch (error) {
            throw new HttpError(400, describe(error));
        }

        if (request.text !== undefined && parsed.rest !== "") {
            throw new HttpError(
                400,
                `“${parsed.rest}” is not part of a time. ${request.when.trim()}?`,
            );
        }

        const text = (request.text ?? parsed.rest).trim();

        if (text === "") {
            throw new HttpError(400, "Say what Pi should get, after when.");
        }

        if (text.length > MAX_TEXT) {
            throw new HttpError(413, `Scheduled messages are limited to ${MAX_TEXT} characters.`);
        }

        // Only a repeat has a run before its next: one that goes out once has nothing to compact.
        if (request.compactBefore === true && parsed.every === undefined) {
            throw new HttpError(400, "Only a repeat can compact before each sending.");
        }

        const by = request.by;
        const content =
            by === undefined
                ? `${SCHEDULED_PREFIX}${text}`
                : app.commands.messageText(by, `${SCHEDULED_PREFIX}${text}`);

        return app.harness.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const same =
                request.key === undefined
                    ? undefined
                    : Object.values(doc.items).find((item) => item.key === request.key);

            if (same !== undefined) {
                return JSON.parse(JSON.stringify(same)) as Schedule;
            }

            if (Object.keys(doc.items).length >= MAX_SCHEDULES) {
                throw new HttpError(
                    409,
                    `A session can have ${MAX_SCHEDULES} scheduled messages at most.`,
                );
            }

            let id = randomUUID().slice(0, 6);

            while (Object.hasOwn(doc.items, id)) {
                id = randomUUID().slice(0, 6);
            }

            const taskId = await tx.createTask(
                this.task,
                { scheduleId: id },
                { ownership: { kind: "conversation" }, background: true, conversationId },
            );
            const schedule: Schedule = {
                id,
                text,
                content,
                next: parsed.next,
                ...(parsed.every === undefined ? {} : { every: parsed.every }),
                zone,
                ...(by === undefined ? {} : { by: by.id }),
                ...(by !== undefined || request.requestedBy === undefined
                    ? {}
                    : { requestedBy: request.requestedBy }),
                createdAt: app.now(),
                runs: 0,
                taskId,
                ...(request.key === undefined ? {} : { key: request.key }),
                ...(request.compactBefore === true ? { compactBefore: true as const } : {}),
            };

            doc.items[id] = schedule;
            await check(tx);

            return schedule;
        }, context);
    }

    /**
     * A new task for a schedule a pause or a resume changes: it keeps the request id of the message the old one sent last,
     * so a message that still waits is found.
     */
    async #handOff(tx: Tx, conversationId: ConversationId, item: Schedule): Promise<Schedule["taskId"]> {
        const old = (await tx.task(item.taskId))?.input as ScheduleInput | undefined;
        const request = lastSending(item, old);

        return tx.createTask(
            this.task,
            { scheduleId: item.id, ...(request === undefined ? {} : { last: { runs: item.runs, request } }) },
            { ownership: { kind: "conversation" }, background: true, conversationId },
        );
    }

    /**
     * Pause a schedule, or resume it. Paused, it sends nothing and keeps its place. Resumed, a repeat goes on from its
     * next time still to come; one that goes out once and whose time passed while paused goes out now. Either way a new
     * task takes it over, so a sending under way when it was paused is the last. `by` is a person's id, or `pi` for Pi's
     * tool. Returns it, and whether this call changed it: decided in the commit, so of two at once only the one that
     * changed it says so. Throws a 404 for no such schedule.
     */
    async pause(
        conversationId: ConversationId,
        scheduleId: string,
        paused: boolean,
        by: { id: string },
        check: StepCheck,
    ): Promise<{ schedule: Schedule; changed: boolean }> {
        const app = this.#app;

        if (!this.running) {
            throw new HttpError(409, "Schedules are turned off in Extensions.");
        }

        let replaced: Schedule["taskId"] | undefined;
        const schedule = await app.harness.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = own(doc.items, scheduleId);

            if (item === undefined) {
                throw new HttpError(404, "No such scheduled message");
            }

            if ((item.paused !== undefined) === paused) {
                return JSON.parse(JSON.stringify(item)) as Schedule;
            }

            replaced = item.taskId;
            item.taskId = await this.#handOff(tx, conversationId, item);

            if (paused) {
                item.paused = { at: app.now(), by: by.id };
            } else {
                delete item.paused;

                if (item.every !== undefined && item.next <= app.now()) {
                    item.next = nextRepeat(item.every, app.now(), item.zone);
                }
            }

            await check(tx);

            return JSON.parse(JSON.stringify(item)) as Schedule;
        }, context);

        // The old task finds the schedule no longer its own and ends.
        if (replaced !== undefined) {
            await app.harness.abortTask(replaced, context).catch(() => undefined);
        }

        return { schedule, changed: replaced !== undefined };
    }

    /** Stop a schedule: it sends nothing more. Returns it; undefined when there is no such schedule. */
    async cancel(
        conversationId: ConversationId,
        scheduleId: string,
        check: StepCheck,
    ): Promise<Schedule | undefined> {
        // Removed and read in one commit, so a pause that hands it to a new task in between cannot leave that task behind:
        // the task stopped is the one it had when it was removed. The task, finding it gone, sends nothing more.
        const schedule = await this.#app.harness.commit(async (tx) => {
            const doc = await tx.doc(ScheduleDoc, conversationId);
            const item = own(doc.items, scheduleId);

            if (item === undefined) {
                return undefined;
            }

            delete doc.items[scheduleId];
            await check(tx);

            return JSON.parse(JSON.stringify(item)) as Schedule;
        }, context);

        if (schedule !== undefined) {
            await this.#app.harness.abortTask(schedule.taskId, context).catch(() => undefined);
        }

        return schedule;
    }

    /** A conversation's schedules, soonest first. */
    async list(conversationId: ConversationId): Promise<Schedule[]> {
        const items = Object.values(
            (await this.#app.harness.snapshot(ScheduleDoc, conversationId, context))?.items ?? {},
        );

        return items.sort((a, b) => a.next - b.next);
    }
}
