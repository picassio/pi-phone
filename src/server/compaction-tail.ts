/**
 * Compaction keeps the end of long tool results (PP-650, from pi-pocket 0.33.1 #524 by Tanner Middleton).
 *
 * Pi Durable's summarizer reads the compacted messages as text, and keeps only the first 2,000 characters of each tool
 * result: a long build log, test run or stack trace loses its end, where the failure usually is, and the summary then
 * says nothing about why the work stopped. This keeps a long result's start and its end instead, more of the end for a
 * result that is an error.
 *
 * pi-phone's difference from upstream: upstream replaces the whole summarizer request (its own serializer and prompt,
 * with citations and Total Recall). pi-phone keeps Pi Durable's request, its prompt and its lifecycle (range, retries,
 * usage, abort) as they are, and changes only the `<conversation>` block it reads: the same messages, serialized as
 * Pi Durable does, but for the long tool results. As upstream, the summarize call is found by its telemetry span
 * (`pi.durable.phase` of a `pi.compaction` task, phase `summarize`), not by its prompt's words, and the messages are
 * read again from the range Pi Durable pinned in the task's checkpoint (`tail`, `firstKept`).
 *
 * Pi Durable's request must be the one this rebuilds: the block is checked against the messages serialized Pi
 * Durable's way first, and a request that differs (a Pi Durable that serializes otherwise) fails with an error that says
 * so, rather than going out unchanged or half changed.
 *
 * With Total Recall on (PP-651, `compaction-citations.ts`), each message in the block carries its entry's id
 * (`[User e#42]`), the request asks for `[src: e#id]` on the points taken from them, and the answer keeps only the
 * citations of entries shown or carried from the earlier summary, that the session still sees as sources. With it off,
 * the earlier summary's citations leave the block and the answer cites nothing.
 */
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Conversation, ConversationId, EntryId, Harness, HarnessOptions, TaskId } from "@earendil-works/pi-durable";
import { citedIds, isSource, keepCitations, withoutCitations } from "./compaction-citations.ts";

type CompleteSimple = ModelRuntime["completeSimple"];
type Telemetry = NonNullable<HarnessOptions["telemetry"]>;
type Span = Parameters<Parameters<Telemetry["startSpan"]>[1]>[0];

/** Pi Durable's own limit for a tool result in the summarizer's input (`TOOL_RESULT_MAX_CHARS`). */
export const PI_TOOL_RESULT_CHARS = 2_000;

/** What a long tool result keeps here: its start and its end (upstream's first pass: 2,400, an error 3,000). */
export const TOOL_RESULT_CHARS = 2_400;
export const TOOL_ERROR_CHARS = 3_000;

/** The share of the room that goes to the end: half, two thirds for an error. */
const TAIL_SHARE = 0.5;
const ERROR_TAIL_SHARE = 0.67;

/** Keep the start and the end of `text` within `maxChars`, `tailShare` of it for the end. */
export function clipMiddle(text: string, maxChars: number, tailShare: number): string {
    if (text.length <= maxChars) {
        return text;
    }

    const tailLength = Math.max(1, Math.floor(maxChars * tailShare));
    const headLength = Math.max(1, maxChars - tailLength);
    const omitted = text.length - headLength - tailLength;

    return `${text.slice(0, headLength)}\n\n[... ${omitted} characters omitted ...]\n\n${text.slice(text.length - tailLength)}`;
}

/** A tool result's text as Pi Durable's summarizer reads it: its text blocks, one per line. */
function contentText(content: Message["content"]): string {
    if (typeof content === "string") {
        return content;
    }

    return content.flatMap((block) => (block.type === "text" && block.text !== undefined ? [block.text] : [])).join("\n");
}

/** Pi Durable's cut of a long tool result: its first 2,000 characters only. */
function piTruncate(text: string): string {
    return text.length <= PI_TOOL_RESULT_CHARS ? text : `${text.slice(0, PI_TOOL_RESULT_CHARS)}\n\n[... ${text.length - PI_TOOL_RESULT_CHARS} more characters truncated]`;
}

