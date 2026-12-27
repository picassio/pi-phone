/**
 * Persistent background subagents, after Pi Durable's example 23. One `subagent` tool spawns named subagents,
 * messages them, stops them, and lists them. Each subagent is its own conversation, so a user can open it, watch it
 * work, and talk to it. Their answers go back to the parent at its next pause: after a tool call, or, when it is idle,
 * a moment after. Answers that arrive meanwhile wait together, and go as one message, so many subagents cost the
 * parent one extra turn at most rather than one each, and its queue holds one message of theirs at a time.
 *
 * Everything survives a restart: anchors, reporters, and the courier that delivers reports are durable tasks, and
 * request IDs keep a restarted task from delivering a message or a report twice.
 *
 * Models are a person's to choose: a subagent runs on its session's model, thinking no harder than the session, unless
 * the owner allowed other models for subagents (`subagentModels`), and then only on one of those. A subagent its model
 * or provider failed is reported as such, and Pi is told to stop and tell the user, never to try another model.
 */
import type { AssistantMessage, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai";
import { arr, bool, num, obj, opt, str, union } from "@earendil-works/pi-schema";
import { literal } from "../tool-schema.ts";
import type { Context } from "@earendil-works/chord/context";
import {
    AgentDoc,
    AssistantEntry,
    type ConversationId,
    configure,
    defineExtension,
    defineTask,
    defineTool,
    type Extension,
    InboxDoc,
    LiveDoc,
    type LiveState,
    type ModelRef,
    section,
    type SubmissionId,
    type SubmissionRecord,
    type TaskId,
    type TaskRuntime,
    type ToolExecutionApi,
    type ToolRegistration,
    type Tx,
    type Wrap,
} from "@earendil-works/pi-durable";
import { posix } from "node:path";
import { formatPlace, parsePlace } from "../places.ts";
import { type ColdCompacted, type PendingReport, REPORT_PREFIX, SelfCompactDoc, STOPPED, type SubagentRecord, SubagentsDoc } from "../docs.ts";
import { clock, DEFAULT_STALL, progressOf, STALL, waitingOn } from "../stall-facts.ts";
import { describe } from "../errors.ts";
import type { PocketHost } from "../host.ts";
import type { ResolvedSubagentDefaults } from "../subagent-defaults.ts";
import { levelAtMost, sameModel, THINKING_LEVELS } from "../models.ts";
import { requestFor } from "../requests.ts";
import { diffLines, githubReview, parseReviewResult, prepareReview, quote, type ReviewTarget, reviewGuidelines, reviewPrompt } from "../review.ts";
import { AGENT_TEAMS_EXTENSION, STEP_TOOL, SUBAGENT_TOOLS_EXTENSION, whyUnanswered } from "../subagent-runs.ts";
import { type BetterOutcome, BetterTask, BRIEF_MARK } from "../better.ts";
import type { ColdOutcome, ColdPlan, FinishPlan, SubagentFigures } from "../cold-subagent.ts";
import { retiredText } from "../subagent-retire.ts";

// Exclude Agent Teams by name even while it is off; enabling it later must not give nested agents delegation.
const AgentTeams = defineExtension({ name: AGENT_TEAMS_EXTENSION });

/**
 * pi-phone's options on a tool definition, beside Pi Durable's own (PP-579, pi-pocket 0.29's #296 by @vitalNohj):
 * `subagents: "always"` gives the tool to every subagent spawned with a tool list too, while its extension runs in the
 * parent session. A tool the parent's session left out stays out.
 */
export interface ToolOptions {
    readonly subagents?: "always";
}

function textOf(message: AssistantMessage | undefined): string {
    return (message?.content ?? [])
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("");
}

/**
 * How much of a parent's `SubagentsDoc` stays (PP-597, from pi-pocket #513 by Tanner Middleton): the newest answers of
 * each subagent it reported (`reported`, to report each once), and the newest reporters (`reporters`, which the stall
 * watch reads). The document is written at each commit, so neither grows for good. Tests make them small.
 */
export const SUBAGENT_RECORDS = { reported: 200, reporters: 64 };

/** Keeps the newest `most` of a list kept oldest first, in place. */
function keepNewest(list: unknown[], most: number): void {
    if (list.length > most) {
        list.splice(0, list.length - most);
    }
}

/** What a spawn runs on, and why (PP-281). */
type RunsOn = { model?: string; thinking?: string; why: "asked" | "approved" | "own" | "all" | "session" };

/** What a spawn or send answered (its subagent's conversation, its reporter, a cold compaction's plan), kept for a run of the call after a restart (PP-597). */
type Sent = { text: string; conversationId?: number; reporter?: number; cold?: ColdPlan; runsOn?: RunsOn };

/** What a `subagent stop` aims at (PP-597): the subagent's run at work then (its task), and the messages then queued. */
export type StopTarget = { run: number | null; queued: number[] };

/**
 * Whether a stop still hits what it aimed at, as the subagent is `now` (`inputs`: what its run took): the same run, a
 * queued message that has started since, or one still queued while it is idle. Newer work goes on, also when the stop
 * runs again after a restart (from pi-pocket #513, Tanner Middleton).
 */
export function stopHits(target: StopTarget, now: StopTarget & { inputs: number[] }): boolean {
    const queued = new Set(target.queued);

    return (
        (target.run !== null && now.run === target.run) ||
        now.inputs.some((id) => queued.has(id)) ||
        (now.run === null && now.queued.some((id) => queued.has(id)))
    );
}

/** A subagent's run and queue, read in one commit, so a message moving from the queue into the run is seen once. */
async function stopView(api: ToolExecutionApi, conversationId: ConversationId, context: Context): Promise<StopTarget & { inputs: number[] }> {
    return api.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, conversationId);
        const inbox = await tx.doc(InboxDoc, conversationId);

        return {
            run: live.run === undefined ? null : Number(live.run.taskId),
            inputs: (live.run?.inputs ?? []).map(Number),
            queued: inbox.items.filter((item) => item.mode !== "write").map((item) => Number(item.id)),
        };
    }, context);
}

/** Why a report says its subagent went idle: its run ended without taking the message, and none will. */
const IDLE = "went idle without taking the message; send it again";

/**
 * A subagent's conversation is owned by an anchor: a background task that finishes at once. Background tasks are a
 * boundary, so the parent's Esc and idle waits do not reach the subagent, while `abort({ background: true })` still does.
 */
const Anchor = defineTask<null, { phase: "done" }, null>({
    name: "pocket.subagent-anchor",
    version: 1,
    initial: () => ({ phase: "done" }),
    phases: {
        done: (_anchor, runtime, context) =>
            runtime.commit(
                () => ({ status: "terminal", outcome: { status: "completed", result: null } }),
                context,
            ),
    },
    abort: (_anchor, runtime, context) =>
        runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), context),
});

/**
 * `requestedBy`: whom the parent worked for when it sent the message, whose work the subagent's then is. `cold`: the
 * subagent's cache went cold, and it compacts before the message (PP-511, `cold-subagent.ts`). `askedAt`: when the
 * message was sent (`SubagentRecord.askedAt`): a later one is newer work, and the subagent does not compact after this
 * one (PP-513). Reporters from before it have none, and do not.
 */
type ReporterInput = {
    name: string;
    conversationId: ConversationId;
    message: string;
    followUp: boolean;
    requestedBy?: string;
    cold?: ColdPlan;
    askedAt?: number;
};
type ReporterState =
    | { phase: "compact" }
    | { phase: "deliver" }
    | { phase: "report"; report?: string; answered?: true }
    | { phase: "finish" }
    | { phase: "summarize"; plan: FinishPlan };

/** Terminal, done. */
const COMPLETED = { status: "terminal", outcome: { status: "completed", result: null } } as const;

/**
 * Wait while `name` compacts itself after work another reporter delivered (PP-513, `SubagentRecord.finishing`): work
 * sent meanwhile goes once it is done. A watch that ends (a restart) ends the phase, which runs again.
 */
async function afterFinishing(runtime: TaskRuntime<ReporterInput, ReporterState, null, object>, name: string, self: number, context: Context): Promise<void> {
    const finishing = (value: { agents: Record<string, { finishing?: { reporter: number } }> } | null | undefined) => {
        const reporter = value?.agents[name]?.finishing?.reporter;

        return reporter !== undefined && reporter !== self;
    };
    const watch = await runtime.watchDoc(SubagentsDoc, runtime.conversationId, context);

    if (watch === undefined || !finishing(watch.value)) {
        await watch?.stop();

        return;
    }

    try {
        await new Promise<void>((resolve, reject) => {
            watch.start(async (call) => {
                if (call.kind === "value" && !finishing(call.value)) {
                    resolve();
                }
            });
            void watch.closed.then(() => reject(new Error("The subagents' watch ended")), reject);
        });
    } finally {
        await watch.stop();
    }
}

/**
 * Delivers one message to a subagent, waits for the answer, and reports it to the parent, through `Courier`. A subagent
 * whose cache went cold compacts first ("compact"): the phase is checkpointed before the message goes, so a restart
 * neither compacts twice (`ColdSubagents.compact` finds the compaction under way or placed) nor delivers twice. Once
 * the report is on its way, a subagent with a context worth compacting compacts while its cache is warm ("finish",
 * then "summarize"; PP-513): work sent meanwhile waits in its reporter (`afterFinishing`), and goes after it, once.
 */
