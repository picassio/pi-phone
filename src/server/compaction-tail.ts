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
 */
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import type { Message } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "@earendil-works/pi-coding-agent";
import type { Conversation, ConversationId, EntryId, Harness, HarnessOptions, TaskId } from "@earendil-works/pi-durable";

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
 * results; no system messages, no thinking), with `result` deciding what of each tool result goes in.
 */
export function serializeConversation(messages: readonly Message[], result: (text: string, isError: boolean) => string): string {
    const parts: string[] = [];

    for (const message of messages) {
        if (message.role === "user") {
            const text = contentText(message.content);

            if (text.length > 0) {
                parts.push(`[User]: ${text}`);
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
                parts.push(`[Assistant]: ${text.join("\n")}`);
            }

            if (calls.length > 0) {
                parts.push(`[Assistant tool calls]: ${calls.join("; ")}`);
            }
        } else if (message.role === "toolResult") {
            const text = contentText(message.content);

            if (text.length > 0) {
                parts.push(`[Tool result]: ${result(text, message.isError === true)}`);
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

/**
 * The summarizer's request text with the `<conversation>` block made from `messages` with their tool results' ends.
 * Throws when the block is not the one Pi Durable writes for these messages.
 */
export function withTails(request: string, messages: readonly Message[]): string {
    const start = request.indexOf(OPEN);
    const end = request.indexOf(CLOSE, start + OPEN.length);

    if (start !== 0 || end < 0) {
        throw new Error("Compaction: Pi Durable's summary request has no <conversation> block at its start; pi-phone's compaction-tail.ts must follow its format");
    }

    const block = request.slice(OPEN.length, end);

    if (block !== serializeConversation(messages, piTruncate)) {
        throw new Error("Compaction: Pi Durable's summary request differs from its messages serialized Pi Durable's way; pi-phone's compaction-tail.ts must follow its serializer");
    }

    return `${OPEN}${serializeConversation(messages, keepTail)}${request.slice(end)}`;
}

/** What `withTails` needs of the app. */
export type CompactionTailHost = {
    readonly harness: () => Harness;
    readonly conversation: (id: ConversationId) => Promise<Conversation>;
};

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

            const messages = await this.#summarized(taskId, options?.signal);
            const rewritten = context.messages.map((message): Message => {
                if (message.role !== "user" || typeof message.content === "string") {
                    return message;
                }

                return { ...message, content: message.content.map((block) => (block.type === "text" ? { ...block, text: withTails(block.text, messages) } : block)) };
            });

            return underlying(model, { ...context, messages: rewritten }, options);
        };
    }

    /** The messages Pi Durable summarizes: its checkpoint's range, read at its pinned `tail`. */
    async #summarized(taskId: number, signal: AbortSignal | undefined): Promise<Message[]> {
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

        return orderToolResults(view.contributions.slice(0, cut).flat() as Message[]);
    }
}