/** This module's cut: the start and the end, more of the end for an error. */
export function keepTail(text: string, isError: boolean): string {
    return isError ? clipMiddle(text, TOOL_ERROR_CHARS, ERROR_TAIL_SHARE) : clipMiddle(text, TOOL_RESULT_CHARS, TAIL_SHARE);
}

/**
 * Messages as text, as Pi Durable's `serializeConversation` writes them (users, assistants' text and tool calls, tool
 * results; no system messages, no thinking), with `result` deciding what of each tool result goes in. With `label`, a
 * message that has an entry id carries it: `[User e#42]`, `[Assistant e#43]`, `[Tool result e#44]` (PP-651); `user`
 * changes a person's message's text (an earlier summary's, without its citations).
 */
export function serializeConversation(
    messages: readonly Message[],
    result: (text: string, isError: boolean) => string,
    label: (message: Message) => number | undefined = () => undefined,
    user: (text: string) => string = (text) => text,
): string {
    const parts: string[] = [];
    const tag = (name: string, message: Message) => {
        const id = label(message);

        return id === undefined ? `[${name}]` : `[${name} e#${id}]`;
    };

    for (const message of messages) {
        if (message.role === "user") {
            const text = user(contentText(message.content));

            if (text.length > 0) {
                parts.push(`${tag("User", message)}: ${text}`);
            }
        } else if (message.role === "assistant") {
            const text = message.content.flatMap((content) => (content.type === "text" ? [content.text] : []));
            const calls = message.content.flatMap((content) =>
                content.type === "toolCall"
                    ? [
                          `${content.name}(${Object.entries(content.arguments)
                              .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
                              .join(", ")})`,
                      ]
                    : [],
            );

            if (text.length > 0) {
                parts.push(`${tag("Assistant", message)}: ${text.join("\n")}`);
            }

            if (calls.length > 0) {
                parts.push(`${tag("Assistant tool calls", message)}: ${calls.join("; ")}`);
            }
        } else if (message.role === "toolResult") {
            const text = contentText(message.content);

            if (text.length > 0) {
                parts.push(`${tag("Tool result", message)}: ${result(text, message.isError === true)}`);
            }
        }
    }

    return parts.join("\n\n");
}

/** Pi Durable's text for a tool call whose result never came (`MISSING_RESULT_TEXT`): short, so never cut. */
const missingResult = (call: { id: string; name: string }, timestamp: number): Message =>
    ({
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: [{ type: "text", text: "Tool result unavailable: history ends before this call completed." }],
        isError: true,
        timestamp,
    }) as Message;

/** Pi Durable's `orderToolResults`: each assistant's tool results right after it, in its calls' order. */
export function orderToolResults(messages: readonly Message[]): Message[] {
    const ordered: Message[] = [];

    for (let index = 0; index < messages.length; index++) {
        const message = messages[index]!;

        if (message.role === "toolResult") {
            continue;
        }

        ordered.push(message);

        if (message.role !== "assistant") {
            continue;
        }

        const calls = message.content.flatMap((content) => (content.type === "toolCall" ? [content] : []));

        if (calls.length === 0) {
            continue;
        }

        const results = new Map<string, number>();

        for (let next = index + 1; next < messages.length && messages[next]!.role !== "assistant"; next++) {
            const candidate = messages[next]!;

            if (candidate.role === "toolResult" && !results.has(candidate.toolCallId)) {
                results.set(candidate.toolCallId, next);
            }
        }

        for (const call of calls) {
            const at = results.get(call.id);

            ordered.push(at === undefined ? missingResult(call, message.timestamp) : messages[at]!);
        }
    }

    return ordered;
}

const OPEN = "<conversation>\n";
const CLOSE = "\n</conversation>\n\n";

/** How Pi Durable's summary entry starts (its `SUMMARY_PREFIX`): the earlier summary a compaction folds in. */
const EARLIER_SUMMARY = "The conversation history before this point was compacted into the following summary:";