function reporterFor(Courier: CourierTask, host: Pick<PocketHost, "notice" | "coldSubagents" | "heldBack">) {
    return defineTask<ReporterInput, ReporterState, null>({
        name: "pocket.subagent-reporter",
        version: 1,
        initial: (input) => ({ phase: input.cold === undefined ? "deliver" : "compact" }),
        phases: {
            compact: async (reporter, runtime, context) => {
                const { name, conversationId, cold } = reporter.input;
                let outcome: ColdOutcome | { error: string } | undefined;

                await afterFinishing(runtime, name, Number(reporter.id), context);

                if (cold !== undefined) {
                    try {
                        outcome = await host.coldSubagents.compact(conversationId, cold, context);
                    } catch (error) {
                        // Stopped, or cut off by a restart: the task's to handle, and the phase runs again.
                        if (runtime.signal.aborted || context.abortSignal?.aborted === true) {
                            throw error;
                        }

                        outcome = { error: describe(error) };
                    }
                }

                await runtime.commit(async (tx) => {
                    const agent = (await tx.doc(SubagentsDoc, runtime.conversationId)).agents[name];

                    if (cold === undefined || outcome === undefined) {
                        return { status: "running", checkpoint: { phase: "deliver" } };
                    }

                    if (agent !== undefined) {
                        agent.compacted = { reporter: Number(reporter.id), before: cold.tokens, idleMs: cold.idleMs, ...outcome };
                    }

                    // The message does not go uncompacted: it fails, as the subagent's failure, with why.
                    if ("error" in outcome) {
                        const why = `compacting it before the message failed (${outcome.error}); the message was not delivered`;

                        if (agent !== undefined) {
                            agent.answeredAt = Date.now();
                            agent.failed = true;
                            agent.error = why;
                        }

                        return { status: "running", checkpoint: { phase: "report", report: `${REPORT_PREFIX}${name} failed: ${why}]` } };
                    }

                    return { status: "running", checkpoint: { phase: "deliver" } };
                }, context);
            },
            deliver: async (reporter, runtime, context) => {
                const { name, conversationId, message, followUp, requestedBy } = reporter.input;

                // Not into a subagent's own compaction after earlier work (PP-513): after it.
                await afterFinishing(runtime, name, Number(reporter.id), context);
                const subagent = (await runtime.conversation(conversationId, context))!;
                const request = {
                    type: "input",
                    content: message,
                    whenBusy: followUp ? "followUp" : "steer",
                } as const;
                const requestId =
                    requestedBy === undefined
                        ? `subagent:${reporter.id}`
                        : requestFor(requestedBy, `subagent-${reporter.id}`);
                // Past a spend limit no new work goes (PP-597, from pi-pocket #513): the message fails, with why, and
                // its report waits with the others until the owner raises the limit. One sent before a restart is
                // followed to its answer.
                const held = host.heldBack(runtime.conversationId);
                let sentBefore = false;

                if (held !== undefined) {
                    await runtime.commit(async (tx) => {
                        sentBefore = (await tx.submissionByRequest(conversationId, requestId)) !== undefined;
                    }, context);
                }

                if (held !== undefined && !sentBefore) {
                    const why = `the message was not sent: ${held}`;

                    return runtime.commit(async (tx) => {
                        const agent = (await tx.doc(SubagentsDoc, runtime.conversationId)).agents[name];

                        if (agent !== undefined) {
                            agent.answeredAt = Date.now();
                            agent.failed = true;
                            agent.error = why;
                        }

                        return { status: "running", checkpoint: { phase: "report", report: `${REPORT_PREFIX}${name} failed: ${why}]` } };
                    }, context);
                }

                const submission = await subagent.submit({ ...request, requestId }, context);
                // Pi Durable leaves a failed run's inbox alone, so a queued follow-up waits for a boundary that never
                // comes: once the subagent is idle with it still queued, withdraw it, which ends the wait below.
                const watch = await runtime.watchDoc(LiveDoc, conversationId, context);
                let withdrawn = false;
                // The withdrawal under way, if any. It settles the wait below before it can say it withdrew.
                let withdrawing: Promise<unknown> = Promise.resolve();
                let settled: Awaited<ReturnType<typeof submission.wait>>;

                try {
                    if (watch !== undefined) {
                        // Once withdrawn it stays so: a later call finds the submission settled, which changes nothing.
                        const strand = async (live: NonNullable<typeof watch>["value"]) => {
                            if (live !== null && live.run === undefined) {
                                const abort = submission.abort(context);

                                withdrawing = abort;

                                if ((await abort) === "aborted") {
                                    withdrawn = true;
                                }
                            }
                        };

                        // A listener is never called inline, so the value it started on is this one's to check.
                        await strand(watch.value);
                        watch.start(async (call) => {
                            if (call.kind === "value") {
                                await strand(call.value);
                            }
                        });
                    }

                    settled = await submission.wait(context);
                } finally {
                    // On every way out, so no watch outlives the phase.
                    await watch?.stop();
                    // Stopping leaves a call under way running. Its reaction to the withdrawal was added first, so it
                    // sets `withdrawn` before this goes on. A failed withdrawal surfaces where it was made.
                    await withdrawing.catch(() => {});
                }

                // A failure of its model or provider (a sign-in, a model that is gone, a quota): named, with the model.
                const modelFailed =
                    !withdrawn &&
                    settled.status === "unanswered" &&
                    modelFailure(settled.reason, settled.detail);
                const ran = modelFailed
                    ? (await runtime.snapshot(AgentDoc, conversationId, context))?.model
                    : undefined;
                const ranOn = ran === undefined ? "" : `${ran.provider}/${ran.modelId}: `;

                await runtime.commit(async (tx) => {
                    const next = (report?: string, answered?: true) =>
                        ({ status: "running", checkpoint: { phase: "report", report, ...(answered === undefined ? {} : { answered }) } }) as const;

                    const agent = (await tx.doc(SubagentsDoc, runtime.conversationId)).agents[name];

                    if (settled.status === "unanswered") {
                        const why = withdrawn
                            ? IDLE
                            : `${ranOn}${whyUnanswered(settled.reason, settled.detail)}`;

                        if (agent !== undefined) {
                            agent.answeredAt = Date.now();
                            agent.failed = true;
                            agent.error = why;
                        }

                        // Stopped too: Pi may be waiting for its answer, and is told none comes. One its model failed
                        // tells Pi to stop and tell its person, not to try again on another model.
                        return next(
                            `${REPORT_PREFIX}${name} failed: ${why}]${modelFailed ? ` ${MODEL_FAILED}` : ""}`,
                        );
                    }

                    if (settled.type !== "input") {
                        return next();
                    }

                    if (agent === undefined || agent.reported.includes(settled.answer)) {
                        return next();
                    }

                    agent.reported.push(settled.answer);
                    keepNewest(agent.reported, SUBAGENT_RECORDS.reported);
                    agent.answeredAt = Date.now();
                    agent.failed = false;
                    delete agent.error;
                    const answer = (await tx.entry(AssistantEntry, settled.answer))?.model?.[0] as
                        AssistantMessage | undefined;

                    // One in a worktree of its own (PP-600) names the branch its work is on.
                    const branch = agent.worktree === undefined ? "" : `; its work is on branch ${agent.worktree.branch}`;

                    return next(
                        `${REPORT_PREFIX}${name} answered, no reply needed${branch}] ${textOf(answer)}`,
                        true,
                    );
                }, context);

                // The people in the session see it at once, as well as in its report.
                if (modelFailed && settled.status === "unanswered") {
                    host.notice(
                        "warning",
                        `Subagent ${name} failed: ${ranOn}${whyUnanswered(settled.reason, settled.detail)}. Pi was told to stop and tell you, not to switch models.`,
                        runtime.conversationId,
                    );
                }
            },
            // The report waits with the others for the courier, which this starts when none is at work. A batch still in the
            // parent's queue takes it too: it is taken back out, and goes again with this one, so the queue holds one
            // message of reports, with all of them.
            report: (reporter, runtime, context) =>
                runtime.commit(async (tx) => {
                    const report = reporter.state.checkpoint.report;

                    // Before 0.12 a reporter sent its report itself, under this request: one stopped by a restart (an
                    // upgrade) after sending it, and before it ended, has nothing left to send.
                    const sentBefore =
                        report !== undefined &&
                        (await tx.submissionByRequest(
                            runtime.conversationId,
                            `subagent-report:${reporter.id}`,
                        )) !== undefined;

                    if (report !== undefined && !sentBefore) {
                        const id = runtime.conversationId;
                        const state = await tx.doc(SubagentsDoc, id);
                        // Reads first: a commit reads the tables only before it writes one.
                        const queued = await queuedBatch(tx, id, state.sending?.request);
                        const idle = !(await working(tx, state.courier));
                        const taken = queued === undefined ? [] : (state.sending?.reports ?? []);

                        if (queued !== undefined) {
                            await unqueue(tx, id, queued);
                            delete state.sending;
                        }

                        // Assigned whole: a document keeps its own copy of what is assigned to it.
                        state.outbox = [
                            ...taken,
                            ...(state.outbox ?? []),
                            { name: reporter.input.name, text: report },
                        ];

                        if (idle) {
                            state.courier = await tx.createTask(Courier, null, BACKGROUND);
                        }
                    }

                    // Answered: the report is on its way, and the subagent may compact now, while its cache is warm.
                    return reporter.state.checkpoint.answered === true && reporter.input.askedAt !== undefined
                        ? { status: "running", checkpoint: { phase: "finish" } }
                        : COMPLETED;
                }, context),
            // Whether the subagent compacts after its work (PP-513, `ColdSubagents.finished`): only while it is idle, with
            // nothing queued, no newer work sent, and no compaction of its own under way. Marked in one commit with those
            // checks, so work sent after it waits (`afterFinishing`), and work sent before it keeps it from compacting.
            finish: async (reporter, runtime, context) => {
                const { name, conversationId, askedAt } = reporter.input;
                const plan = await host.coldSubagents.finished(conversationId);

                await runtime.commit(async (tx) => {
                    // Reads first: a commit reads the tables only before it writes one.
                    const state = await tx.doc(SubagentsDoc, runtime.conversationId);
                    const live = await tx.doc(LiveDoc, conversationId);
                    const inbox = await tx.doc(InboxDoc, conversationId);
                    const own = await tx.doc(SelfCompactDoc, conversationId);
                    const agent = state.agents[name];
                    const idle = live.run === undefined && live.compactions === undefined && inbox.items.length === 0;

                    // A reviewer (the review tool) ends with its review: compacting it would cost for nothing.
                    if (
                        plan === undefined ||
                        agent === undefined ||
                        agent.review !== undefined ||
                        agent.askedAt !== askedAt ||
                        agent.finishing !== undefined ||
                        !idle ||
                        own.asked !== undefined ||
                        own.ready !== undefined
                    ) {
                        return COMPLETED;
                    }

                    agent.finishing = { reporter: Number(reporter.id), at: Date.now() };
                    own.asked = { reason: "finish", at: Date.now() };

                    return { status: "running", checkpoint: { phase: "summarize", plan } };
                }, context);
            },
            summarize: async (reporter, runtime, context) => {
                const { name, conversationId, requestedBy } = reporter.input;
                const { plan } = reporter.state.checkpoint as Extract<ReporterState, { phase: "summarize" }>;
                // As the work went: whom the parent worked for pays for the summary turn too.
                const requestId =
                    requestedBy === undefined ? `subagent-finish:${reporter.id}` : requestFor(requestedBy, `subagent-finish-${reporter.id}`);

                // What it came to is recorded with the compaction (the subagent's line, Spend) and in the server's log.
                try {
                    await host.coldSubagents.finish(conversationId, plan, requestId, context);
                } catch (error) {
                    // Stopped, or cut off by a restart: the task's to handle, and the phase runs again.
                    if (runtime.signal.aborted || context.abortSignal?.aborted === true) {
                        throw error;
                    }

                    // The work it was given is done and reported: it stays as it is, and says why.
                    host.notice("warning", `Subagent ${name} was not compacted after its work: ${describe(error)}`, conversationId);
                }

                await runtime.commit(async (tx) => {
                    const agent = (await tx.doc(SubagentsDoc, runtime.conversationId)).agents[name];

                    if (agent?.finishing?.reporter === Number(reporter.id)) {
                        delete agent.finishing;
                    }

                    return COMPLETED;
                }, context);
            },
        },
        // Stopped: work that waits for its compaction goes, and the subagent's summary turn is no longer wanted.
        abort: (reporter, runtime, context) =>
            runtime.commit(async (tx) => {
                const agent = (await tx.doc(SubagentsDoc, runtime.conversationId)).agents[reporter.input.name];
                const finishing = agent?.finishing?.reporter === Number(reporter.id);
                const own = finishing ? await tx.doc(SelfCompactDoc, reporter.input.conversationId) : undefined;

                if (finishing) {
                    delete agent!.finishing;
                }

                if (own?.asked?.reason === "finish") {
                    delete own.asked;
                }

                return { status: "terminal", outcome: { status: "aborted" } };
            }, context),
    });
}

/** Tasks of a conversation that run beside its work: its Esc and idle waits do not reach them. */
const BACKGROUND = { ownership: { kind: "conversation" }, background: true } as const;

/**
 * What a provider says when the model or its account is the problem (a sign-in, a model that is gone or refused, a
 * quota or rate limit, an overload), not the request: a context that will not fit, say, is Pi's to work around.
 */
const PROVIDER_TROUBLE =
    /oauth|sign.?in|auth|api.?key|unauthori[sz]ed|forbidden|permission|\b(401|402|403|404|429|503|529)\b|not found|does not exist|no such model|not available|not configured|unsupported model|quota|rate.?limit|insufficient|billing|credit|usage limit|overloaded/i;

/** Whether a run ended unanswered because of its model or provider: no model to use, or the provider's trouble. */
function modelFailure(reason: string, detail: unknown): boolean {
    return (
        reason === "no_model" ||
        (reason === "model_error" && typeof detail === "string" && PROVIDER_TROUBLE.test(detail))
    );
}

/** What a report of a subagent its model failed tells Pi, after why. */
export const MODEL_FAILED =
    "Its model or provider failed. Do not start it again on another model, and do not work around it: stop, and tell the user what failed and why. Only the user chooses models, and signs in again.";

/** The submission of the batch `request`, while it waits in `conversationId`'s queue; undefined once it has left. */
async function queuedBatch(
    tx: Tx,
    conversationId: ConversationId,
    request: string | undefined,
): Promise<SubmissionId | undefined> {
    if (request === undefined) {
        return undefined;
    }

    const record = await tx.submissionByRequest(conversationId, request);

    return record?.status === "queued" ? record.id : undefined;
}

