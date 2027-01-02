/**
 * `interview`: a form of questions for the person, as pi-interview has it (its question format and its words back to
 * Pi, `interviews.ts`), shown in the app instead of a browser window. The call waits like an approval: its card in the
 * conversation has Answer, which opens the form; the phone tells the person; the session shows it waits for them. The
 * questions and the person's draft are in the conversation (`InterviewsDoc`), so a restart loses nothing: the call asks
 * again, or finds the answer given while it was away.
 *
 * With `async: true` the call returns at once with the interview's id and Pi keeps working: a durable background task
 * waits for the person instead, and when they submit, skip, or it times out, sends the conversation the same words as
 * a message starting "Interview <id> finished." (`deliver.ts`), which starts Pi's next turn when it is idle; while Pi
 * works, it joins the running turn at its next step, or waits behind the run, as the setting `interview.delivery` says
 * (steer or queue, PP-761).
 */
import type { Context } from "@earendil-works/chord/context";
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import { type ConversationId, defineExtension, defineTask, defineTool, section, type TaskId } from "@earendil-works/pi-durable";
import { deliver } from "../deliver.ts";
import type { PocketHost } from "../host.ts";
import { type Interview, InterviewsDoc, outcomeText, parseQuestions, prefillOf, type QuestionsFile, validateQuestions } from "../interviews.ts";

const reply = (text: string, details?: Record<string, string>, isError = false) => ({
    output: [{ type: "text" as const, text }],
    ...(details === undefined ? {} : { details }),
    ...(isError ? { isError: true } : {}),
});

const DESCRIPTION =
    "Present a form of questions to the person, in the app: they answer when they can, and the call waits for them. " +
    "Use it to choose between approaches, gather requirements before building, settle a decision with parts, or pick next steps when your work is done: better than chat for structured input. " +
    "Pass questions as inline JSON (preferred) or a path to a JSON file. " +
    'Format: { "title": "...", "description": "...", "questions": [{ "id": "q1", "type": "single|multi|text|image|info", "question": "...", "options": ["A", "B"], "context": "...", "content": { "source": "...", "lang": "ts" }, "media": { "type": "image|mermaid|table|html", ... } }] }. ' +
    "Options are strings or { label, content? }. single and multi questions also offer Other, with a text field. " +
    "Set recommended (with context explaining why): those options show a Recommended badge and are pre-selected. " +
    'conviction: "slight" when unsure (not pre-selected), "strong" when very sure. weight: "critical" for key decisions, "minor" for small ones. ' +
    "When there are recommendations, set description to guide the review (e.g. 'Review my suggestions and adjust as needed'). " +
    'content shows code or Markdown (lang "md") above the options; Markdown can hold ```mermaid diagrams. ' +
    'Media: { type: "image", src, alt, caption } (a file path or data: URL), { type: "table", table: { headers, rows, highlights } }, { type: "mermaid", mermaid: "flowchart LR..." } (for charts too: pie, xychart), { type: "html", html }. ' +
    "Types: single (one choice), multi (several), text (free text), image (photos the person takes or picks, returned as file paths: read them), info (context only, no answer). " +
    "async: true returns at once with the interview's id, so you keep working; the answers come later in a message starting \"Interview <id> finished.\", which starts a turn when you are idle.";

const TASK = "pocket.interview";
/** Sends of an async interview's answers before it gives up (see `deliver.ts`). */
const MAX_SENDS = 5;
const BACKGROUND = { ownership: { kind: "conversation" }, background: true } as const;

type AsyncInput = { callId: string; title: string; timeout?: number; deadline?: number };
type AsyncState = { phase: "ask" } | { phase: "report"; text: string; attempt: number };

/** The short id Pi and the person see for an async interview. */
const shortId = (callId: string) => callId.replace(/[^A-Za-z0-9]/g, "").slice(-8);

/**
 * In every prompt while the module is on. The end of a piece of work is named (PP-522): after a subagent's report or a
 * CI run, Pi listed the next steps in its summary for the owner to pick, rather than in an interview.
 */
export const ASKING = `Asking the person: when they must choose between options, or answer several things at once (requirements, a decision with parts), call interview instead of asking in chat, at the end of your work too: next steps for them to pick go in interview, not in a numbered list. Give your recommendation with each question. A single yes/no question, or one short question, stays in chat.`;