/** What the summarizer is asked with Total Recall on (upstream's `CITATION_RULES`, #547). */
export const CITATION_RULES = `Source citations:
- Each message above is labeled with its entry's id, such as [User e#42], [Assistant e#43] or [Tool result e#44].
- Attach [src: e#<id>] or [src: e#<id1>, e#<id2>] only to points taken directly from those entries (requirements, decisions, exact values, paths, errors), not to every line.
- When you carry a point over from the earlier summary, keep its [src: e#...] on that point. Never cite the earlier summary itself, and never move ids to unrelated points.
- For a plan that changed or a claim corrected later, cite the entry that changed or corrected it too.
- Never invent or guess an id: a point without a labeled source has none.`;

/** How a compaction's request cites (PP-651): each source message's entry id, or none at all with Total Recall off. */
export type Citing = { readonly labels: ReadonlyMap<Message, number> } | { readonly strip: true };

/**
 * The summarizer's request text with the `<conversation>` block made from `messages` with their tool results' ends,
 * and with `citing`, their entry ids and the rules for citing them, or the earlier summary's citations taken out.
 * Throws when the block is not the one Pi Durable writes for these messages.
 */
export function withTails(request: string, messages: readonly Message[], citing?: Citing): string {
    const start = request.indexOf(OPEN);
    const end = request.indexOf(CLOSE, start + OPEN.length);

    if (start !== 0 || end < 0) {
        throw new Error("Compaction: Pi Durable's summary request has no <conversation> block at its start; pi-phone's compaction-tail.ts must follow its format");
    }

    const block = request.slice(OPEN.length, end);

    if (block !== serializeConversation(messages, piTruncate)) {
        throw new Error("Compaction: Pi Durable's summary request differs from its messages serialized Pi Durable's way; pi-phone's compaction-tail.ts must follow its serializer");
    }

    if (citing === undefined) {
        return `${OPEN}${serializeConversation(messages, keepTail)}${request.slice(end)}`;
    }

    if ("strip" in citing) {
        const user = (text: string) => (text.startsWith(EARLIER_SUMMARY) ? withoutCitations(text) : text);

        return `${OPEN}${serializeConversation(messages, keepTail, undefined, user)}${request.slice(end)}`;
    }

    return `${OPEN}${serializeConversation(messages, keepTail, (message) => citing.labels.get(message))}${request.slice(end)}\n\n${CITATION_RULES}`;
}

/** What `withTails` needs of the app. */
export type CompactionTailHost = {
    readonly harness: () => Harness;
    readonly conversation: (id: ConversationId) => Promise<Conversation>;
    /** Whether Total Recall is on: summaries cite their sources (PP-651). */
    readonly citing: () => boolean;
    /** Of the ids a summary cites in a conversation, those it may (`TotalRecall.sources`). */
    readonly sources: (id: ConversationId, ids: readonly number[]) => Promise<ReadonlySet<number>>;
};

/** The range a compaction summarizes: its messages in order, each source message's entry id, and its conversation. */
type Summarized = { messages: Message[]; labels: Map<Message, number>; earlier: string | undefined; conversationId: ConversationId };

/** A summary's text blocks through `change`, when the answer is a summary (a clean stop with no tool call). */
function summaryThrough(message: Awaited<ReturnType<CompleteSimple>>, change: (text: string) => Promise<string>): Promise<typeof message> | typeof message {
    if (message.stopReason !== "stop" || message.content.some((block) => block.type === "toolCall")) {
        return message;
    }

    return (async () => ({
        ...message,
        content: await Promise.all(message.content.map(async (block) => (block.type === "text" ? { ...block, text: await change(block.text) } : block))),
    }))();
}

type SummarizeCheckpoint = { readonly phase?: string; readonly tail?: number; readonly firstKept?: number };

const noopSpan: Span = {
    startSpan: async (_options, callback) => callback(noopSpan),
    addLink: () => {},
    addEvent: () => {},
    setAttributes: () => {},
    setStatus: () => {},
};

export class CompactionTail {
    readonly #host: CompactionTailHost;
    /** The summarize phases' spans, by the span Pi Durable passes on as the request's `telemetry`. */
    readonly #spans = new WeakMap<object, number>();

    /** For `Harness.open`: marks the summarize phase of a compaction, and nothing else. */
    readonly telemetry: Telemetry;