/** Take a waiting batch back out of the queue, as withdrawing it does, to send its reports again with more. */
async function unqueue(tx: Tx, conversationId: ConversationId, id: SubmissionId): Promise<void> {
    const items = (await tx.doc(InboxDoc, conversationId)).items;
    const index = items.findIndex((item) => item.id === id);

    if (index !== -1) {
        items.splice(index, 1);
    }

    tx.settleSubmission(id, { status: "unanswered", reason: "merged" });
}

/** Whether a task is there and can still take reports. */
async function working(tx: Tx, task: number | undefined): Promise<boolean> {
    if (task === undefined) {
        return false;
    }

    const status = (await tx.task(task as never))?.state.status;

    // One completing has taken its last reports already.
    return status === "pending" || status === "running" || status === "waiting" || status === "sleeping";
}

/** Wait until the submission `id` has left `conversationId`'s queue: placed, withdrawn, or aborted. */
async function leftQueue(
    runtime: TaskRuntime<null, CourierState, null, object>,
    conversationId: ConversationId,
    id: SubmissionId,
    context: Context,
): Promise<void> {
    const queued = (value: { items?: readonly { id: SubmissionId }[] } | null) =>
        (value?.items ?? []).some((item) => item.id === id);
    const watch = await runtime.watchDoc(InboxDoc, conversationId, context);

    if (watch === undefined || !queued(watch.value)) {
        await watch?.stop();

        return;
    }

    try {
        await new Promise<void>((resolve, reject) => {
            watch.start(async (call) => {
                if (call.kind === "value" && !queued(call.value)) {
                    resolve();
                }
            });
            // The watch ends with the invocation (a restart, say): the phase runs again then.
            void watch.closed.then(() => reject(new Error("The queue's watch ended")), reject);
        });
    } finally {
        await watch.stop();
    }
}

/**
 * `batch` and `text`: where an earlier build kept the batch, for a courier it left in "send". "hold": a spend limit
 * holds the reports back.
 */
type CourierState =
    | { phase: "gather" }
    | { phase: "next" }
    | { phase: "hold" }
    | { phase: "send"; batch?: number; text?: string };

/** What the courier asks Pi Pocket about spend limits. */
type Limits = Pick<PocketHost, "heldBack" | "onLimitsChanged" | "notice">;

type CourierTask = ReturnType<typeof courierFor>;

/**
 * How long reports a limit holds back wait before the courier looks again, at most: a changed limit wakes it at once,
 * and this catches the rest (someone else, with spend left, now pays there).
 */
const HOLD_MS = 30_000;

/** How long a courier that met something unexpected waits before it tries again. */
const RETRY_MS = 5_000;

/**
 * What became of the batch a courier took (`state.sending`), from its submission, settled in `state`: kept while it is
 * still to send or waits in the parent's queue; gone once Pi has it. Taken out of the queue before Pi had it, it is
 * gone if a person did that (the queue's ×, or Stop, which mark it `discarded`), and otherwise (a spend limit's stop, a
 * new context) its reports wait again, first.
 */
function settleBatch(
    state: { outbox?: PendingReport[]; sending?: { reports: PendingReport[]; discarded?: true } },
    record: SubmissionRecord | undefined,
): void {
    const sending = state.sending;

    if (sending === undefined || record === undefined || record.status === "queued") {
        return;
    }

    if (
        record.status === "unanswered" &&
        record.entry === undefined &&
        sending.discarded !== true
    ) {
        state.outbox = [...sending.reports, ...(state.outbox ?? [])];
    }

    delete state.sending;
}

/** How long a courier waits, for a parent that is idle, for more reports to go with the first. */
const GATHER_MS = 2_000;

/** Wait `ms`, or until `signal` ends the wait, as Pi Durable's own waits do. */
function pause(ms: number, signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();

    return new Promise((resolve, reject) => {
        const stop = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };

        const timer = setTimeout(() => {
            signal.removeEventListener("abort", stop);
            resolve();
        }, ms);

        signal.addEventListener("abort", stop, { once: true });
    });
}

/**
 * Takes all the reports waiting and sends them to the parent as one message, to steer it at its next pause, or to wake
 * it when it is idle, after a moment for others. It sends the next ones only once that message has left the parent's
 * queue, so the queue holds one at a time; reports that arrive meanwhile join it there, or go in the next. It ends
 * when none are waiting. The batch it took stays in `sending` until it has left the queue, so a courier that stops
 * early loses none: the next sends it, once. While the parent's session, or whoever pays there, is past a spend limit,
 * the reports wait (saying why, in `held`) rather than start a turn nobody may pay for, and go once the limit is raised.
 */
function courierFor(limits: Limits) {
    // A server older than this module has neither: extension modules reload into the running server, while the
    // server's own part waits for a restart. Then nothing is held back, as before limits held reports.
    const { heldBack, onLimitsChanged } = limits as Partial<Limits>;
    const heldFor = (id: ConversationId) =>
        typeof heldBack === "function" ? heldBack(id) : undefined;

    const whenLimitsChange = (listener: () => void) =>
        typeof onLimitsChanged === "function" ? onLimitsChanged(listener) : () => {};

    // Couriers that said so already: a courier that keeps meeting a problem says it once.
    const told = new Set<string>();

    /**
     * Run a phase; if it meets something unexpected, say so once, wait, and start over from "gather" rather than end with the
     * reports left waiting (the next courier starts only with the next report). A fixed module reloads into the running
     * server, and the courier carries on with it.
     */
    const orRetry = async (
        courier: { id: string | number },
        runtime: TaskRuntime<null, CourierState, null, object>,
        context: Context,
        phase: () => Promise<void>,
    ) => {
        const signals = [runtime.signal, context.abortSignal].filter(
            (signal): signal is AbortSignal => signal !== undefined,
        );

        try {
            await phase();
        } catch (error) {
            if (signals.some((signal) => signal.aborted)) {
                throw error;
            }

            if (!told.has(String(courier.id))) {
                told.add(String(courier.id));
                limits.notice?.("warning", `Subagents' reports wait: ${describe(error)}`);
            }

            await pause(RETRY_MS, AbortSignal.any(signals));
            // From "gather", not the phase that failed: committing the same step again is no progress, which faults.
            await runtime.commit(
                () => ({ status: "running", checkpoint: { phase: "gather" } }),
                context,
            );
        }
    };

    return defineTask<null, CourierState, null>({
        name: "pocket.subagent-courier",
        version: 1,
        initial: () => ({ phase: "gather" }),
        phases: {
            // A parent that is idle would start a turn for the first report alone: subagents started together often finish
            // a moment apart, so it waits that moment for theirs. A busy parent takes the batch at its next pause, and
            // reports that come meanwhile join it in its queue.
            gather: async (_courier, runtime, context) => {
                const live = await runtime.snapshot(LiveDoc, runtime.conversationId, context);

                if (live?.run === undefined) {
                    // Ended by the invocation's signal, or the phase's own, as Pi Durable's waits are.
                    const signals = [runtime.signal, context.abortSignal].filter(
                        (signal): signal is AbortSignal => signal !== undefined,
                    );

                    await pause(GATHER_MS, AbortSignal.any(signals));
                }

                await runtime.commit(
                    () => ({ status: "running", checkpoint: { phase: "next" } }),
                    context,
                );
            },
            next: (courier, runtime, context) =>
                orRetry(courier, runtime, context, async () => {
                    await runtime.commit(async (tx) => {
                        const state = await tx.doc(SubagentsDoc, runtime.conversationId);
                        // Reads first: a commit reads the tables only before it writes one.
                        const record =
                            state.sending === undefined
                                ? undefined
                                : await tx.submissionByRequest(
                                      runtime.conversationId,
                                      state.sending.request,
                                  );

                        delete state.delivering;

                        // A batch an earlier courier sent that still waits in Pi's queue: see it leave first. It is
                        // Pi's already, whatever the limits say now.
                        if (record?.status === "queued") {
                            return { status: "running", checkpoint: { phase: "send" } };
                        }

                        settleBatch(state, record);

                        if (state.sending === undefined && (state.outbox ?? []).length === 0) {
                            delete state.courier;
                            delete state.held;

                            return {
                                status: "terminal",
                                outcome: { status: "completed", result: null },
                            };
                        }

                        // Past a spend limit, the parent may start no turn for them: they wait, and say why.
                        const held = heldFor(runtime.conversationId);

                        if (held !== undefined) {
                            if (state.held !== held) {
                                state.held = held;
                            }

                            return { status: "running", checkpoint: { phase: "hold" } };
                        }

                        delete state.held;

                        // A batch taken and not sent yet goes first, under its own id.
                        if (state.sending === undefined) {
                            const reports = state.outbox ?? [];
                            const batch = (state.batches ?? 0) + 1;

                            state.batches = batch;
                            state.outbox = [];
                            state.sending = {
                                request: `subagent-reports:${courier.id}:${batch}`,
                                reports,
                            };
                        }

                        return { status: "running", checkpoint: { phase: "send" } };
                    }, context);
                }),
            // Until a limit changes (the owner raised it) or a while passes, then look again.
            hold: async (_courier, runtime, context) => {
                const signals = [runtime.signal, context.abortSignal].filter(
                    (signal): signal is AbortSignal => signal !== undefined,
                );
                const changed = new AbortController();
                const stop = whenLimitsChange(() => changed.abort());

                try {
                    await pause(HOLD_MS, AbortSignal.any([...signals, changed.signal]));
                } catch (error) {
                    // A changed limit ends the wait early; anything else (the task stopping) is the task's to handle.
                    if (!changed.signal.aborted) {
                        throw error;
                    }
                } finally {
                    stop();
                }

                await runtime.commit(
                    () => ({ status: "running", checkpoint: { phase: "next" } }),
                    context,
                );
            },
            send: (courier, runtime, context) =>
                orRetry(courier, runtime, context, async () => {
                    const checkpoint = courier.state.checkpoint as Extract<
                        CourierState,
                        { phase: "send" }
                    >;
                    const parentId = runtime.conversationId;
                    const sending =
                        checkpoint.text === undefined
                            ? (await runtime.snapshot(SubagentsDoc, parentId, context))?.sending
                            : {
                                  request: `subagent-reports:${courier.id}:${checkpoint.batch}`,
                                  reports: [{ name: "", text: checkpoint.text }],
                              };

                    if (sending !== undefined) {
                        const parent = (await runtime.conversation(parentId, context))!;
                        // Under its own id: a batch sent before is not sent again, and its submission is what it was.
                        const submission = await parent.submit(
                            {
                                type: "input",
                                content: sending.reports.map((report) => report.text).join("\n\n"),
                                whenBusy: "steer",
                                requestId: sending.request,
                            },
                            context,
                        );

                        await leftQueue(runtime, parentId, submission.id, context);
                    }

                    await runtime.commit(async (tx) => {
                        const state = await tx.doc(SubagentsDoc, parentId);
                        // Reads first: a commit reads the tables only before it writes one.
                        const record =
                            sending === undefined
                                ? undefined
                                : await tx.submissionByRequest(parentId, sending.request);

                        if (
                            state.sending !== undefined &&
                            state.sending.request === sending?.request
                        ) {
                            settleBatch(state, record);
                        }

                        delete state.delivering;

                        return { status: "running", checkpoint: { phase: "next" } };
                    }, context);
                }),
        },
        // Stopped with its conversation: what waits, and the batch it took, stay for the next courier.
        abort: (_courier, runtime, context) =>
            runtime.commit(async (tx) => {
                delete (await tx.doc(SubagentsDoc, runtime.conversationId)).courier;

                return { status: "terminal", outcome: { status: "aborted" } };
            }, context),
    });
}

