/**
 * A provider's safety filter refusing a response (PP-658): Claude's `stop_reason: "refusal"` ("Cyber safeguards flagged
 * this message…"), and what other providers send for the same. pi-ai turns each into `stopReason: "error"` with the
 * provider's explanation as its text, which Pi Durable already leaves out of the next request. The turn that led to it
 * stayed in: the person's message, or the tool results since the last good answer. Anthropic's guidance ("Handle
 * streaming refusals", Reset context after refusal) is to remove or rewrite that turn; sent again, it is refused again,
 * so every later message of the session failed too, even when the filter was wrong.
 *
 * - `markRefusals` wraps `models.streamSimple`: a response that ended on a filter carries a diagnostic of its own
 *   (`REFUSAL_DIAGNOSTIC`) with the provider's stop reason, and for Claude the `stop_details` type and category, read off
 *   the response's stream. Known by the provider's code, never by its words.
 * - `leaveOutRefusedTurn` (the generation's `afterResponse` hook, before Pi Durable stores the refusal) appends one entry
 *   whose context edits put a short line in place of the refused turn: its first message from a person becomes
 *   `LEFT_OUT_MESSAGE`, its other messages from people go, and each tool result keeps its call with `LEFT_OUT_RESULT` as
 *   its text, so every call still has its result. Pi Durable derives every request from the context with its edits: the
 *   next generation, a compaction's summary, the cache keeper's warm (a copy of the newest request), a fork. The chat
 *   shows every entry as it was; the refusal's error card says what was left out.
 *
 * Which providers: those whose refusal pi-ai keeps as `rawStopReason` (`REFUSAL_REASONS`). Anthropic `refusal` and
 * `sensitive`; OpenAI Chat Completions `content_filter`; OpenAI Responses `incomplete` with `content_filter`; Gemini's
 * safety reasons; Bedrock's guardrail. An OpenAI Responses refusal given as text (`refusal` content) is an answer, not
 * an error, and stays as it is.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Api, AssistantMessage, AssistantMessageDiagnostic, AssistantMessageEventStream, FetchFunction, Message, Model, SimpleStreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import type { ContextEdit, ContextView, Conversation, ConversationId, Tx } from "@earendil-works/pi-durable";
import { REFUSAL_RESET_ENTRY, type RefusalResetData } from "./entry-format.ts";

/** The diagnostic a refused response carries. Stored with the message: never change it. */
export const REFUSAL_DIAGNOSTIC = "pocket.refusal";

/** In place of the refused turn's first message from a person. */
export const LEFT_OUT_MESSAGE = "[A message was left out here: the provider's safety filter refused the reply to it.]";
/** In place of each tool result of the refused turn. */
export const LEFT_OUT_RESULT = "[This tool result was left out: the provider's safety filter refused the reply to it.]";

/** Per pi-ai API, the raw stop reasons that mean a provider's filter stopped the response. */
export const REFUSAL_REASONS: Readonly<Record<string, readonly string[]>> = {
    "anthropic-messages": ["refusal", "sensitive"],
    "openai-completions": ["content_filter"],
    "openai-responses": ["incomplete.content_filter"],
    "azure-openai-responses": ["incomplete.content_filter"],
    "openai-codex-responses": ["incomplete.content_filter"],
    "google-generative-ai": ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT"],
    "google-vertex": ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "IMAGE_SAFETY", "IMAGE_PROHIBITED_CONTENT"],
    "bedrock-converse-stream": ["guardrail_intervened", "content_filtered"],
};

/** What the refusal diagnostic holds. */
export type Refusal = {
    provider: string;
    api: string;
    /** The provider's own stop reason, as pi-ai kept it. */
    reason: string;
    /** Claude's `stop_details.type`. */
    type?: string;
    /** Claude's `stop_details.category`: cyber, bio, … or null when it names none. */
    category?: string | null;
    /** How many entries of the refused turn were left out of the context: set once they are. */
    leftOut?: number;
};

type StreamSimple = (model: Model<Api>, context: TranscriptContext, options?: SimpleStreamOptions) => AssistantMessageEventStream;
type StopDetails = { type?: string; category?: string | null };

/** Whether pi-ai's `rawStopReason` on `api` means a filter refused the response. */
export function isRefusalReason(api: string, reason: string | undefined): boolean {
    return reason !== undefined && (REFUSAL_REASONS[api]?.includes(reason) ?? false);
}

/** The refusal a stored or streamed assistant message carries, if it was refused. */
export function refusalOf(message: unknown): Refusal | undefined {
    const { stopReason, diagnostics } = (message ?? {}) as { stopReason?: unknown; diagnostics?: unknown };

    if (stopReason !== "error" || !Array.isArray(diagnostics)) {
        return undefined;
    }

    const found = (diagnostics as AssistantMessageDiagnostic[]).find((each) => each?.type === REFUSAL_DIAGNOSTIC);

    return found?.details as Refusal | undefined;
}

/**
 * Wrap the runtime's `streamSimple` in place, so each refused response carries the refusal diagnostic. The mark is made
 * on the stream's result as it resolves: its reaction was registered first, so it runs before any consumer reads the
 * message (the generation awaits the result after the stream; a forwarding wrapper gets the event after it).
 */
export function markRefusals(models: { streamSimple: StreamSimple }): void {
    const underlying = models.streamSimple.bind(models);

    models.streamSimple = (model, context, options) => {
        let details: StopDetails | undefined;
        const watched = model.api === "anthropic-messages" ? { ...options, fetch: watchStopDetails(options?.fetch, (seen) => (details = seen)) } : options;
        const stream = underlying(model, context, watched);

        void stream.result().then((message) => mark(model, message, details));

        return stream;
    };
}

