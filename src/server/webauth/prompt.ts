/**
 * A chat as one prompt for a site's web chat, which takes one message (PP-632): the system prompt, the turns, the tool
 * results, and how to call a tool. The model calls a tool by writing `<tool_call>{"name": …, "arguments": {…}}</tool_call>`
 * on a line of its own; `ToolCallReader` streams the text before the first one and reads the calls at the end. Best
 * effort: a call that cannot be read (not JSON, no end tag, a tool the request does not offer) is a `format` error that
 * says what was wrong, never text passed on as if it were an answer.
 */
import { type ChatMessage, type ChatPart, type ChatTool, WebAuthError } from "./types.ts";

export const CALL_OPEN = "<tool_call>";
export const CALL_CLOSE = "</tool_call>";

/** A message's text: its string, or its text parts. An image part is refused: these sites take text only here. */
export function textOf(content: ChatMessage["content"]): string {
    if (content === undefined || content === null) {
        return "";
    }

    if (typeof content === "string") {
        return content;
    }

    return content
        .map((part: ChatPart) => {
            if (part.type === "text" && typeof part.text === "string") {
                return part.text;
            }

            throw new WebAuthError("request", `A web account model takes text only; this request has a ${part.type} part.`);
        })
        .join("\n");
}

/** The tools, as the prompt names them: each one's name, first sentence and JSON schema. */
export function describeTools(tools: readonly ChatTool[]): string {
    if (tools.length === 0) {
        return "";
    }

    const lines = tools.map(({ function: tool }) => {
        const description = (tool.description ?? "").split(/(?<=\.)\s|\n/)[0]?.slice(0, 300) ?? "";

        return `- ${tool.name}: ${description}\n  arguments (JSON schema): ${JSON.stringify(tool.parameters ?? { type: "object", properties: {} })}`;
    });

    return [
        "## Calling tools",
        `To call a tool, write on a line of its own: ${CALL_OPEN}{"name": "<tool>", "arguments": {<its arguments as JSON>}}${CALL_CLOSE}`,
        "Write every call you need, one per line, then stop: their results come back in the next message as <tool_result> blocks.",
        "Write nothing after the calls. Only these tools exist:",
        ...lines,
    ].join("\n");
}

/** One prompt for the whole chat, the tools described with the system prompt. */
export function promptOf(messages: readonly ChatMessage[], tools: readonly ChatTool[]): string {
    const parts: string[] = [];
    const system = messages
        .filter((message) => message.role === "system" || message.role === "developer")
        .map((message) => textOf(message.content))
        .filter((text) => text.trim() !== "");
    const toolsText = describeTools(tools);

    if (system.length > 0 || toolsText !== "") {
        parts.push(`<system>\n${[...system, toolsText].filter((each) => each !== "").join("\n\n")}\n</system>`);
    }

    for (const message of messages) {
        switch (message.role) {
            case "system":
            case "developer":
                break;
            case "user":
                parts.push(`<user>\n${textOf(message.content)}\n</user>`);
                break;
            case "assistant": {
                const calls = (message.tool_calls ?? []).map((call) => `${CALL_OPEN}${JSON.stringify({ name: call.function.name, arguments: parseArguments(call.function.arguments) })}${CALL_CLOSE}`);
                const text = [textOf(message.content), ...calls].filter((each) => each.trim() !== "").join("\n");

                parts.push(`<assistant>\n${text}\n</assistant>`);
                break;
            }
            case "tool":
                parts.push(`<tool_result${message.tool_call_id === undefined ? "" : ` id="${message.tool_call_id}"`}${message.name === undefined ? "" : ` name="${message.name}"`}>\n${textOf(message.content)}\n</tool_result>`);
                break;
        }
    }

    // A single question with nothing around it goes as it is.
    const users = messages.filter((message) => message.role === "user");

    if (parts.length === 1 && users.length === 1 && messages.length === 1) {
        return textOf(users[0]!.content);
    }

    return parts.join("\n\n");
}