const GUIDE = `You can delegate to background subagents with the subagent tool. A subagent is a separate agent with its own transcript that works while you keep talking to the user; its answer comes back to you at your next pause (after a tool call, or when you are done) as a message starting with "${REPORT_PREFIX}<name> answered". Answers that arrive together come in one message. Use them for independent, self-contained work (research, long builds, test runs, a second opinion). Give each message everything the subagent needs: it does not see this conversation. Write it in the language of the person you work for, and ask for the report in that language. Do not poll: wait for the report. The user can open a subagent and talk to it directly.
A subagent runs on the subagents' model and thinking level the owner set (Menu › Subagents, or a session's own in its menu), or on your model and level when none is set. Models are the user's to choose: pass model or thinking on a spawn only when the person asks for one in the chat. The models tool shows which models are ready, their plan limits, and which are allowed for subagents; another model the person asks for waits for the owner's card. If a subagent fails because of its model or provider (a sign-in, a missing model, a quota), stop and tell the user what failed; never start it again on another model.`;

/** The models the owner allows subagents besides their session's own; none on a server older than the choice. */
function allowedModels(host: PocketHost): readonly string[] {
    return typeof host.subagentModels === "function" ? host.subagentModels() : [];
}

const keyOf = (ref: ModelRef) => `${ref.provider}/${ref.modelId}`;

const same = (a: ModelRef | undefined, b: ModelRef | undefined) =>
    a !== undefined && b !== undefined && keyOf(a) === keyOf(b);

/** Why Pi may not use a model now (its sign-in, say), or undefined; nothing to say on a server older than the check. */
async function problemOf(host: PocketHost, ref: ModelRef, fresh: boolean) {
    return typeof host.modelProblem === "function" ? host.modelProblem(ref, fresh) : undefined;
}

/** The subagents' model and thinking a conversation's setting gives (PP-281); none on a server older than the setting. */
function defaultsOf(host: PocketHost, conversationId: ConversationId): ResolvedSubagentDefaults {
    return typeof host.subagentDefaults === "function"
        ? host.subagentDefaults(conversationId)
        : { from: { model: "session", thinking: "session" } };
}

/** A model by its name, or an Error that tells Pi to go to the user, never to pick another. */
function resolved(host: PocketHost, spec: string, what: string): ModelRef {
    try {
        return host.resolveModel(spec);
    } catch (error) {
        throw new Error(`${what}: ${describe(error)} Do not pick another model: stop and tell the user.`);
    }
}

/** Refused when its sign-in does not work now (asked afresh), with what to tell the user. */
async function usable(host: PocketHost, ref: ModelRef): Promise<void> {
    const problem = await problemOf(host, ref, true);

    if (problem !== undefined) {
        throw new Error(`${keyOf(ref)} cannot be used now: ${problem}. Stop and tell the user; do not use another model instead.`);
    }
}

/**
 * The model a new subagent runs on (PP-281): undefined for this session's own. Without one asked for, the subagents'
 * setting (`setting`, its session's or every session's). One asked for (the person asked in the chat) runs when it is
 * the setting's or one the owner allows for subagents; another, only after the owner allows it on a card (`approve`),
 * for this subagent. Its sign-in must work now. What is refused says so, and tells Pi to go to the user.
 */
async function chosenModel(
    host: PocketHost,
    asked: unknown,
    own: ModelRef | undefined,
    setting: string | undefined,
    approve: (ref: ModelRef) => Promise<boolean>,
): Promise<{ ref?: ModelRef; approved?: true }> {
    if (asked === undefined) {
        if (setting === undefined || sameModel(setting, own)) {
            return {};
        }

        const ref = resolved(host, setting, `The subagents' model ${setting} (Menu › Subagents)`);

        await usable(host, ref);

        return { ref };
    }

    if (typeof asked !== "string") {
        throw new Error("model is provider/modelId.");
    }

    if (sameModel(asked, own)) {
        return {};
    }

    const ref = resolved(host, asked, asked);
    const key = keyOf(ref);

    if (key !== setting && !allowedModels(host).includes(key)) {
        if (!(await approve(ref))) {
            throw new Error(`The owner did not allow ${key} for this subagent. Do not pick another model on your own: leave model out for the subagents' setting, or ask the user.`);
        }

        await usable(host, ref);

        return { ref, approved: true };
    }

    await usable(host, ref);

    return { ref };
}

/**
 * A subagent's message marked `/better` (PP-506), as pi-better checks pi-subagents' briefs: a read-only helper (a copy
 * of this session, `better.ts`) reads the brief as the subagent would, checks it against the repository with brief.md,
 * and fixes only what would trip the subagent up. The subagent gets the checked brief, or nothing: a failure, a Stop or
 * the 20-minute limit keeps it from starting.
 */
async function checkedBrief(message: string, api: ToolExecutionApi, context: Context): Promise<string> {
    const brief = message.replace(BRIEF_MARK, "").trim();

    if (brief === "") {
        throw new Error("A /better subagent brief needs the brief after /better.");
    }

    // The call's own: stopping the call stops the check. Kept, so the call run again after a restart waits for it.
    const made = await api.memo<number>("subagent.brief", context);
    const task = (made ??
        (await api.memo("subagent.brief", Number(await api.createTask(BetterTask, { kind: "brief", brief }, { ownership: { kind: "task", taskId: api.taskId } }, context)), context))) as TaskId<BetterOutcome>;
    const outcome = (await api.waitForTask(task, context)).state.outcome;

    if (outcome.status === "aborted") {
        throw new Error("/better was cancelled, so the subagent didn't start.");
    }

    const why =
        outcome.status !== "completed" ? ("error" in outcome && outcome.error !== undefined ? outcome.error.message : outcome.status) : outcome.result.ok ? undefined : outcome.result.detail;

    if (outcome.status !== "completed" || !outcome.result.ok) {
        throw new Error(`/better couldn't check this subagent brief, so the subagent didn't start: ${why ?? "no reason given"}`);
    }

    return outcome.result.improved;
}

/** Where a level stands among the thinking levels, lowest first. */
const rank = (level: ModelThinkingLevel) => THINKING_LEVELS.indexOf(level);

const thousands = (tokens: number) => `${Math.round(tokens / 1000)}k`;

/** A time span as Pi reads it: 40 s, 23 min, 2 h 5 min. */
function span(ms: number): string {
    const minutes = Math.floor(ms / 60_000);

    if (minutes < 1) {
        return `${Math.max(0, Math.round(ms / 1000))} s`;
    }

    return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h${minutes % 60 === 0 ? "" : ` ${minutes % 60} min`}`;
}

/** A subagent's context and cache, for status (PP-511): after its state, each part after a dot. */
function figuresLine(figures: SubagentFigures, now: number): string {
    const { tokens, estimated, window, model, lastAt, ttlMs, busy } = figures;
    const share = tokens === undefined || window === undefined || window <= 0 ? "" : `, ${Math.round((tokens / window) * 100)}% of ${model}'s window`;
    const warm = busy || (lastAt !== undefined && now - lastAt < ttlMs);

    return [
        tokens === undefined ? "context not measured yet" : `context ${estimated ? "about " : ""}${thousands(tokens)} tokens${share}`,
        ...(lastAt === undefined ? [] : [`last answer ${span(now - lastAt)} ago`]),
        `cache ${warm ? "warm" : "cold"} (it lasts ${span(ttlMs)})`,
    ]
        .map((part) => ` · ${part}`)
        .join("");
}

/** Wait until the reporter `reporter` has compacted `name` (or found nothing to, or failed): its record says what came of it. */
async function compactedBy(api: ToolExecutionApi, name: string, reporter: number, context: Context): Promise<ColdCompacted> {
    const mine = (value: { agents: Record<string, { compacted?: ColdCompacted }> } | null | undefined) => {
        const compacted = value?.agents[name]?.compacted;

        return compacted?.reporter === reporter ? compacted : undefined;
    };
    const watch = await api.watchDoc(SubagentsDoc, api.conversationId, context);

    if (watch === undefined) {
        throw new Error("The subagents' record cannot be watched.");
    }

    try {
        return (
            mine(watch.value) ??
            (await new Promise<ColdCompacted>((resolve, reject) => {
                watch.start(async (call) => {
                    const compacted = call.kind === "value" ? mine(call.value) : undefined;

                    if (compacted !== undefined) {
                        resolve(compacted);
                    }
                });
                void watch.closed.then(() => reject(new Error("The subagents' watch ended")), reject);
            }))
        );
    } finally {
        await watch.stop();
    }
}

/**
 * What the send says of the compaction before it (PP-511), or why the message did not go; done, with what it saved over
 * the requests a run of the subagent's makes: the figure Spend records (`ColdSubagents.compact`, PP-514), not the
 * rule's guess before it.
 */
function compactedText(name: string, compacted: ColdCompacted, plan: ColdPlan): string {
    const idle = `${span(compacted.idleMs)} since its last answer`;

    if ("error" in compacted) {
        return `Compacting ${name} first failed: ${compacted.error}. Its cache had gone cold (${idle}); the message was not sent.`;
    }

    if ("nothing" in compacted) {
        return `${name}'s cache had gone cold (${idle}), but it had nothing old enough to compact.`;
    }

    const requests = Math.round(plan.requests);
    const saved = `$${compacted.saving.toFixed(compacted.saving < 0.1 ? 3 : 2)}`;

    return `Compacted ${name} first: ${thousands(compacted.before)} → ${thousands(compacted.after)} tokens; its cache had gone cold (${idle}); about ${saved} saved over ~${requests} request${requests === 1 ? "" : "s"}.`;
}

/** When a transcript's newest message came: output a running call streams does not count. */
async function lastActivity(tx: Tx, conversationId: ConversationId): Promise<number | undefined> {
    const page = await tx.scanEntries({ conversationId, order: "descending" }, 20);

    for (const entry of page.items) {
        const times = (entry.model ?? []).map((message) => message.timestamp).filter((time) => typeof time === "number" && Number.isFinite(time));

        if (times.length > 0) {
            return Math.max(...times);
        }
    }

    return undefined;
}

/**
 * What a subagent at work does, for status (PP-570, from pi-pocket #320 by Julian Rath): a call that waits for a
 * person, a provider's limit, the calls it runs, a retry of its model request, and how long since anything new came
 * to its transcript; stalled past the owner's notice time (`soft`, PP-583; 0: never) of that, unless it waits for a
 * person or a limit.
 */
function activityLine(live: LiveState, asking: readonly string[], limited: boolean, lastAt: number | undefined, now: number, soft: number): string {
    const parts: string[] = [];
    const running = (live.tools ?? []).filter((tool) => tool.status === "running").map((tool) => tool.name);

    if (asking.length > 0) {
        parts.push(`waiting for a person to allow ${asking.join(", ")}`);
    }

    if (limited) {
        parts.push("waiting for its provider's limit");
    }

    if (running.length > 0) {
        parts.push(`running ${running.join(", ")}`);
    }

    if (live.generation?.retry !== undefined) {
        parts.push(`retrying its model request (${live.generation.retry.error.slice(0, 120)})`);
    }

    if (lastAt !== undefined) {
        const quiet = now - lastAt;
        const stalled = soft > 0 && asking.length === 0 && !limited && quiet >= soft;

        parts.push(`last activity ${span(quiet)} ago${stalled ? `: stalled, nothing new for ${span(soft)} or more` : ""}`);
    }

    return parts.map((part) => ` · ${part}`).join("");
}

/**
 * A git worktree for a subagent spawned with `worktree: true` (PP-600, as task_run makes a task's): `subagent/<label>`
 * from the HEAD of the repository its parent works in, at `<top>/.worktrees/subagent-<label>`, here or on a machine.
 * One there already is refused, never reused. Never removed without a person.
 */