function mark(model: Model<Api>, message: AssistantMessage, details: StopDetails | undefined): void {
    if (message.stopReason !== "error" || !isRefusalReason(model.api, message.rawStopReason) || refusalOf(message) !== undefined) {
        return;
    }

    const refusal: Refusal = { provider: message.provider, api: model.api, reason: message.rawStopReason! };

    if (typeof details?.type === "string") {
        refusal.type = details.type;
    }

    if (details !== undefined && (typeof details.category === "string" || details.category === null)) {
        refusal.category = details.category;
    }

    message.diagnostics = [...(message.diagnostics ?? []), { type: REFUSAL_DIAGNOSTIC, timestamp: Date.now(), details: refusal }];
}

/**
 * A fetch that passes Claude's event stream through as it comes and tells `seen` the `stop_details` of its
 * `message_delta`: pi-ai keeps only its explanation, as the error's text.
 */
export function watchStopDetails(base: FetchFunction | undefined, seen: (details: StopDetails) => void): FetchFunction {
    return async (input, init) => {
        const response = await (base ?? globalThis.fetch)(input, init);

        if (response.body === null || !(response.headers.get("content-type") ?? "").includes("text/event-stream")) {
            return response;
        }

        const decoder = new TextDecoder();
        let rest = "";
        const scan = new TransformStream<Uint8Array, Uint8Array>({
            transform(chunk, controller) {
                controller.enqueue(chunk);
                rest += decoder.decode(chunk, { stream: true });

                const lines = rest.split("\n");

                rest = lines.pop() ?? "";

                for (const line of lines) {
                    if (line.startsWith("data:") && line.includes('"stop_details"')) {
                        const details = stopDetailsOf(line.slice("data:".length));

                        if (details !== undefined) {
                            seen(details);
                        }
                    }
                }
            },
        });

        return new Response(response.body.pipeThrough(scan), { status: response.status, statusText: response.statusText, headers: response.headers });
    };
}

function stopDetailsOf(json: string): StopDetails | undefined {
    try {
        const event = JSON.parse(json) as { type?: unknown; delta?: { stop_details?: unknown } };
        const details = event.type === "message_delta" ? event.delta?.stop_details : undefined;

        return details !== null && typeof details === "object" ? (details as StopDetails) : undefined;
    } catch {
        // Not one event's JSON: the transport reads the stream and reports a broken one itself.
        return undefined;
    }
}

/**
 * The context edits that leave the refused turn out of `view`, the context the refused request was made from: the
 * entries after the newest one that gives the model a good answer (the head marker's own summary stays). Entries
 * already as they would be (left out at an earlier refusal) get none.
 */
export function refusedTurnEdits(view: ContextView): ContextEdit[] {
    const first = view.head === undefined ? 0 : 1;
    let start = view.entries.length;

    while (start > first && !view.contributions[start - 1]!.some((message) => message.role === "assistant")) {
        start--;
    }

    const edits: ContextEdit[] = [];
    let placed = false;

    for (let index = start; index < view.entries.length; index++) {
        const before = view.contributions[index]!;
        const after: Message[] = [];

        for (const message of before) {
            if (message.role === "toolResult") {
                after.push({
                    role: "toolResult",
                    toolCallId: message.toolCallId,
                    toolName: message.toolName,
                    content: [{ type: "text", text: LEFT_OUT_RESULT }],
                    isError: message.isError,
                    timestamp: message.timestamp,
                });
            } else if (message.role === "user") {
                if (!placed) {
                    after.push({ role: "user", content: [{ type: "text", text: LEFT_OUT_MESSAGE }], timestamp: message.timestamp });
                    placed = true;
                }
            } else {
                after.push(message);
            }
        }

        if (JSON.stringify(after) !== JSON.stringify(before)) {
            const target = view.entries[index]!.id;

            edits.push(after.length === 0 ? { target, action: "omit" } : { target, action: "replace", messages: after });
        }
    }

    return edits;
}

/** What leaving a refused turn out needs of the app. */
export interface RefusalResetApp {
    conversation(id: ConversationId, context: Context): Promise<Conversation | undefined>;
    commit<T>(run: (tx: Tx) => Promise<T>, context: Context): Promise<T>;
}

/**
 * When `message` is a refusal, leave the turn that led to it out of the conversation's context, in one entry of edits,
 * and note on its refusal how many entries that left out (`leftOut`, which its error card shows). Called from the
 * generation's `afterResponse` hook: Pi Durable stores `message` after it, and a run that starts in that commit (a
 * message queued meanwhile) already reads the context without the turn.
 */
export async function leaveOutRefusedTurn(app: RefusalResetApp, id: ConversationId, message: AssistantMessage, context: Context): Promise<void> {
    const refusal = refusalOf(message);

    if (refusal === undefined) {
        return;
    }

    const conversation = await app.conversation(id, context);

    if (conversation === undefined) {
        throw new Error(`Conversation ${String(id)} does not exist`);
    }

    const edits = refusedTurnEdits(await conversation.context(context));

    refusal.leftOut = edits.length;

    if (edits.length === 0) {
        return;
    }

    const data: RefusalResetData = {
        provider: refusal.provider,
        reason: refusal.reason,
        ...(refusal.category === undefined ? {} : { category: refusal.category }),
        entries: edits.map((edit) => edit.target as unknown as number),
    };

    await app.commit(async (tx) => {
        await tx.appendEntry(id, { kind: REFUSAL_RESET_ENTRY, data, edits });
    }, context);
}