    constructor(host: CompactionTailHost) {
        this.#host = host;
        this.telemetry = {
            startSpan: async (options, callback) => {
                const attributes = options.attributes;
                const taskId = attributes?.["task.id"];

                if (
                    options.name === "pi.durable.phase" &&
                    attributes?.["task.name"] === "pi.compaction" &&
                    attributes.phase === "summarize" &&
                    typeof taskId === "number"
                ) {
                    const span: Span = { ...noopSpan, startSpan: async (_options, inner) => inner(noopSpan) };

                    this.#spans.set(span, taskId);

                    return callback(span);
                }

                return callback(noopSpan);
            },
        };
    }

    /** Wrap `models.completeSimple` in place: a compaction's summary request reads its tool results' ends. */
    install(models: { completeSimple: CompleteSimple }): void {
        const underlying = models.completeSimple.bind(models);

        models.completeSimple = async (model, context, options) => {
            const span = (options as { telemetry?: unknown } | undefined)?.telemetry;
            const taskId = typeof span === "object" && span !== null ? this.#spans.get(span) : undefined;

            if (taskId === undefined) {
                return underlying(model, context, options);
            }

            const summarized = await this.#summarized(taskId, options?.signal);
            const citing = this.#host.citing();
            const rewritten = context.messages.map((message): Message => {
                if (message.role !== "user" || typeof message.content === "string") {
                    return message;
                }

                return {
                    ...message,
                    content: message.content.map((block) =>
                        block.type === "text" ? { ...block, text: withTails(block.text, summarized.messages, citing ? { labels: summarized.labels } : { strip: true }) } : block,
                    ),
                };
            });
            const answer = await underlying(model, { ...context, messages: rewritten }, options);

            // What was shown, and what the earlier summary cites, that the session still sees as a source.
            return summaryThrough(answer, async (text) => {
                if (!citing) {
                    return withoutCitations(text);
                }

                const offered = new Set([...summarized.labels.values(), ...citedIds(summarized.earlier ?? "")]);
                const allowed = await this.#host.sources(summarized.conversationId, citedIds(text).filter((id) => offered.has(id)));

                return keepCitations(text, allowed).summary;
            });
        };
    }

    /** The messages Pi Durable summarizes: its checkpoint's range, read at its pinned `tail`. */
    async #summarized(taskId: number, signal: AbortSignal | undefined): Promise<Summarized> {
        const context = signal === undefined ? BACKGROUND_CONTEXT : withAbortSignal(signal, BACKGROUND_CONTEXT);
        const task = await this.#host.harness().getTask(taskId as unknown as TaskId, context);
        const checkpoint = task?.state.status === "running" ? (task.state.checkpoint as SummarizeCheckpoint | undefined) : undefined;

        if (task === undefined || task.kind !== "pi.compaction" || checkpoint?.phase !== "summarize" || checkpoint.tail === undefined || checkpoint.firstKept === undefined) {
            throw new Error(`Compaction: task ${taskId} is not a compaction summarizing a pinned range`);
        }

        const conversation = await this.#host.conversation(task.conversationId);
        const view = await conversation.context(context, { at: checkpoint.tail as EntryId });
        const cut = view.entries.findIndex((entry) => entry.id === checkpoint.firstKept);

        if (cut < 0) {
            throw new Error(`Compaction: entry ${checkpoint.firstKept} is not in conversation ${task.conversationId} at ${checkpoint.tail}`);
        }

        const labels = new Map<Message, number>();

        for (let index = 0; index < cut; index++) {
            if (isSource(view.entries[index])) {
                for (const message of view.contributions[index]!) {
                    labels.set(message as Message, Number(view.entries[index]!.id));
                }
            }
        }

        const at = view.head === undefined ? -1 : view.entries.findIndex((entry) => entry.id === view.head!.id);
        const head = at < 0 ? undefined : view.contributions[at];

        return {
            messages: orderToolResults(view.contributions.slice(0, cut).flat() as Message[]),
            labels,
            earlier: head === undefined ? undefined : head.map((message) => contentText((message as Message).content)).join("\n"),
            conversationId: task.conversationId,
        };
    }
}