async function worktreeFor(host: Pick<PocketHost, "run">, cwd: string, label: string): Promise<{ folder: string; branch: string }> {
    const top = await host.run(cwd, "git rev-parse --show-toplevel && git rev-parse --verify --quiet HEAD");

    if (top.code !== 0) {
        throw new Error(`${parsePlace(cwd).path} is not in a git repository with a commit, so worktree: true cannot be done. Leave it out, or ask the user.`);
    }

    const root = top.stdout.trim().split(/\r?\n/)[0]!;
    const branch = `subagent/${label}`;
    const path = `${root}/.worktrees/subagent-${label}`;
    const script = [
        "set -e",
        `cd ${quote(root)}`,
        // Kept out of the repository's own status, without changing a tracked file.
        `exclude="$(git rev-parse --git-common-dir)/info/exclude"`,
        `mkdir -p "$(dirname "$exclude")"`,
        `grep -qxF '.worktrees/' "$exclude" 2>/dev/null || echo '.worktrees/' >> "$exclude"`,
        `if [ -e ${quote(path)} ] || git show-ref --verify --quiet ${quote(`refs/heads/${branch}`)}; then echo "${branch} or its folder is there already: give the subagent another name." >&2; exit 3; fi`,
        `git worktree add -q -b ${quote(branch)} ${quote(path)} HEAD`,
    ].join("\n");
    const made = await host.run(cwd, script, 300);

    if (made.code !== 0) {
        throw new Error(`The worktree could not be made: ${(made.stderr || made.stdout).trim().slice(0, 500)}`);
    }

    return { folder: formatPlace({ ...parsePlace(cwd), path }), branch };
}

/** How long a change counts for the same-file check (PP-600), and how many it keeps at most. */
const CHANGED_MS = 60 * 60_000;
const MAX_CHANGES = 2000;

/** The subagents' own tool (PP-600): only a subagent is offered it, from its spawn on (`subagent-runs.ts`). */
export { STEP_TOOL };
/** A step's line, in characters, and its minutes left, at most (pi-pocket 0.33's `MAX_STEP` and `MAX_ETA_MINUTES`). */
const MAX_STEP = 80;
const MAX_ETA = 24 * 60;

/**
 * A subagent's step, for status (PP-600): its line, how long ago it said it, and the time left it gave, or that it is
 * past that.
 */
function stepLine(step: { text: string; at: number; eta?: number }, now: number): string {
    const left = step.eta === undefined ? "" : step.eta > now ? `, about ${span(step.eta - now)} left` : `, ${span(now - step.eta)} past its estimate`;

    return ` · step "${step.text}" ${span(now - step.at)} ago${left}`;
}

/**
 * Offer a deferred tool in `conversationId` from its next request, as Pi Durable's `addTools` does: added to an explicit
 * tool list (a spawn's `tools`), and loaded in `modelTools`.
 */
async function offerTool(tx: Tx, conversationId: ConversationId, name: string): Promise<void> {
    const state = await tx.doc(AgentDoc, conversationId);

    if (Array.isArray(state.tools) && !state.tools.includes(name)) {
        state.tools = [...state.tools, name];
    }

    if (Array.isArray(state.modelTools)) {
        if (!state.modelTools.includes(name)) {
            state.modelTools = [...state.modelTools, name];
        }

        return;
    }

    const add = state.modelTools?.add ?? [];

    if (!add.includes(name)) {
        state.modelTools = { ...state.modelTools, add: [...add, name] };
    }
}

/** The owner's stall times (PP-583), or the defaults on a host without them. */
const stallTimes = (host: PocketHost) => host.stallTimes?.() ?? { softMs: DEFAULT_STALL.notice * 60_000, hardMs: DEFAULT_STALL.stop * 60_000 };

type StallAction = { kind: "tool"; conversationId: ConversationId; callId: string } | { kind: "run"; conversationId: ConversationId; taskId: number };

/** `seen`: each subagent's progress, as last seen, and since when it is so. */
type StallState =
    | { phase: "look"; seen?: Record<string, { print: string; at: number }> }
    | { phase: "act"; seen: Record<string, { print: string; at: number }>; actions: StallAction[]; alerts: string[] };

/**
 * The stall watch of a parent's subagents at work (PP-570, from pi-pocket #329 by Tanner Middleton): it looks once a
 * minute (`STALL.lookMs`), with no model call. One with no progress (no new message, call, result or output) past
 * the owner's notice time (`host.stallTimes`, 30 minutes by default, PP-583) is reported to the parent, once a quiet
 * spell, with what it waits on and since when; those of one look go as one message. Past the stop time (60 minutes by
 * default) its stuck call is stopped (or its run, when no call runs), the parent is told,
 * and the session gets a notice; `STALL.maxStops` times at most for one message, then a person decides. Either time 0
 * is off. A wait for a
 * person's approval or a provider's limit is no quiet time. It ends when none is at work; the next message to a
 * subagent starts it again. Different from PP-511/513/515, which deal with idle subagents.
 */
function stallWatchFor(Courier: CourierTask, host: PocketHost) {
    return defineTask<null, StallState, null>({
        name: "pocket.subagent-stall-watch",
        version: 1,
        initial: () => ({ phase: "look" }),
        phases: {
            look: async (watch, runtime, context) => {
                const parent = runtime.conversationId;
                const { softMs: soft, hardMs: hard } = stallTimes(host);
                const { maxStops } = STALL;
                const at = runtime.now();
                const doc = await runtime.snapshot(SubagentsDoc, parent, context);
                const before = watch.state.checkpoint.seen ?? {};
                const busy: { name: string; record: SubagentRecord; live: LiveState }[] = [];

                for (const [name, record] of Object.entries(doc?.agents ?? {})) {
                    const live = await runtime.snapshot(LiveDoc, record.conversationId, context);

                    if (live?.run !== undefined) {
                        busy.push({ name, record, live });
                    }
                }

                const seen: Record<string, { print: string; at: number }> = {};

                for (const { name, record, live } of busy) {
                    // A wait for a person, or for a provider's limit, is no quiet time: it starts again when the wait ends.
                    const waits = host.approvals.forConversation(record.conversationId).length > 0 || host.limitWaiting?.(record.conversationId) === true;
                    const print = waits ? `waits ${at}` : progressOf(live);
                    const prev = Object.hasOwn(before, name) ? before[name] : undefined;

                    seen[name] = { print, at: prev?.print === print ? prev.at : at };
                }

                const actions: StallAction[] = [];
                const alerts: string[] = [];

                await runtime.commit(async (tx) => {
                    // Reads first: a commit reads the tables only before it writes one.
                    const recent = new Map<string, number | undefined>();

                    for (const { name, record } of busy) {
                        recent.set(name, await lastActivity(tx, record.conversationId));
                    }

                    const state = await tx.doc(SubagentsDoc, parent);
                    // A message on its way to a subagent not at work yet keeps the watch: the newest reporters.
                    let waiting = false;

                    for (const reporter of Object.values(state.reporters).slice(-20)) {
                        waiting ||= await working(tx, reporter);
                    }

                    const queuedBatchId = await queuedBatch(tx, parent, state.sending?.request);
                    const courierIdle = !(await working(tx, state.courier));
                    const reports: PendingReport[] = [];

                    for (const { name, record: was, live } of busy) {
                        const record = state.agents[name];

                        if (record === undefined || record.conversationId !== was.conversationId) {
                            continue;
                        }

                        // A step it said (PP-600) is progress too.
                        const since = Math.max(recent.get(name) ?? 0, seen[name]!.at, record.step?.at ?? 0);
                        const quiet = at - since;

                        if (record.stall?.since !== since) {
                            record.stall = { since };
                        }

                        if (seen[name]!.print.startsWith("waits ")) {
                            continue;
                        }

                        const stall = record.stall!;
                        const on = waitingOn(live);

                        if (soft > 0 && quiet >= soft && stall.told !== true) {
                            stall.told = true;
                            reports.push({
                                name,
                                text: `${REPORT_PREFIX}${name} stalled: no progress for ${span(quiet)}, waiting on ${on.what} since ${clock(since)}.${hard > 0 ? ` pi-phone stops that ${on.callId === undefined ? "run" : "call"} at ${span(hard)} with no progress.` : ""} Its report still comes by itself]`,
                            });
                        }

                        if (hard <= 0 || quiet < hard || stall.stopped === true) {
                            continue;
                        }

                        stall.stopped = true;
                        const asked = record.askedAt ?? 0;
                        const count = record.stops?.askedAt === asked ? record.stops.count : 0;

                        if (count >= maxStops) {
                            reports.push({
                                name,
                                text: `${REPORT_PREFIX}${name} stalled again: no progress for ${span(quiet)}, waiting on ${on.what} since ${clock(since)}. pi-phone stopped its work ${maxStops} times already and stops it no more: stop it, or ask the user what to do]`,
                            });
                            alerts.push(`Subagent ${name} made no progress for ${span(quiet)}, waiting on ${on.what}. It was stopped ${maxStops} times already, so it is left for you to decide.`);
                            continue;
                        }

                        record.stops = { askedAt: asked, count: count + 1 };
                        const which = `stop ${count + 1} of ${maxStops}`;

                        if (on.callId !== undefined && typeof host.stopToolCall === "function") {
                            actions.push({ kind: "tool", conversationId: record.conversationId, callId: on.callId });
                            reports.push({
                                name,
                                text: `${REPORT_PREFIX}${name}: pi-phone stopped ${on.what}, which made no progress for ${span(quiet)} (${which}). The subagent goes on with that call's result; its report comes by itself]`,
                            });
                        } else {
                            actions.push({ kind: "run", conversationId: record.conversationId, taskId: Number(live.run!.taskId) });
                            reports.push({
                                name,
                                text: `${REPORT_PREFIX}${name} stopped by pi-phone: no progress for ${span(quiet)}, waiting on ${on.what} (${which}). Send it the work again, or ask the user]`,
                            });
                        }

                        alerts.push(`pi-phone stopped ${on.what} of subagent ${name}: no progress for ${span(quiet)} (${which}).`);
                    }

                    if (reports.length > 0) {
                        // As a subagent's report goes (`reporterFor`'s `report`), with the reads done above: a batch still in
                        // the parent's queue is taken back and goes again with these, and a courier starts when none works.
                        const taken = queuedBatchId === undefined ? [] : (state.sending?.reports ?? []);

                        if (queuedBatchId !== undefined) {
                            await unqueue(tx, parent, queuedBatchId);
                            delete state.sending;
                        }

                        state.outbox = [...taken, ...(state.outbox ?? []), ...reports];

                        if (courierIdle) {
                            state.courier = await tx.createTask(Courier, null, BACKGROUND);
                        }
                    }

                    if (busy.length === 0 && !waiting) {
                        delete state.stallWatch;

                        return { status: "terminal", outcome: { status: "completed", result: null } };
                    }

                    if (actions.length > 0 || alerts.length > 0) {
                        return { status: "running", checkpoint: { phase: "act", seen, actions, alerts } };
                    }

                    return { status: "sleeping", until: at + STALL.lookMs, checkpoint: { phase: "look", seen } };
                }, context);
            },
            // What a look decided, done once its marks are stored: a restart here does it again, which stops nothing twice.
            act: async (watch, runtime, context) => {
                const checkpoint = watch.state.checkpoint as Extract<StallState, { phase: "act" }>;

                for (const action of checkpoint.actions) {
                    if (action.kind === "tool") {
                        await host.stopToolCall?.(action.conversationId, action.callId).catch(() => false);
                        continue;
                    }

                    const live = await runtime.snapshot(LiveDoc, action.conversationId, context);

                    if (Number(live?.run?.taskId) === action.taskId) {
                        await (await runtime.conversation(action.conversationId, context))?.abort(context);
                    }
                }

                for (const alert of checkpoint.alerts) {
                    host.notice("warning", alert, runtime.conversationId);
                }

                await runtime.commit(() => ({ status: "sleeping", until: runtime.now() + STALL.lookMs, checkpoint: { phase: "look", seen: checkpoint.seen } }), context);
            },
        },
        abort: (_watch, runtime, context) =>
            runtime.commit(async (tx) => {
                delete (await tx.doc(SubagentsDoc, runtime.conversationId)).stallWatch;

                return { status: "terminal", outcome: { status: "aborted" } };
            }, context),
    });
}