export default function createInterview(host: PocketHost) {
    /**
     * Wait for the person: the interview's card asks them (an approval with the form), the phone tells them. Answered
     * in its form, its status is set there; denied from its card, or timed out at `deadline` (ms), `settle` marks it
     * so (`ending`) and gives the interview as it ended.
     */
    const waitForPerson = async (
        where: { conversationId: ConversationId; taskId: TaskId; callId: string },
        item: Interview,
        deadline: number | undefined,
        settle: (ending: (items: Record<string, Interview>) => Interview) => Promise<Interview>,
        context: Context,
    ): Promise<Interview> => {
        const { questions } = item;
        const id = `interview-${String(where.taskId)}-${where.callId}`;
        const title = questions.title ?? "Questions";
        let timer: ReturnType<typeof setTimeout> | undefined;
        let timedOut = false;

        if (deadline !== undefined) {
            timer = setTimeout(() => {
                timedOut = true;
                host.approvals.answer(id, { allow: false, by: "timeout" });
            }, Math.max(0, deadline - Date.now()));
        }

        try {
            await host.approvals.request(
                {
                    id,
                    conversationId: where.conversationId,
                    taskId: where.taskId,
                    callId: where.callId,
                    tool: "interview",
                    subject: title,
                    reason: questions.description ?? "",
                    form: { type: "interview", callId: where.callId, title, count: questions.questions.filter((question) => question.type !== "info").length },
                    createdAt: Date.now(),
                },
                context,
            );
        } finally {
            clearTimeout(timer);
        }

        return settle((items) => {
            const ended = items[where.callId]!;

            if (ended.status === "waiting") {
                ended.status = timedOut ? "timeout" : "cancelled";
                ended.at = Date.now();
            }

            return JSON.parse(JSON.stringify(ended)) as Interview;
        });
    };

    const finishedText = (callId: string, item: Interview, timeout: number | undefined) =>
        `Interview ${shortId(callId)} finished.\n\n${outcomeText(item, timeout)}`;

    /** An async interview: waits for the person in the background, then tells Pi, once. */
    const AsyncInterview = defineTask<AsyncInput, AsyncState, null>({
        name: TASK,
        version: 1,
        initial: () => ({ phase: "ask" }),
        phases: {
            ask: async (task, runtime, context) => {
                const { callId, timeout, deadline } = task.input;
                const item = (await runtime.snapshot(InterviewsDoc, runtime.conversationId, context))?.items[callId];

                if (item === undefined) {
                    return runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
                }

                // Answered while the app was away, or now; withdrawn by Pi (PP-702), which knows already: nothing to tell.
                const final =
                    item.status === "waiting"
                        ? await waitForPerson(
                              { conversationId: runtime.conversationId, taskId: runtime.taskId, callId },
                              item,
                              deadline,
                              async (ending) => {
                                  let ended: Interview | undefined;

                                  // The task's state stays as it is (undefined); the interview's is marked.
                                  await runtime.commit(async (tx) => {
                                      ended = ending((await tx.doc(InterviewsDoc, runtime.conversationId)).items);

                                      return undefined;
                                  }, context);

                                  return ended!;
                              },
                              context,
                          )
                        : item;

                if (final.status === "withdrawn") {
                    return runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
                }

                await runtime.commit(
                    () => ({ status: "running", checkpoint: { phase: "report", text: finishedText(callId, final, timeout), attempt: 0 } }),
                    context,
                );
            },
            report: async (task, runtime, context) => {
                const state = task.state.checkpoint as Extract<AsyncState, { phase: "report" }>;

                if (state.attempt >= MAX_SENDS) {
                    host.notice("warning", `Pi could not be told the answers of "${task.input.title}": ${MAX_SENDS} sends were withdrawn.`, runtime.conversationId);

                    return runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), context);
                }

                const sent = await deliver(
                    runtime,
                    state.text,
                    `interview:${String(runtime.taskId)}${state.attempt === 0 ? "" : `:${state.attempt}`}`,
                    host.delivery("interview"),
                    context,
                );

                await runtime.commit(
                    () =>
                        sent === "delivered"
                            ? { status: "terminal", outcome: { status: "completed", result: null } }
                            : { status: "running", checkpoint: { phase: "report", text: state.text, attempt: state.attempt + 1 } },
                    context,
                );
            },
        },
        abort: (_task, runtime, context) => runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }) as const, context),
    });

    const interview = defineTool({
        name: "interview",
        description: DESCRIPTION,
        parameters: obj({
            questions: str({ description: "Inline JSON with the questions, or a path to a JSON file" }),
            timeout: opt(num({ description: "Seconds before the form ends without the person; default: no limit" })),
            async: opt(bool({ description: "Return at once; the answers come later as a message starting \"Interview <id> finished.\"" })),
        }, { open: true }),
        // Waiting for a person: after a restart, it asks again, or takes the answer given meanwhile.
        replay: "safe",
        execute: async (args, api, context) => {
            const cwd = (await api.agent(context)).cwd ?? "";
            let source = args.questions.trim();

            if (!source.startsWith("{") && !source.startsWith("`")) {
                const read = await host.envOf(cwd).readTextFile(source, context);

                if (!read.ok) {
                    return reply(`Could not read the questions file ${source}: ${read.error.message}`, undefined, true);
                }

                source = read.value;
            }

            let questions: QuestionsFile;

            try {
                questions = validateQuestions(parseQuestions(source));
            } catch (error) {
                return reply(error instanceof Error ? error.message : String(error), undefined, true);
            }

            const callId = api.callId;
            // The draft starts with what Pi recommends, pre-selected, unless it is unsure.
            const prefill = prefillOf(questions);
            const timeout = args.timeout !== undefined && args.timeout > 0 ? args.timeout : undefined;

            if (args.async === true) {
                // Once per call: after a restart, the task made the first time goes on.
                await api.commit(async (tx) => {
                    const items = (await tx.doc(InterviewsDoc, api.conversationId)).items;

                    if (items[callId] === undefined) {
                        items[callId] = { questions, draft: prefill, status: "waiting", createdAt: Date.now() };
                        await tx.createTask(
                            AsyncInterview,
                            {
                                callId,
                                title: questions.title ?? "Questions",
                                ...(timeout === undefined ? {} : { timeout, deadline: Date.now() + timeout * 1000 }),
                            },
                            BACKGROUND,
                        );
                    }
                }, context);

                return reply(
                    `Interview ${shortId(callId)} is open in the app for the person to answer. Keep working, or end your turn: the answers come in a message starting "Interview ${shortId(callId)} finished."`,
                    { status: "async", id: shortId(callId), title: questions.title ?? "" },
                );
            }

            const start = await api.commit(async (tx) => {
                const items = (await tx.doc(InterviewsDoc, api.conversationId)).items;

                items[callId] ??= { questions, draft: prefill, status: "waiting", createdAt: Date.now() };

                return JSON.parse(JSON.stringify(items[callId])) as Interview;
            }, context);
            const ended = (item: Interview) =>
                reply(outcomeText(item, args.timeout), { status: item.status, title: item.questions.title ?? "" });

            if (start.status !== "waiting") {
                return ended(start);
            }

            return ended(
                await waitForPerson(
                    { conversationId: api.conversationId, taskId: api.taskId, callId },
                    start,
                    timeout === undefined ? undefined : Date.now() + timeout * 1000,
                    (ending) => api.commit(async (tx) => ending((await tx.doc(InterviewsDoc, api.conversationId)).items), context),
                    context,
                ),
            );
        },
    });

    // Pi takes back questions it asked with async: true and no longer needs (PP-702, Kurowire's withdraw): the form closes
    // in the app saying why, and the person's draft stays to read.
    const withdraw = defineTool({
        name: "interview_withdraw",
        description: "Withdraw an interview you opened with async: true that the person has not answered yet (its id from interview's answer), because you no longer need it: it closes in the app, saying why.",
        parameters: obj({
            id: str({ description: "The interview's id" }),
            reason: str({ description: "Why, for the person, in a sentence" }),
        }, { open: true }),
        replay: "safe",
        execute: async (args, api, context) => {
            const found = await api.commit(async (tx) => {
                const items = (await tx.doc(InterviewsDoc, api.conversationId)).items;
                const entry = Object.entries(items).find(([callId]) => shortId(callId) === args.id.trim());

                if (entry === undefined) {
                    return { error: `There is no interview ${args.id} in this session.` };
                }

                const [callId, item] = entry;

                if (item.status !== "waiting") {
                    return item.status === "withdrawn" ? { callId, already: true } : { error: `Interview ${args.id} ended already (${item.status}): there is nothing to withdraw.` };
                }

                item.status = "withdrawn";
                item.by = "pi";
                item.at = Date.now();
                item.reason = args.reason.trim().slice(0, 400);

                return { callId, title: item.questions.title ?? "Questions" };
            }, context);

            if ("error" in found) {
                return reply(found.error ?? "", undefined, true);
            }

            // Its card goes: the background task that waits for the person ends, telling nobody.
            for (const request of host.approvals.forConversation(api.conversationId)) {
                if (request.form?.type === "interview" && request.form.callId === found.callId) {
                    host.approvals.answer(request.id, { allow: false, by: "pi" });
                }
            }

            return reply(`Interview ${args.id} is withdrawn; the person sees why. Nothing in it is their decision.`);
        },
    });

    return defineExtension({
        name: "pocket-interview",
        tools: [interview, withdraw],
        tasks: [AsyncInterview],
        // A rule, not only the tool's description: the habit of asking in chat is stronger than a description.
        sections: [section("asking", () => ASKING)],
    });
}