function parseArguments(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

/**
 * Reads a model's streamed text: `push` gives the text that may go out now (all of it until a tool call may start,
 * holding back an end that could still become `<tool_call>`), `end` the rest and the calls. Fenced code around the calls
 * (```) is dropped; text after the first call is not passed on.
 */
export class ToolCallReader {
    readonly #tools: ReadonlySet<string>;
    #text = "";
    #sent = 0;
    #calling = false;

    constructor(tools: readonly ChatTool[]) {
        this.#tools = new Set(tools.map((tool) => tool.function.name));
    }

    /** The whole text so far (a site that gives it whole each time): the part that may be sent now. */
    push(whole: string): string {
        this.#text = whole;

        if (this.#calling) {
            return "";
        }

        const at = whole.indexOf(CALL_OPEN, Math.max(0, this.#sent - CALL_OPEN.length));
        let end: number;

        if (at >= 0) {
            this.#calling = true;
            end = trimFence(whole, at);
        } else {
            // An end that could be the start of the tag waits.
            end = whole.length;

            for (let keep = Math.min(CALL_OPEN.length - 1, whole.length); keep > 0; keep--) {
                if (CALL_OPEN.startsWith(whole.slice(whole.length - keep))) {
                    end = whole.length - keep;
                    break;
                }
            }

            // Blank space at the end, and a fence (or its start) that may open a call, wait for what comes next.
            const held = /\s*(?:`{1,3}[a-z_]*\s*)?$/.exec(whole.slice(this.#sent, end));

            if (held !== null) {
                end = this.#sent + held.index;
            }
        }

        if (end <= this.#sent) {
            return "";
        }

        const out = whole.slice(this.#sent, end);

        this.#sent = end;

        return out;
    }

    /** At the end: the text not sent yet, and the calls. A call that cannot be read throws a `format` error. */
    end(): { text: string; calls: { name: string; arguments: Record<string, unknown> }[] } {
        const whole = this.#text;
        const first = whole.indexOf(CALL_OPEN);

        if (first < 0) {
            const text = whole.slice(this.#sent);

            this.#sent = whole.length;

            return { text, calls: [] };
        }

        const calls: { name: string; arguments: Record<string, unknown> }[] = [];
        let at = first;

        while (at >= 0) {
            const close = whole.indexOf(CALL_CLOSE, at);

            if (close < 0) {
                throw new WebAuthError("format", `The model began a tool call without ending it (no ${CALL_CLOSE}): ${snippet(whole.slice(at))}`);
            }

            const body = whole.slice(at + CALL_OPEN.length, close).trim();
            let parsed: unknown;

            try {
                parsed = JSON.parse(body);
            } catch {
                throw new WebAuthError("format", `The model wrote a tool call that is not JSON: ${snippet(body)}`);
            }

            if (parsed === null || typeof parsed !== "object" || typeof (parsed as { name?: unknown }).name !== "string") {
                throw new WebAuthError("format", `The model wrote a tool call without a name: ${snippet(body)}`);
            }

            const { name, arguments: given } = parsed as { name: string; arguments?: unknown };

            if (!this.#tools.has(name)) {
                throw new WebAuthError("format", `The model called a tool this request does not offer: ${name}.`);
            }

            if (given !== undefined && (given === null || typeof given !== "object" || Array.isArray(given))) {
                throw new WebAuthError("format", `The model gave ${name} arguments that are not a JSON object: ${snippet(body)}`);
            }

            calls.push({ name, arguments: (given ?? {}) as Record<string, unknown> });
            at = whole.indexOf(CALL_OPEN, close + CALL_CLOSE.length);
        }

        const text = this.#sent < first ? whole.slice(this.#sent, trimFence(whole, first)) : "";

        this.#sent = whole.length;

        return { text, calls };
    }
}

/** Where the text before a call ends: before a code fence that opens it, and the blank space before that. */
function trimFence(whole: string, at: number): number {
    const before = whole.slice(0, at);
    const fence = /(?:\n|^)```[a-z_]*\s*$/.exec(before);
    const end = fence === null ? at : fence.index;

    return whole.slice(0, end).trimEnd().length;
}

const snippet = (text: string): string => (text.length > 160 ? `${text.slice(0, 160)}…` : text);