export default function createSubagents(host: PocketHost) {
    const Courier = courierFor(host);
    const Reporter = reporterFor(Courier, host);
    const StallWatch = stallWatchFor(Courier, host);
    const parameters = obj({
        action: union([
            literal("spawn"),
            literal("send"),
            literal("stop"),
            literal("status"),
        ]),
        name: opt(str({ description: "Short kebab-case name, for example test-runner." })),
        message: opt(str()),
        followUp: opt(bool()),
        thinking: opt(union(THINKING_LEVELS.map((level) => literal(level)), {
                    description:
                        "spawn only, and only when the person asks for a level: its thinking level. Leave it out for the subagents' setting. One its model lacks becomes the nearest lower one it has.",
                })),
        tools: opt(arr(str(), {
                description: "spawn only: the tool names it may use. Default: your tools.",
            })),
        model: opt(str({
                description:
                    "spawn only, and only when the person asks for a model: provider/modelId. Leave it out for the subagents' setting. One the owner does not allow for subagents asks the owner on a card first.",
            })),
        // Its own git worktree and branch (PP-600): the tool's description says when, which keeps the prompt's size.
        worktree: opt(bool()),
    }, { open: true });

    const subagent = defineTool({
        name: "subagent",
        description:
            // What it runs on is the subagents' section's (`GUIDE`): said once, as the prompt budget holds (PP-600).
            "Manage persistent background subagents. Actions: spawn (name, message; model and thinking only when the " +
            "person asks for them; tools to allow; worktree: true when others edit the same files), send (name, message; " +
            "followUp: true queues it after the current answer instead of steering; a cold, large one compacts first), stop (name: aborts its current work), status (one name, or all). Answers come back to you as messages at your " +
            "next pause.",
        parameters,
        // Run again after a crash, to its end (PP-597, from pi-pocket #513): a stop keeps what it aimed at and stops no
        // newer work, a spawn or send keeps its answer and its reporter (by the call's tool task), so neither goes twice.
        replay: "safe",
        execute: async (args, api, context) => {
            const { action, name, message, followUp } = args;
            // A spawn's details say what it runs on and why (PP-281): the transcript's line shows them.
            let runsOn: RunsOn | undefined;
            const reply = (text: string, conversationId?: ConversationId) => ({
                output: [{ type: "text" as const, text }],
                ...(conversationId === undefined || name === undefined
                    ? {}
                    : {
                          details: {
                              action,
                              name,
                              conversationId,
                              ...(message === undefined ? {} : { message }),
                              ...(runsOn === undefined ? {} : runsOn),
                          },
                      }),
            });
            // Subagents idle longer than the setting leave the session first (PP-515): a send to one says so.
            await host.subagentRetire.auto(api.conversationId, context);
            const registry = (await api.snapshot(SubagentsDoc, api.conversationId, context)) ?? {
                agents: {},
                reporters: {},
            };
            const retired = (each: string) => registry.retired?.findLast((record) => record.name === each);

            if (action === "status") {
                // No name: those at work or idle under a day, and how many older ones (PP-515); "all": every one, as the
                // tool's description offers (pi-pocket 0.21.0, PP-132).
                const short = name === undefined;
                const names = short || name === "all" ? Object.keys(registry.agents) : [name];
                const reporting = new Set([...(registry.outbox ?? []), ...(registry.sending?.reports ?? [])].map((report) => report.name));
                const lines: string[] = [];
                let older = 0;

                for (const each of names) {
                    const found = Object.hasOwn(registry.agents, each)
                        ? registry.agents[each]
                        : undefined;

                    if (found === undefined) {
                        const gone = retired(each);

                        if (gone !== undefined) {
                            lines.push(retiredText(gone));
                        }

                        continue;
                    }

                    if (short && !reporting.has(each) && !(await host.subagentRetire.recent(found.conversationId, found, context))) {
                        older++;
                        continue;
                    }

                    // Its context and cache (PP-511): what the next work costs it.
                    const figures = await host.coldSubagents.figures(found.conversationId);

                    // Compacting itself after its work (PP-513): work sent now goes once that is done.
                    const doing = found.finishing !== undefined ? "compacting after its work" : figures.busy ? "working" : "idle";
                    // At work: what it does and how long since anything new (PP-570); not: how its last work ended.
                    const live = figures.busy ? await api.snapshot(LiveDoc, found.conversationId, context) : undefined;
                    const activity =
                        live?.run !== undefined
                            ? activityLine(live, host.approvals.forConversation(found.conversationId).map((each) => each.tool), host.limitWaiting?.(found.conversationId) === true, await api.commit((tx) => lastActivity(tx, found.conversationId), context), Date.now(), stallTimes(host).softMs)
                            : found.failed === true
                              ? ` · last work ${found.error === STOPPED ? "stopped" : `failed: ${found.error ?? "unknown"}`}`
                              : "";

                    // The step it said while at work (PP-600), with the time left it gave.
                    const said = live?.run !== undefined && found.step !== undefined ? stepLine(found.step, api.now()) : "";

                    lines.push(`${each}: ${doing}${said}${figuresLine(figures, Date.now())}${activity}`);
                }

                if (older > 0) {
                    lines.push(`${lines.length === 0 ? "None at work or idle under a day, " : ""}and ${older} older idle one${older === 1 ? "" : "s"} (status all lists them).`);
                }

                return reply(lines.length === 0 ? "No subagents." : lines.join("\n"));
            }

            if (name === undefined || name.trim() === "") {
                return reply(`${action} needs a name.`);
            }

            const agent = Object.hasOwn(registry.agents, name) ? registry.agents[name] : undefined;

            if (action !== "spawn" && agent === undefined) {
                const gone = retired(name);

                // Not woken: its conversation stays as it was, and a new one takes the work.
                return reply(gone === undefined ? `No subagent named ${name}.` : retiredText(gone));
            }

            if (action === "stop") {
                const child = agent!.conversationId;
                // What it aimed at, and whether that was there, kept at the first run: one after a restart stops only that.
                const target = (await api.memo<StopTarget>("subagent.stop.target", context)) ??
                    (await api.memo<StopTarget>("subagent.stop.target", await stopView(api, child, context).then(({ run, queued }) => ({ run, queued })), context));
                const now = await stopView(api, child, context);
                const hit = await api.memo("subagent.stop.hit", stopHits(target, now), context);

                if (hit && stopHits(target, now)) {
                    await (await api.conversation(child, context))!.abort(context);
                }

                return reply(hit ? `Stopped ${name}.` : `${name} had no work to stop.`, child);
            }

            if (message === undefined || message.trim() === "") {
                return reply(`${action} needs a message.`);
            }

            // Run again after a restart once its work went: the same answer, without sending it again.
            const went = await api.memo<Sent>("subagent.sent", context);

            if (went !== undefined) {
                runsOn = went.runsOn;

                return answered(went);
            }

            // Past a spend limit, no new work for a subagent (PP-597, from pi-pocket #513): before a brief's check or a card.
            const held = host.heldBack(api.conversationId);

            if (held !== undefined) {
                throw new Error(`No ${action} now: ${held}. Stop and tell the user; the owner can raise the limit.`);
            }

            // A message that starts with /better (PP-506): pi-better's check of a brief, against the repository, first.
            const sent = BRIEF_MARK.test(message) ? await checkedBrief(message, api, context) : message;

            const parent = await api.agent(context);
            // The subagents' model and thinking the owner set (PP-281): this session's own, or every session's.
            const defaults = defaultsOf(host, api.conversationId);
            // The session's own level is the most a subagent may think, unless the owner set the subagents' level.
            const own = parent.thinkingLevel ?? "off";
            const cap = defaults.thinking === undefined ? own : undefined;

            // Work goes to a subagent only on this session's model, the subagents' setting, one the owner allows, or the
            // one the owner allowed for it on a card: one started on a model the owner no longer allows gets none. A model
            // a person set there is the owner's to allow too.
            // A subagent started before thinking was capped, or one a person raised, thinks no harder than the session
            // for this work (unless the owner set the subagents' level): lowered (never raised) as the work is sent.
            let lowered: ModelThinkingLevel | undefined;
            // A subagent whose cache went cold, with a context worth compacting: it compacts before the message (PP-511).
            let cold: ColdPlan | undefined;

            if (action === "send") {
                const child = await api.snapshot(AgentDoc, agent!.conversationId, context);
                const runs = child?.model;
                const level = child?.thinkingLevel;
                const found =
                    runs === undefined
                        ? undefined
                        : api.models.getModel(runs.provider, runs.modelId);

                if (cap !== undefined && level !== undefined && rank(level) > rank(cap)) {
                    lowered = (found === undefined ? undefined : levelAtMost(found, cap)) ?? cap;
                }

                if (runs !== undefined && !same(runs, parent.model)) {
                    const key = keyOf(runs);

                    if (!allowedModels(host).includes(key) && key !== defaults.model && key !== agent!.approvedModel) {
                        throw new Error(
                            `${name} runs on ${key}, which is neither this session's model, the subagents' model, nor one the user allows for subagents. Do not send it work: start a new subagent, which runs on the subagents' setting, or ask the user.`,
                        );
                    }

                    const problem = await problemOf(host, runs, true);

                    if (problem !== undefined) {
                        throw new Error(
                            `${name} runs on ${keyOf(runs)}, which cannot be used now: ${problem}. Stop and tell the user; do not use another model instead.`,
                        );
                    }
                }

                cold = (await host.coldSubagents.check(agent!.conversationId)).plan;
            }

            // The reporter this sends the work with, which compacts a cold subagent first.
            let reporter: number | undefined;

            // Resolve spawn options before the commit, so a refused model fails without side effects. A model the owner
            // does not allow for subagents, which the person asked for, waits for the owner's card.
            const named = (args as { model?: unknown }).model;
            // The owner's answer is kept: a call run again after a restart does not ask again.
            const approve = async (ref: ModelRef) =>
                (await api.memo<boolean>("subagent.model.allow", context)) ??
                api.memo("subagent.model.allow", (
                    await host.approvals.request(
                        {
                            id: `subagent-model-${String(api.conversationId)}-${String(api.callId)}`,
                            conversationId: api.conversationId as never,
                            taskId: api.taskId as never,
                            ...(api.callId === undefined ? {} : { callId: api.callId }),
                            tool: "subagent",
                            subject: `Start the subagent ${name} on ${keyOf(ref)}`,
                            reason: "It is not one of the models allowed for subagents (Menu › Subagents). Allow runs this subagent on it; the list stays as it is.",
                            createdAt: Date.now(),
                        },
                        context as never,
                    )
                ).allow, context);
            const chosen =
                action === "spawn" ? await chosenModel(host, named, parent.model, defaults.model, approve) : {};
            const model = chosen.ref;
            // Tools that only scripts call (codemode's Only mode, PP-379) can be given too: the subagent gets codemode with them.
            const parentTools =
                action === "spawn" && args.tools !== undefined
                    ? [...new Map([...parent.tools, ...parent.callable].map((tool) => [tool.name, tool])).values()]
                    : [];
            const tools =
                args.tools === undefined
                    ? undefined
                    : args.tools.map((tool) => {
                          const found = parentTools.find((each) => each.name === tool);

                          if (found === undefined) {
                              throw new Error(
                                  `Unknown tool ${tool}. Available: ${parentTools.map((each) => each.name).join(", ")}`,
                              );
                          }

                          return found;
                      });

            // Tools marked for every subagent come along with a list too: those this session has, of the extensions a
            // subagent keeps (never the subagent tools' own).
            if (tools !== undefined) {
                const kept = new Set(
                    parent.extensions
                        .filter((extension) => extension.name !== SubagentTools.name && extension.name !== AgentTeams.name)
                        .flatMap((extension) => (extension.tools ?? []).map((tool) => tool.name)),
                );

                for (const tool of parentTools) {
                    if (kept.has(tool.name) && (tool as ToolRegistration & ToolOptions).subagents === "always" && !tools.some((each) => each.name === tool.name)) {
                        tools.push(tool);
                    }
                }
            }

            const codemode = parentTools.find((tool) => tool.name === "codemode");

            // Without codemode, a subagent given only tools that scripts call could call none of them.
            if (codemode !== undefined && tools?.some((tool) => tool.callers?.includes("model") === false) === true && !tools.includes(codemode)) {
                tools.push(codemode);
            }

            // TypeBox infers no type from a union built from a list; the schema itself checks the value.
            const asked = args.thinking as ModelThinkingLevel | undefined;
            // The level asked for, else the subagents' setting, else the session's own; never above the cap.
            const base = asked ?? defaults.thinking ?? own;
            const wanted = cap !== undefined && rank(base) > rank(cap) ? cap : base;
            const most = wanted;
            const notes: string[] = [];
            let thinking: ModelThinkingLevel | undefined;

            if (wanted !== base) {
                notes.push(`no higher than this session's ${own}`);
            }

            // As the model picker does, but never up: the level wanted, and when its model lacks that level, the nearest
            // lower one it has. On this session's own model, the level the session itself gets when even its lowest is
            // above that; on another model, a refusal.
            if (action === "spawn" && (asked !== undefined || defaults.thinking !== undefined || model !== undefined)) {
                const ref = model ?? parent.model;
                const found =
                    ref === undefined ? undefined : api.models.getModel(ref.provider, ref.modelId);
                const lower = found === undefined ? wanted : levelAtMost(found, wanted);

                if (lower === undefined && model !== undefined) {
                    throw new Error(
                        `${keyOf(model)} cannot think as little as this session (${most}). Leave model out, or ask the user.`,
                    );
                }

                thinking =
                    lower ?? (found === undefined ? wanted : clampThinkingLevel(found, wanted));

                if (thinking !== wanted) {
                    notes.push(`its model has no ${wanted}`);
                }
            }

            // Its reporter made already: the call ran to here before a restart, and its work went.
            let made = false;
            // Its own git worktree and branch (PP-600), made before the commit; a name taken already gets none.
            let worktree: { folder: string; branch: string } | undefined;

            if (action === "spawn" && args.worktree === true) {
                // A worktree this call made before a restart: the run again takes it, and the commit below finds its reporter.
                const kept = await api.memo<{ folder: string; branch: string }>("subagent.worktree", context);

                if (kept === undefined && Object.hasOwn(registry.agents, name)) {
                    return reply(`${name} already exists; use send.`);
                }

                const label = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "subagent";

                // Kept with the call: one run again after a restart takes the worktree it made, not a refusal of it.
                worktree =
                    kept ??
                    (await api.memo("subagent.worktree", await worktreeFor(host, host.cwdOf(api.conversationId), `${String(api.conversationId)}-${label}`), context));
            }

            const where = worktree === undefined ? "" : ` It works in its own git worktree: branch ${worktree.branch}, folder ${parsePlace(worktree.folder).path}.`;
            const result = await api.commit(async (tx) => {
                const state = await tx.doc(SubagentsDoc, api.conversationId);
                // Reads first: whether the stall watch (PP-570) is at work already.
                const watched = await working(tx, state.stallWatch);
                const before = state.reporters[String(api.taskId)];

                if (before !== undefined) {
                    made = true;
                    reporter = Number(before);

                    // A spawn's worktree (PP-600) is said again: Pi learns its branch from this answer.
                    return action === "send" ? `Sent to ${name}.` : `Started ${name}.${where}`;
                }

                if (action === "spawn") {
                    if (Object.hasOwn(state.agents, name)) {
                        return `${name} already exists; use send.`;
                    }

                    const anchor = await tx.createTask(Anchor, null, BACKGROUND);
                    // Owned by a task of this conversation, so it starts as a copy of this agent.
                    const child = await tx.createConversation({
                        ownership: { kind: "task", taskId: anchor },
                    });

                    await configure(tx, child.id, {
                        extensions: { remove: [SubagentTools, AgentTeams] },
                        instructions: `You are the subagent "${name}". You work for another agent, not directly for a person, although a person may open your conversation and talk to you. Answer requests completely but concisely: your final answer is what gets reported back. Before each long phase (a test suite, a build, a job left running in the background), call subagent_step first with the minutes left (eta).`,
                        ...(model === undefined ? {} : { model }),
                        ...(thinking === undefined ? {} : { thinkingLevel: thinking }),
                        ...(tools === undefined ? {} : { tools }),
                        ...(worktree === undefined ? {} : { cwd: worktree.folder }),
                    });
                    // Its own tool to say its step (PP-600): offered to it alone, never to a session.
                    await offerTool(tx, child.id, STEP_TOOL);
                    state.agents[name] = {
                        conversationId: child.id,
                        reported: [],
                        ...(chosen.approved === true && model !== undefined ? { approvedModel: keyOf(model) } : {}),
                        ...(worktree === undefined ? {} : { worktree }),
                    };
                }

                const record = state.agents[name]!;
                const conversationId = record.conversationId;
                const requestedBy = host.requesterOf(api.conversationId);

                if (lowered !== undefined) {
                    await configure(tx, conversationId, { thinkingLevel: lowered });
                }

                // For the subagents bar: what it works on now, and since when. A step of earlier work is done.
                record.asked = sent.trim().slice(0, 300);
                record.askedAt = Date.now();
                delete record.step;
                delete record.overlap;
                const input = {
                    name,
                    conversationId,
                    message: sent,
                    followUp: action === "send" && followUp === true,
                    ...(requestedBy === undefined ? {} : { requestedBy }),
                    ...(cold === undefined ? {} : { cold }),
                    askedAt: record.askedAt,
                };

                // Keyed by the call's own tool task: each call of a run has its own, and a call keeps it across a restart.
                state.reporters[api.taskId] = await tx.createTask(Reporter, input, BACKGROUND);
                reporter = Number(state.reporters[api.taskId]);

                // The newest only (task ids are integer keys, so the oldest come first): a forgotten reporter goes on.
                const keys = Object.keys(state.reporters);

                for (const old of keys.slice(0, Math.max(0, keys.length - SUBAGENT_RECORDS.reporters))) {
                    delete state.reporters[old];
                }

                // Work for a subagent: the stall watch looks at it while it works (PP-570).
                if (!watched) {
                    state.stallWatch = await tx.createTask(StallWatch, null, BACKGROUND);
                }

                if (action === "send") {
                    // Compacting itself after its last work (PP-513): the message waits for that, then goes.
                    const waits = record.finishing === undefined ? "" : ` It gets the message once it has compacted its context after its last work.`;

                    return lowered === undefined
                        ? `Sent to ${name}.${waits}`
                        : `Sent to ${name}, thinking at ${lowered} now: no higher than this session's.${waits}`;
                }

                const runs = model ?? parent.model;
                const on = runs === undefined ? "" : ` on ${keyOf(runs)}`;
                const level = thinking ?? own;

                runsOn = {
                    ...(runs === undefined ? {} : { model: keyOf(runs) }),
                    thinking: level,
                    why: chosen.approved === true
                        ? "approved"
                        : named !== undefined || asked !== undefined
                          ? "asked"
                          : defaults.from.model === "own" || defaults.from.thinking === "own"
                            ? "own"
                            : defaults.from.model === "all" || defaults.from.thinking === "all"
                              ? "all"
                              : "session",
                };

                return notes.length === 0
                    ? `Started ${name}${on}, thinking ${level}.${where}`
                    : `Started ${name}${on}, thinking at ${level}: ${notes.join(", and ")}.${where}`;
            }, context);
            // A cold subagent's compaction is the one its reporter was given, whichever run of the call gave it.
            if (made) {
                cold = ((await api.getTask(reporter as TaskId, context))?.input as ReporterInput | undefined)?.cold;
            }

            const current = (await api.snapshot(SubagentsDoc, api.conversationId, context))?.agents[
                name
            ];

            return answered(
                await api.memo<Sent>(
                    "subagent.sent",
                    {
                        text: result,
                        ...(current === undefined ? {} : { conversationId: Number(current.conversationId) }),
                        ...(reporter === undefined ? {} : { reporter }),
                        ...(cold === undefined ? {} : { cold }),
                        ...(runsOn === undefined ? {} : { runsOn }),
                    },
                    context,
                ),
            );

            /** The call's answer; awaited, it says what compacting came to, and a failure that the message did not go. */
            async function answered(sent: Sent) {
                const conversationId = sent.conversationId as ConversationId | undefined;

                if (sent.cold === undefined || sent.reporter === undefined) {
                    return reply(sent.text, conversationId);
                }

                const compacted = await compactedBy(api, name!, sent.reporter, context);
                const said = compactedText(name!, compacted, sent.cold);

                return reply("error" in compacted ? said : `${said} ${sent.text}`, conversationId);
            }
        },
    });

    // Code review by a subagent (PP-357): `start` looks the target up where the session works and starts a reviewer with
    // pi-review's rubric and the read-only tools; its answer comes back as a report the app draws as a card. `post` puts
    // a pull request's review on GitHub, after the person allows it on a card.
    const review = defineTool({
        name: "review",
        description:
            "Code review by a subagent with a fresh context (it answers later, as a subagent report the app shows as a card). " +
            "action start: target changes (the folder's uncommitted changes, the default), branch (ref: the base branch), commit (ref: a sha), " +
            "pr (ref: a GitHub pull request's number or link; read without checking it out), or folders (paths); extra: a focus. " +
            "action post: name (the reviewer, review-…): post its pull request review to GitHub, after the person approves on a card. " +
            "When the report comes, do not repeat its findings: the person sees them on the card.",
        parameters: obj({
            action: union([literal("start"), literal("post")]),
            target: opt(union([literal("changes"), literal("branch"), literal("commit"), literal("pr"), literal("folders")])),
            ref: opt(str({ description: "branch: the base; commit: the sha; pr: the number or link" })),
            paths: opt(arr(str(), { description: "folders: the paths" })),
            extra: opt(str({ description: "What to focus on, in the person's words" })),
            name: opt(str({ description: "post: the reviewer's name" })),
        }, { open: true }),
        // Not rerun after a crash: it may have started a reviewer or posted already.
        replay: "unsafe",
        execute: async (args, api, context) => {
            const text = (value: string) => ({ output: [{ type: "text" as const, text: value }] });
            const cwd = host.cwdOf(api.conversationId);
            const run = (command: string) => host.run(cwd, command, 120);

            if (args.action === "post") {
                const registry = await api.snapshot(SubagentsDoc, api.conversationId, context);
                const record = args.name === undefined ? undefined : registry?.agents[args.name];
                const pr = record?.review?.pr;

                if (record === undefined || pr === undefined) {
                    return text(`${args.name ?? "(no name)"} is not a review of a pull request here.`);
                }

                const answered = record.reported.at(-1);
                const answer =
                    answered === undefined
                        ? undefined
                        : await api.commit(async (tx) => (await tx.entry(AssistantEntry, answered))?.model?.[0] as AssistantMessage | undefined, context);
                const result = parseReviewResult(textOf(answer));

                if (result === undefined) {
                    return text(`${args.name} has no finished review to post (its answer has no review-result block).`);
                }

                const shown = diffLines((await run(`git diff ${quote(pr.mergeBase)} ${quote(pr.headSha)}`)).stdout);
                const posted = githubReview(result, shown);
                const allowed = await host.approvals.request(
                    {
                        id: `review-post-${String(api.conversationId)}-${String(api.callId)}`,
                        conversationId: api.conversationId as never,
                        taskId: api.taskId as never,
                        ...(api.callId === undefined ? {} : { callId: api.callId }),
                        tool: "review",
                        subject: `Post this review to PR #${pr.number}?`,
                        reason: `${pr.repo} · as you (gh) · ${posted.event === "REQUEST_CHANGES" ? "Request changes" : "Comment"} · ${posted.comments.length} line comment${posted.comments.length === 1 ? "" : "s"} and a summary with the verdict${result.callouts.length === 0 ? "" : " and the callouts"}.`,
                        createdAt: Date.now(),
                    },
                    context as never,
                );

                if (!allowed.allow) {
                    return text("The person did not allow posting it; nothing went to GitHub.");
                }

                const fence = `PI_REVIEW_${Date.now()}`;
                const sent = await run(
                    `gh api --method POST ${quote(`repos/${pr.repo}/pulls/${pr.number}/reviews`)} --input - <<'${fence}'\n${JSON.stringify({ commit_id: pr.headSha, ...posted })}\n${fence}`,
                );

                if (sent.code !== 0) {
                    return text(`GitHub did not take the review: ${(sent.stderr.trim() || sent.stdout.trim()).slice(0, 600)}`);
                }

                const url = (JSON.parse(sent.stdout) as { html_url?: string }).html_url ?? pr.url;

                return text(`Posted to PR #${pr.number} (${posted.event === "REQUEST_CHANGES" ? "Request changes" : "Comment"}, ${posted.comments.length} line comments): ${url}`);
            }

            const target: ReviewTarget =
                args.target === undefined || args.target === "changes"
                    ? { kind: "changes" }
                    : args.target === "folders"
                      ? { kind: "folders", paths: args.paths ?? (args.ref === undefined ? [] : [args.ref]) }
                      : args.ref === undefined || args.ref.trim() === ""
                        ? (() => {
                              throw new Error(`${args.target} needs ref.`);
                          })()
                        : args.target === "branch"
                          ? { kind: "branch", base: args.ref }
                          : args.target === "commit"
                            ? { kind: "commit", sha: args.ref }
                            : { kind: "pr", pr: args.ref.replace(/^#/, "") };

            if (target.kind === "folders" && target.paths.length === 0) {
                throw new Error("folders needs paths.");
            }

            const { meta, instructions } = await prepareReview(run, target);
            const prompt = reviewPrompt(instructions, await reviewGuidelines(run), args.extra?.trim() || undefined);
            const registry = await api.snapshot(SubagentsDoc, api.conversationId, context);
            const slug = (meta.pr === undefined ? meta.kind : `pr-${meta.pr.number}`).replace(/[^a-z0-9-]/g, "");
            let name = `review-${slug}`;

            for (let n = 2; registry !== null && registry !== undefined && Object.hasOwn(registry.agents, name); n += 1) {
                name = `review-${slug}-${n}`;
            }

            // Read only: it looks with git and reads files; it has no edit or write.
            const parent = await api.agent(context);
            // In codemode's Only mode (PP-379) they are the session's for scripts only: callable, not offered.
            const tools = ["read", "bash", "grep", "find", "ls"].filter((tool) => [...parent.tools, ...parent.callable].some((each) => each.name === tool));
            const started = await subagent.execute({ action: "spawn", name, message: prompt, tools }, api, context);

            await api.commit(async (tx) => {
                const state = await tx.doc(SubagentsDoc, api.conversationId);

                const record = state.agents[name];

                if (record !== undefined) {
                    record.review = meta;
                }
            }, context);

            const said = (started.output ?? []).map((part) => (part.type === "text" ? part.text : "")).join("");

            return {
                output: [{ type: "text" as const, text: `Reviewing ${meta.label}${meta.files === undefined ? "" : ` (${meta.files} files)`} in the subagent ${name}. ${said} Its findings come back as a card the person sees: when its report comes, do not repeat them; say in a line what you will do next, if anything.` }],
                ...(started.details === undefined ? {} : { details: started.details }),
            };
        },
    });

    // Which models Pi may use, with their limits (PP-281): read only, for picking one the person asks for.
    const models = defineTool({
        name: "models",
        description:
            "The models Pi may use, by provider with its plan windows (5-hour, weekly, premium requests: how much is used and when it resets): each model's whether it is ready now, its context, highest thinking level, price, whether subagents run on it or may, and whether your person starred it as a favorite. query: words of its provider, id or name (opus, codex); available: only those ready now; favorites: only your person's favorites. Read only.",
        parameters: obj({
            query: opt(str({ description: "Words to match, such as opus or openai-codex" })),
            available: opt(bool({ description: "Only the models ready now" })),
            favorites: opt(bool({ description: "Only the models your person starred as favorites" })),
        }, { open: true }),
        replay: "safe",
        execute: async (args, api) => ({
            output: [
                {
                    type: "text" as const,
                    text:
                        typeof host.modelsReport === "function"
                            ? await host.modelsReport(args.query, args.available === true, { caller: api.conversationId, favorites: args.favorites === true })
                            : "This server cannot list its models.",
                },
            ],
        }),
    });

    // A subagent's step (PP-600, after pi-pocket 0.33's `team step` by Tanner Middleton): one line and the minutes left,
    // for the subagents bar, the board and status; the stall watch counts it as progress. Deferred, and loaded only in
    // subagents (`offerTool` at spawn): no session's prompt carries it.
    const step = defineTool({
        name: STEP_TOOL,
        description:
            "Tell the person and the agent you work for what you work on now: one line (message) and, when you know it, the minutes left (eta). " +
            "Call it at the start of each long phase (a test run, a build, a long search). It wakes no one: carry on.",
        parameters: obj({
            message: str({ description: "One line, such as: running the tests" }),
            eta: opt(num({ minimum: 0, maximum: MAX_ETA, description: "Minutes left" })),
        }, { open: true }),
        deferred: true,
        // It sets the step to a value: doing it again changes nothing more.
        replay: "safe",
        execute: async (args, api, context) => {
            const parent = host.parentOf(Number(api.conversationId));

            if (parent === undefined) {
                throw new Error(`${STEP_TOOL} is for subagents, and this session is not one.`);
            }

            // Cut by characters, not UTF-16 units: no half of a pair is stored.
            const text = Array.from(args.message.replace(/\s+/g, " ").trim()).slice(0, MAX_STEP).join("").trim();
            const eta = args.eta;

            if (text === "") {
                throw new Error("A step needs one line in message.");
            }

            if (eta !== undefined && (!Number.isFinite(eta) || eta < 0 || eta > MAX_ETA)) {
                throw new Error(`eta is the minutes left: a number from 0 to ${MAX_ETA}.`);
            }

            const at = api.now();
            const named = await api.commit(async (tx) => {
                const state = await tx.doc(SubagentsDoc, parent as unknown as ConversationId);
                const found = Object.entries(state.agents).find(([, record]) => record.conversationId === api.conversationId);

                if (found !== undefined) {
                    found[1].step = { text, at, ...(eta === undefined ? {} : { eta: at + Math.round(eta * 60_000) }) };
                }

                return found?.[0];
            }, context);

            if (named === undefined) {
                throw new Error("This subagent left its session's subagents (retired): its step shows nowhere.");
            }

            return { output: [{ type: "text" as const, text: "Step noted. It wakes no one: carry on." }] };
        },
    });

    const SubagentTools: Extension = defineExtension({
        name: SUBAGENT_TOOLS_EXTENSION,
        tasks: [Anchor, Reporter, Courier, StallWatch],
        tools: [subagent, models, review],
        // Fixed: the settings and the allowed models change without sending it again (the models tool reads them).
        sections: [section("subagents", () => GUIDE)],
    });

    // Who changed each file last, by parent: `${parent}\0${file}` (PP-600). In memory, as upstream keeps it: a restart
    // forgets older changes.
    const changes = new Map<string, { conversationId: ConversationId; at: number }>();

    /**
     * After an edit or write of a subagent (PP-600, after pi-pocket 0.33's same-file note by Tanner Middleton): when
     * another subagent of its parent, at work now, changed the same file within the hour, both records say so (the bar
     * shows it), the parent gets one short report, and the subagent a note, which this returns. Paths count from the
     * folder each works in, so subagents in worktrees of their own (`worktree: true`) never meet.
     */
    const sameFile = async (api: ToolExecutionApi, path: unknown, context: Context): Promise<string | undefined> => {
        const above = host.parentOf(Number(api.conversationId));

        if (above === undefined || typeof path !== "string" || path.trim() === "") {
            return undefined;
        }

        const parent = above as unknown as ConversationId;
        const place = parsePlace(host.cwdOf(api.conversationId));
        const absolute = posix.resolve(place.path, path);
        const within = posix.relative(place.path, absolute);
        const shown = within !== "" && !within.startsWith("..") ? within : absolute;
        const key = `${String(parent)}\0${formatPlace({ ...place, path: absolute })}`;
        const now = api.now();
        const last = changes.get(key);

        // Newest last, so the oldest go first.
        changes.delete(key);
        changes.set(key, { conversationId: api.conversationId, at: now });

        for (const [each, change] of changes) {
            if (changes.size <= MAX_CHANGES && now - change.at <= CHANGED_MS) {
                break;
            }

            changes.delete(each);
        }

        if (last === undefined || last.conversationId === api.conversationId || now - last.at > CHANGED_MS) {
            return undefined;
        }

        // Only one at work now: one that ended is done with the file.
        if ((await api.snapshot(LiveDoc, last.conversationId, context))?.run === undefined) {
            return undefined;
        }

        const other = await api.commit(async (tx) => {
            const state = await tx.doc(SubagentsDoc, parent);
            // Reads first: a commit reads the tables only before it writes one.
            const queuedBatchId = await queuedBatch(tx, parent, state.sending?.request);
            const courierIdle = !(await working(tx, state.courier));
            const nameOf = (id: ConversationId) => Object.entries(state.agents).find(([, record]) => record.conversationId === id)?.[0];
            const name = nameOf(api.conversationId);
            const theirs = nameOf(last.conversationId);

            if (name === undefined || theirs === undefined) {
                return undefined;
            }

            const mine = state.agents[name]!;
            const them = state.agents[theirs]!;

            // Told once for this file and pair.
            if (mine.overlap?.file === shown && mine.overlap.with === theirs) {
                return undefined;
            }

            mine.overlap = { file: shown, with: theirs, at: now };
            them.overlap = { file: shown, with: name, at: now };
            // As the stall watch's reports go: a batch still in the parent's queue goes again with it.
            const taken = queuedBatchId === undefined ? [] : (state.sending?.reports ?? []);

            if (queuedBatchId !== undefined) {
                await unqueue(tx, parent, queuedBatchId);
                delete state.sending;
            }

            state.outbox = [
                ...taken,
                ...(state.outbox ?? []),
                {
                    name,
                    text: `${REPORT_PREFIX}${name} and ${theirs} both changed ${shown}: one may undo the other's work. Tell one to wait, or give parallel edits worktree: true]`,
                },
            ];

            // The parent's courier: this commit is the subagent's, whose conversation a task would default to.
            if (courierIdle) {
                state.courier = await tx.createTask(Courier, null, { ...BACKGROUND, conversationId: parent });
            }

            return theirs;
        }, context);

        if (other === undefined) {
            return undefined;
        }

        const ago = Math.max(1, Math.round((now - last.at) / 60_000));

        return `\nNote: the subagent ${other}, at work beside you, changed this file ${ago} min ago; the agent you work for was told. Read the file again before you change more.`;
    };

    /** `edit` or `write`, with the same-file check after a change that worked. */
    const watched = (tool: ToolRegistration): ToolRegistration => ({
        ...tool,
        execute: async (args, api, context) => {
            const result = await tool.execute(args, api, context);

            if (result.isError === true) {
                return result;
            }

            const note = await sameFile(api, (args as { path?: unknown }).path, context);

            // A result with no output of its own shows its tool's text: a line added here would replace that.
            return note === undefined || result.output === undefined ? result : { ...result, output: [...result.output, { type: "text" as const, text: note }] };
        },
    });

    // Apart, as subagents leave `pocket-subagents` out and keep this one.
    const SubagentOwn: Extension = defineExtension({
        name: "pocket-subagent-own",
        tools: [step],
        wraps: ["edit", "write"].map((tool): Wrap => ({ kind: "tool", tool, wrap: watched })),
    });

    return [SubagentTools, SubagentOwn];
}
