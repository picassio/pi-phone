/**
 * What browsers get: compact, display-ready JSON derived from the committed conversation view. Big strings (file
 * contents in tool arguments, long tool output) are clipped; a client asks for the full entry when the user expands it.
 */
import { estimateMessageTokens } from "@earendil-works/pi-ai/utils/estimate";
import type { EntryRecord, LiveState, UsageState } from "@earendil-works/pi-durable";
import {
    COMMAND_ENTRY,
    type CommandData,
    FILE_BLOCK,
    WIKI_BLOCK,
    FROM_PI_ENTRY,
    FROM_PREFIX,
    type FromPiData,
    NOTE_ENTRY,
    REFUSAL_RESET_ENTRY,
    TURN_NOTE_ENTRY,
    type TurnNoteData,
    SHELL_ENTRY,
    type ShellData,
    splitAttachments,
    VOICE_ENTRY,
    type VoiceData,
} from "./entry-format.ts";
import type { WaitView } from "./limit-gate.ts";
import { isMediaPart, isPicturePart } from "./media-store.ts";
import { refusalOf } from "./refusals.ts";
import type { StreamTiming } from "./timing.ts";

/** Shortest first-to-last-token window, in ms, that reads as a genuine stream rather than one buffered flush. */
const MIN_STREAM_WINDOW_MS = 250;

export type ClientBlock =
    | { type: "text"; text: string }
    | { type: "thinking"; text: string; redacted?: boolean }
    | {
          type: "toolCall";
          id: string;
          name: string;
          args: Record<string, unknown>;
          clipped?: Record<string, number>;
      };

/** `at`: when the message was made, by the server's clock (milliseconds), where the message says. */
export type ClientEntry =
    | {
          id: number;
          kind: "user";
          text: string;
          images: number;
          /** Each image's machine, for one kept on a machine (PP-587): the transcript says where when it cannot load. */
          imageMachines?: string[];
          from?: string;
          files?: string[];
          /** The wiki's pages that came with the message (PP-276): their paths. */
          wiki?: string[];
          at?: number;
      }
    | {
          id: number;
          kind: "assistant";
          blocks: ClientBlock[];
          stopReason?: string;
          error?: string;
          /** A provider's filter refused it (PP-658): its category, and whether the turn was left out of the context. */
          refusal?: { category?: string; leftOut: boolean };
          model?: string;
          provider?: string;
          at?: number;
      }
    | {
          id: number;
          kind: "toolResult";
          callId: string;
          name: string;
          text: string;
          isError: boolean;
          at?: number;
          details?: unknown;
          clipped?: number;
          /** Image parts in the result; browsers load them from `/api/c/:id/image/:entry/:index`. */
          images?: number;
          imageMachines?: string[];
      }
    | { id: number; kind: "compaction"; summary: string }
    | { id: number; kind: "reset"; text?: string }
    | ({ id: number; kind: "shell"; truncated?: number } & ShellData)
    | ({ id: number; kind: "command"; truncated?: number } & CommandData)
    | { id: number; kind: "note"; text: string; name: string }
    | { id: number; kind: "turnNote"; text: string; source: string }
    | { id: number; kind: "voice"; turns: { speaker: "you" | "voice"; text: string }[]; chat: boolean; live: string }
    | { id: number; kind: "fromPi"; title: string; file: string }
    | { id: number; kind: "other"; entryKind: string };

export type ClientToolSlot = {
    callId: string;
    taskId?: number;
    name: string;
    /** `waiting` and `sleeping`: a call that parked (Pi Durable 1.6); tabs show it as running. */
    status: "pending" | "running" | "waiting" | "sleeping" | "done";
    output?: string;
    details?: unknown;
};

/** A run waiting for a provider's limit to clear (`limit-gate.ts`), as a tab shows it. Times are the server's clock. */
export type ClientLimit = {
    provider: string;
    /** The provider's name as the model menu has it (an account's with its name: "Anthropic · Work"). */
    providerName: string;
    modelId?: string;
    /** `account`: every model of the provider waits. `model`: this one does. */
    scope: "account" | "model";
    /** `reset`: until a time the provider (or its usage bars) gave. `backoff`: no time is known, so it tries at intervals. */
    kind: "reset" | "backoff";
    /** The plan window that is full: "5-hour", "Weekly". */
    window?: string;
    /** An overload rather than a rate limit, for the words (`model` scope with no time). */
    overloaded?: true;
    /** When the next request goes out. */
    until: number;
    /** The reset the provider gave, when it gave one. */
    resetAt?: number;
    tries: number;
    /** The request that finds out is out now. */
    probing: boolean;
};

/** A run whose request waits to try again after its own server error (PP-583): whose, when (the server's clock), which try. */
export type ClientRetry = { provider: string; providerName: string; until: number; tries: number };

/**
 * The account card (PP-135): the waiting conversation's account hit a plan window's limit, and another account of the
 * same provider has room by its usage bars. Shown in its session, a subagent's too; Wait or Move answers it.
 */
export type LimitOffer = {
    /** The waiting conversation: the session's own, or one of its subagents'. */
    conversationId: number;
    subagent?: string;
    provider: string;
    providerName: string;
    window?: string;
    resetAt: number;
    until: number;
    modelId: string;
    /**
     * Every account it may move to, the person's own first and then the team server's (`team`: marked, as it spends the
     * team's subscription), each the emptiest first: by provider id, with how much of the window that ran out it used.
     */
    accounts: { to: string; name: string; team?: true; used: number; window: string }[];
};

export type ClientLive = {
    busy: boolean;
    limit?: ClientLimit;
    /** Its request waits to try again after its own server error (`limit-gate.ts` `#retryRequest`, PP-583). */
    retrying?: ClientRetry;
    generation?: {
        attempt: number;
        message?: { blocks: ClientBlock[] };
        retry?: { at: number; error: string };
    };
    tools?: ClientToolSlot[];
    compactions?: {
        reason: string;
        blocking: boolean;
        attempt: number;
        retry?: { at: number; error: string };
    }[];
};

const ARG_LIMIT = 1500;
const OUTPUT_LIMIT = 8000;
const LIVE_OUTPUT_LIMIT = 4000;

type ContentPart = {
    type: string;
    text?: string;
    thinking?: string;
    redacted?: boolean;
    data?: string;
};

function textOfContent(content: unknown): string {
    if (typeof content === "string") {
        return content;
    }

    if (!Array.isArray(content)) {
        return "";
    }

    return (content as ContentPart[])
        .flatMap((part) =>
            part.type === "text" && typeof part.text === "string" && !isMediaPart(part) ? [part.text] : [],
        )
        .join("\n");
}

/** Image parts, and pictures kept as files in their place (PP-587): the image route loads both, in this order. */
function countImages(content: unknown): number {
    return Array.isArray(content) ? (content as ContentPart[]).filter(isPicturePart).length : 0;
}

/** Each picture's machine ("" for one on the phone), when one of them is kept on a machine. */
function imageMachines(content: unknown): { imageMachines?: string[] } {
    const pictures = Array.isArray(content) ? (content as ContentPart[]).filter(isPicturePart) : [];
    const names = pictures.map((part) => (isMediaPart(part) && part.pocketMedia.store === "machine" ? (part.pocketMedia.machineName ?? "a machine") : ""));

    return names.some((name) => name !== "") ? { imageMachines: names } : {};
}

function clip(text: string, limit: number): { text: string; clipped?: number } {
    if (text.length <= limit) {
        return { text };
    }

    const half = Math.floor(limit / 2);

    return {
        text: `${text.slice(0, half)}\n\n… ${text.length - limit} characters not shown …\n\n${text.slice(-half)}`,
        clipped: text.length,
    };
}

function tail(text: string, limit: number): string {
    return text.length <= limit ? text : `…${text.slice(-limit)}`;
}

function projectArgs(
    args: unknown,
    full: boolean,
): { args: Record<string, unknown>; clipped?: Record<string, number> } {
    if (typeof args !== "object" || args === null || Array.isArray(args)) {
        return { args: {} };
    }

    const out: Record<string, unknown> = {};
    const clipped: Record<string, number> = {};

    for (const [key, value] of Object.entries(args)) {
        if (!full && typeof value === "string" && value.length > ARG_LIMIT) {
            out[key] = value.slice(0, ARG_LIMIT);
            clipped[key] = value.length;
        } else if (!full && Array.isArray(value) && JSON.stringify(value).length > ARG_LIMIT * 2) {
            // edits: keep the shape but clip each string
            out[key] = value.map((item) =>
                typeof item === "object" && item !== null
                    ? Object.fromEntries(
                          Object.entries(item).map(([k, v]) => [
                              k,
                              typeof v === "string" && v.length > 300 ? `${v.slice(0, 300)}…` : v,
                          ]),
                      )
                    : item,
            );
            clipped[key] = JSON.stringify(value).length;
        } else {
            out[key] = value;
        }
    }

    return Object.keys(clipped).length === 0 ? { args: out } : { args: out, clipped };
}

function projectBlocks(content: unknown, full = false): ClientBlock[] {
    if (!Array.isArray(content)) {
        return [];
    }

    const blocks: ClientBlock[] = [];

    for (const part of content as (ContentPart & {
        id?: string;
        name?: string;
        arguments?: unknown;
    })[]) {
        if (part.type === "text" && typeof part.text === "string") {
            if (part.text !== "") {
                blocks.push({ type: "text", text: part.text });
            }
        } else if (part.type === "thinking") {
            const text = part.thinking ?? "";

            if (text.trim() !== "" || part.redacted) {
                blocks.push({
                    type: "thinking",
                    text,
                    ...(part.redacted ? { redacted: true } : {}),
                });
            }
        } else if (part.type === "toolCall") {
            blocks.push({
                type: "toolCall",
                id: part.id ?? "",
                name: part.name ?? "?",
                ...projectArgs(part.arguments, full),
            });
        }
    }

    return blocks;
}

function projectDetails(details: unknown, full: boolean): unknown {
    if (details === undefined || details === null) {
        return undefined;
    }

    if (typeof details !== "object") {
        return details;
    }

    const record = details as Record<string, unknown>;

    if (typeof record.diff === "string") {
        const { patch: _patch, ...rest } = record;

        return full ? rest : { ...rest, diff: clip(record.diff, 20000).text };
    }

    const json = JSON.stringify(details);

    if (full || json.length < 4000) {
        return details;
    }

    // A long codemode script keeps its list of calls, without their errors: the transcript shows it, and the Changes
    // sheet finds the script's writes in it.
    if (Array.isArray(record.calls)) {
        return {
            calls: (record.calls as Record<string, unknown>[]).map(({ name, status, path }) => ({
                name,
                status,
                ...(typeof path === "string" ? { path } : {}),
            })),
        };
    }

    return undefined;
}

/** When a message was made, as `{ at }`, or nothing when it does not say. */
function madeAt(message: Record<string, unknown> | undefined): { at?: number } {
    const at = message?.timestamp;

    return typeof at === "number" && Number.isFinite(at) && at > 0 ? { at } : {};
}

/** One entry for the browser, or undefined for bookkeeping entries the UI does not show. */
export function projectEntry(entry: EntryRecord, full = false): ClientEntry | undefined {
    const message = entry.model?.[0] as Record<string, unknown> | undefined;
    const id = entry.id as unknown as number;

    switch (entry.kind) {
        case "pi.user": {
            const content = message?.content;
            const images = countImages(content);
            // Files sent along (parts after the message's own text) show by name: their contents would only weigh down
            // every browser's view.
            const parts = Array.isArray(content) ? (content as ContentPart[]) : undefined;
            const isFile = (part: ContentPart, index: number) =>
                index > 0 &&
                part.type === "text" &&
                typeof part.text === "string" &&
                part.text.startsWith(FILE_BLOCK);
            const files = (parts ?? [])
                .filter(isFile)
                .map((part) => String(part.text).slice(FILE_BLOCK.length).split('"', 1)[0]!);
            // The wiki's pages that came with it (PP-276): the app's, shown by name.
            const isWiki = (part: ContentPart, index: number) =>
                index > 0 && part.type === "text" && typeof part.text === "string" && part.text.startsWith(WIKI_BLOCK);
            const wiki = (parts ?? [])
                .filter(isWiki)
                .flatMap((part) => String(part.text).slice(WIKI_BLOCK.length).split('"', 1)[0]!.split(" "))
                .filter((path) => path !== "");
            const text = textOfContent(
                parts === undefined ? content : parts.filter((part, index) => !isFile(part, index) && !isWiki(part, index)),
            );
            const named = { ...(files.length === 0 ? {} : { files }), ...(wiki.length === 0 ? {} : { wiki }) };
            const prefixed = FROM_PREFIX.exec(text);

            return prefixed === null
                ? { id, kind: "user", text, images, ...imageMachines(content), ...named, ...madeAt(message) }
                : {
                      id,
                      kind: "user",
                      text: text.slice(prefixed[0].length),
                      images,
                      ...imageMachines(content),
                      from: prefixed[1]!,
                      ...named,
                      ...madeAt(message),
                  };
        }

        case "pi.assistant": {
            const blocks = projectBlocks(message?.content, full);
            const stopReason =
                typeof message?.stopReason === "string" ? message.stopReason : undefined;
            const error =
                typeof message?.errorMessage === "string" ? message.errorMessage : undefined;
            const refused = refusalOf(message);
            const refusal =
                refused === undefined
                    ? undefined
                    : { ...(typeof refused.category === "string" ? { category: refused.category } : {}), leftOut: (refused.leftOut ?? 0) > 0 };

            return {
                id,
                kind: "assistant",
                blocks,
                ...(stopReason === undefined ? {} : { stopReason }),
                ...(error === undefined ? {} : { error }),
                ...(refusal === undefined ? {} : { refusal }),
                ...(typeof message?.model === "string" ? { model: message.model } : {}),
                ...(typeof message?.provider === "string" ? { provider: message.provider } : {}),
                ...madeAt(message),
            };
        }

        case "pi.tool-result": {
            const { text, clipped } = full
                ? { text: textOfContent(message?.content), clipped: undefined }
                : clip(textOfContent(message?.content), OUTPUT_LIMIT);
            const details = projectDetails(message?.details, full);
            const images = countImages(message?.content);

            return {
                id,
                kind: "toolResult",
                callId: String(message?.toolCallId ?? ""),
                name: String(message?.toolName ?? "?"),
                text,
                isError: message?.isError === true,
                ...(details === undefined ? {} : { details }),
                ...(clipped === undefined ? {} : { clipped }),
                ...(images === 0 ? {} : { images, ...imageMachines(message?.content) }),
                ...madeAt(message),
            };
        }

        case "pi.compaction":
            return { id, kind: "compaction", summary: textOfContent(message?.content) };

        case "pi.reset": {
            const text = textOfContent(message?.content);

            return text === "" ? { id, kind: "reset" } : { id, kind: "reset", text };
        }

        case "pi.system":
        case REFUSAL_RESET_ENTRY:
            return undefined;

        case FROM_PI_ENTRY: {
            const data = entry.data as Partial<FromPiData> | undefined;

            // The file's name only: its folder is in the owner's home, which others need not see.
            return {
                id,
                kind: "fromPi",
                title: String(data?.title ?? ""),
                file: String(data?.file ?? "")
                    .split("/")
                    .pop()!,
            };
        }

        case NOTE_ENTRY: {
            const data = entry.data as { text?: unknown; name?: unknown } | undefined;

            return {
                id,
                kind: "note",
                text: String(data?.text ?? ""),
                name: String(data?.name ?? "Someone"),
            };
        }

        case TURN_NOTE_ENTRY: {
            const data = entry.data as Partial<TurnNoteData> | undefined;

            return { id, kind: "turnNote", text: String(data?.text ?? ""), source: String(data?.source ?? "") };
        }

        case VOICE_ENTRY: {
            const data = entry.data as Partial<VoiceData> | undefined;

            return {
                id,
                kind: "voice",
                turns: (Array.isArray(data?.turns) ? data.turns : [])
                    .filter((turn) => (turn.speaker === "you" || turn.speaker === "voice") && typeof turn.text === "string")
                    .map((turn) => ({ speaker: turn.speaker, text: turn.text })),
                chat: data?.chat === true,
                live: String(data?.live ?? ""),
            };
        }

        case COMMAND_ENTRY: {
            const data = entry.data as CommandData;
            const { text, clipped } = full
                ? { text: data.output, clipped: undefined }
                : clip(data.output, OUTPUT_LIMIT);

            return {
                id,
                kind: "command",
                ...data,
                output: text,
                ...(clipped === undefined ? {} : { truncated: clipped }),
            };
        }

        case SHELL_ENTRY: {
            const data = entry.data as ShellData;
            const { text, clipped } = full
                ? { text: data.output, clipped: undefined }
                : clip(data.output, OUTPUT_LIMIT);

            return {
                id,
                kind: "shell",
                ...data,
                output: text,
                ...(clipped === undefined ? {} : { truncated: clipped }),
            };
        }

        default:
            return { id, kind: "other", entryKind: entry.kind };
    }
}

export function projectLive(live: LiveState | undefined): ClientLive {
    if (live === undefined) {
        return { busy: false };
    }

    const out: ClientLive = { busy: live.run !== undefined };

    if (live.generation !== undefined) {
        const message = live.generation.message as { content?: unknown } | undefined;

        out.generation = {
            attempt: live.generation.attempt,
            ...(message === undefined
                ? {}
                : { message: { blocks: projectBlocks(message.content) } }),
            ...(live.generation.retry === undefined ? {} : { retry: live.generation.retry }),
        };
    }

    if (live.tools !== undefined) {
        out.tools = live.tools.map((slot) => ({
            callId: slot.callId,
            name: slot.name,
            status: slot.status,
            ...(slot.taskId === undefined ? {} : { taskId: slot.taskId as unknown as number }),
            ...(slot.output === undefined ? {} : { output: tail(slot.output, LIVE_OUTPUT_LIMIT) }),
            ...(slot.details === undefined ? {} : { details: projectDetails(slot.details, false) }),
        }));
    }

    if (live.compactions !== undefined) {
        out.compactions = live.compactions.map((compaction) => ({
            // Pi Durable 1.5 names what started it `trigger`; tabs still get it as `reason`.
            reason: compaction.trigger,
            blocking: compaction.blocking,
            attempt: compaction.attempt,
            ...(compaction.retry === undefined ? {} : { retry: compaction.retry }),
        }));
    }

    return out;
}

/**
 * The live message for a tab of protocol 3 as what changed: the tab keeps its first `keep` blocks and puts `blocks`
 * after them. A first block with `from` is not a whole block: it adds its text to the tab's block `keep`, which has
 * `from` characters. A stream grows its newest block, so each update carries only the new characters, where the whole
 * message every 90 ms made a long answer cost its length squared. `web/live.js` puts it together.
 */
export type LiveMessageDelta = {
    keep: number;
    blocks: (ClientBlock | { type: "text" | "thinking"; from: number; text: string })[];
};

/** The live run as a tab that takes protocol 3 gets it: the message whole, or what changed. */
export type ClientLiveUpdate = Omit<ClientLive, "generation"> & {
    generation?: Omit<NonNullable<ClientLive["generation"]>, "message"> & {
        message?: { blocks: ClientBlock[] } | LiveMessageDelta;
    };
};

/** What changed from the blocks a tab has, `sent`, to `blocks`. */
export function liveMessageDelta(sent: ClientBlock[], blocks: ClientBlock[]): LiveMessageDelta {
    let keep = 0;

    while (keep < sent.length && keep < blocks.length && sameBlock(sent[keep]!, blocks[keep]!)) {
        keep++;
    }

    const before = sent[keep];
    const now = blocks[keep];

    if (
        before !== undefined &&
        now !== undefined &&
        now.type !== "toolCall" &&
        before.type === now.type &&
        (before.type !== "thinking" || before.redacted === (now as typeof before).redacted) &&
        now.text.startsWith(before.text)
    ) {
        return {
            keep,
            blocks: [
                {
                    type: now.type,
                    from: before.text.length,
                    text: now.text.slice(before.text.length),
                },
                ...blocks.slice(keep + 1),
            ],
        };
    }

    return { keep, blocks: blocks.slice(keep) };
}

function sameBlock(a: ClientBlock, b: ClientBlock): boolean {
    if (a.type === "toolCall" || b.type === "toolCall") {
        return JSON.stringify(a) === JSON.stringify(b);
    }

    return (
        a.type === b.type &&
        a.text === b.text &&
        (a.type !== "thinking" || a.redacted === (b as typeof a).redacted)
    );
}

export type ClientStats = {
    cost: number;
    /** Share of prompt tokens served from the provider's cache, 0..1; undefined before the first response. */
    cacheRate?: number;
    /** Tokens of the newest response's prompt plus answer: roughly what the context holds. */
    contextTokens?: number;
    /** Output tokens per second of the newest response's stream, after its first token. */
    tokensPerSec?: number;
    /** Time to first token of the newest response, in milliseconds. */
    ttftMs?: number;
    /**
     * `contextTokens` is an estimate: no response came since the context was compacted or started fresh, so it is what
     * the summary and the messages kept come to, without the prompt.
     */
    contextEstimated?: boolean;
};

type UsageNumbers = {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
    cost?: { total?: number };
};

/** What a conversation's model responses and tools cost, in dollars, from its `pi.usage`. */
export function usageCost(usage: UsageState | undefined): number {
    let cost = 0;

    for (const bucket of [usage?.models ?? {}, usage?.tools ?? {}]) {
        for (const value of Object.values(bucket) as UsageNumbers[]) {
            cost += value.cost?.total ?? 0;
        }
    }

    return cost;
}

/** What a conversation spent on the team server's accounts (PP-73): models of providers `<provider>~team-<slug>`. */
export function teamUsageCost(usage: UsageState | undefined): number {
    let cost = 0;

    for (const [key, value] of Object.entries(usage?.models ?? {}) as [string, UsageNumbers][]) {
        if (/^[^/]+~team-[^/]+\//.test(key)) {
            cost += value.cost?.total ?? 0;
        }
    }

    return cost;
}

export function projectStats(
    usage: UsageState | undefined,
    entries: readonly EntryRecord[],
): ClientStats {
    const cost = usageCost(usage);
    let input = 0;
    let cacheRead = 0;
    let cacheWrite = 0;

    for (const value of Object.values(usage?.models ?? {}) as UsageNumbers[]) {
        input += value.input ?? 0;
        cacheRead += value.cacheRead ?? 0;
        cacheWrite += value.cacheWrite ?? 0;
    }

    const prompt = input + cacheRead + cacheWrite;
    let contextTokens: number | undefined;
    let tokensPerSec: number | undefined;
    let ttftMs: number | undefined;
    let contextEstimated = false;
    // The newest compaction or fresh start: a response before it measured a context that is gone. By id, not place: a
    // conversation's view puts its head marker first, before the messages it keeps.
    let boundary: EntryRecord | undefined;

    for (const entry of entries) {
        if (
            (entry.kind === "pi.compaction" || entry.kind === "pi.reset") &&
            entry.id > (boundary?.id ?? Number.NEGATIVE_INFINITY)
        ) {
            boundary = entry;
        }
    }

    for (let index = entries.length - 1; index >= 0; index--) {
        const entry = entries[index]!;

        if (
            entry.kind !== "pi.assistant" ||
            entry.id < (boundary?.id ?? Number.NEGATIVE_INFINITY)
        ) {
            continue;
        }

        const message = entry.model?.[0] as
            { usage?: UsageNumbers; stopReason?: string; pocketTiming?: StreamTiming } | undefined;
        const used = message?.usage;

        if (
            used === undefined ||
            message?.stopReason === "error" ||
            message?.stopReason === "aborted"
        ) {
            continue;
        }

        const total =
            (used.input ?? 0) + (used.output ?? 0) + (used.cacheRead ?? 0) + (used.cacheWrite ?? 0);

        if (total > 0) {
            contextTokens = total;

            // The speed and the time to first token are this response's alone, the one the context reads: a response
            // without a stamp, or delivered in one buffered flush, shows no speed rather than an older one's.
            const timing = message?.pocketTiming;

            if (timing?.firstTokenAt !== undefined) {
                ttftMs = Math.max(0, timing.firstTokenAt - timing.startedAt);

                const windowMs = timing.endedAt - timing.firstTokenAt;

                if (windowMs >= MIN_STREAM_WINDOW_MS && (used.output ?? 0) > 0) {
                    tokensPerSec = (used.output ?? 0) / (windowMs / 1000);
                }
            }

            break;
        }
    }

    // Nothing measured since: what the summary and the messages kept after it come to, until an answer measures it.
    if (contextTokens === undefined && boundary !== undefined) {
        const head = boundary.head ?? boundary.id;

        let estimate = 0;

        try {
            for (const kept of entries) {
                if (kept.id >= head) {
                    for (const message of kept.model ?? []) {
                        estimate += estimateMessageTokens(message);
                    }
                }
            }

            contextTokens = estimate;
            contextEstimated = true;
        } catch {
            // A message the estimate cannot read: no figure, rather than no view.
        }
    }

    return {
        cost,
        ...(prompt > 0 ? { cacheRate: cacheRead / prompt } : {}),
        ...(contextTokens === undefined ? {} : { contextTokens }),
        ...(tokensPerSec === undefined ? {} : { tokensPerSec }),
        ...(ttftMs === undefined ? {} : { ttftMs }),
        ...(contextEstimated ? { contextEstimated } : {}),
    };
}

/** Markdown as plain text, for snippets in quotes, pins, and notifications: no emphasis, code ticks, or markers. */
export function plainText(markdown: string): string {
    return markdown
        .replace(/```[^\n]*\n?([\s\S]*?)```/g, "$1")
        .replace(/`([^`]*)`/g, "$1")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
        .replace(/(\*\*|__)(.+?)\1/g, "$2")
        .replace(/(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=[\s).,!?:;]|$)/gm, "$1$2")
        .replace(/^[ \t]{0,3}(#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+\.[ \t]+)/gm, "");
}

/** A short single-line snippet of a message. */
export function snippet(text: string, max = 280): string {
    const flat = text.replace(/\s+/g, " ").trim();

    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

/** The visible text of a projected entry, as plain text: what a person or Pi wrote. */
export function entryText(entry: ClientEntry): string {
    if (entry.kind === "user") {
        const [written, files] = splitAttachments(entry.text);

        // A message of files alone says so: a quote or a pin of it is not empty.
        return written.trim() === "" && files !== undefined ? "(attachments)" : written;
    }

    if (entry.kind === "assistant") {
        return plainText(
            entry.blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n"),
        );
    }

    return "";
}

// ─── Peek tiles ─────────────────────────────────────────────────────────────────

/** One line of a peek tile: a session's recent work, small enough to send for many sessions at once. */
export type PeekLine =
    | { kind: "user"; text: string; from?: string }
    | { kind: "text"; text: string }
    | {
          kind: "tool";
          name: string;
          args: Record<string, string | number | boolean>;
          status: "running" | "done" | "error";
      }
    | { kind: "shell"; command: string; status: "done" | "error" }
    | { kind: "note"; text: string; name: string }
    | { kind: "error"; text: string }
    | { kind: "event"; text: string }
    /** Waiting for a provider's limit: the tile says whose, and when the next try is. */
    | { kind: "limit"; text: string; provider: string; until: number }
    /** Waiting to try again after its own server error (PP-583): whose, and when. */
    | { kind: "retry"; text: string; provider: string; until: number };

/** How many lines a peek tile gets, and how long each text may run. */
export const PEEK_LINES = 8;
const PEEK_TEXT = 200;
const PEEK_ARG = 300;

/** A tool call's arguments for a peek line: short scalars only, which is all a one-line description needs. */
function peekArgs(args: Record<string, unknown>): Record<string, string | number | boolean> {
    const out: Record<string, string | number | boolean> = {};

    for (const [key, value] of Object.entries(args)) {
        if (typeof value === "string") {
            out[key] = value.slice(0, PEEK_ARG);
        } else if (typeof value === "number" || typeof value === "boolean") {
            out[key] = value;
        }
    }

    return out;
}

/**
 * A session's last few steps as peek lines: what was asked, what Pi said, and its tool calls with how they went, ending
 * with what it is doing now. `entries` are the newest projected entries, oldest first; a call's result may follow it.
 */
export function peekLines(
    entries: readonly ClientEntry[],
    live: ClientLive,
    count = PEEK_LINES,
): PeekLine[] {
    const results = new Map<string, boolean>();
    const lines: PeekLine[] = [];

    for (const entry of entries) {
        if (entry.kind === "toolResult") {
            results.set(entry.callId, entry.isError);
        }
    }

    const blocks = (list: readonly ClientBlock[], streaming: boolean) => {
        for (const block of list) {
            if (block.type === "text" && block.text.trim() !== "") {
                lines.push({ kind: "text", text: snippet(plainText(block.text), PEEK_TEXT) });
            } else if (block.type === "toolCall") {
                const failed = results.get(block.id);

                // A call without a result yet runs while Pi does; once Pi stopped, it was cut off.
                lines.push({
                    kind: "tool",
                    name: block.name,
                    args: peekArgs(block.args),
                    status:
                        failed === undefined
                            ? streaming || live.busy
                                ? "running"
                                : "done"
                            : failed
                              ? "error"
                              : "done",
                });
            }
        }
    };

    for (const entry of entries) {
        switch (entry.kind) {
            case "user": {
                const text = snippet(entryText(entry), PEEK_TEXT);

                if (text !== "" || entry.images > 0 || (entry.files?.length ?? 0) > 0) {
                    lines.push({
                        kind: "user",
                        text: text === "" ? "(attachments)" : text,
                        ...(entry.from === undefined ? {} : { from: entry.from }),
                    });
                }

                break;
            }

            case "assistant":
                blocks(entry.blocks, false);

                if (entry.stopReason === "aborted") {
                    lines.push({ kind: "event", text: "Stopped" });
                } else if (entry.error !== undefined) {
                    lines.push({ kind: "error", text: snippet(entry.error, PEEK_TEXT) });
                }

                break;
            case "shell":
                lines.push({
                    kind: "shell",
                    command: entry.command.slice(0, PEEK_ARG),
                    status: entry.status === "done" && (entry.code ?? 0) === 0 ? "done" : "error",
                });
                break;
            case "note":
                lines.push({
                    kind: "note",
                    text: snippet(entry.text, PEEK_TEXT),
                    name: entry.name,
                });
                break;
            case "voice":
                for (const turn of entry.turns) {
                    lines.push({ kind: "note", text: snippet(turn.text, PEEK_TEXT), name: turn.speaker === "you" ? "You (voice)" : "Voice" });
                }

                break;
            case "compaction":
                lines.push({ kind: "event", text: "Context compacted" });
                break;
            case "reset":
                lines.push({ kind: "event", text: "Context cleared" });
                break;
            case "fromPi":
                lines.push({ kind: "event", text: String((entry as { file?: unknown }).file ?? "").startsWith("shared-") ? "Continued from a session shared with you" : "Continued from Pi in the terminal" });
                break;
            default:
                break;
        }
    }

    if (live.generation?.message !== undefined) {
        blocks(live.generation.message.blocks, true);
    }

    if (live.limit !== undefined) {
        lines.push({ kind: "limit", text: `Waiting for ${live.limit.providerName}'s limit`, provider: live.limit.providerName, until: live.limit.until });
    } else if (live.retrying !== undefined) {
        lines.push({ kind: "retry", text: `Retrying after ${live.retrying.providerName}'s server error`, provider: live.retrying.providerName, until: live.retrying.until });
    }

    return lines.slice(-count);
}

// ─── A session's conversation in a card (PP-712) ────────────────────────────────

/**
 * One item of a session's conversation as a drop-in shows it in a card (the Grid's large cards, `pocket.useTalk`): what
 * a person wrote, what Pi wrote (Markdown), how many steps (tool calls) Pi took between them, and what happened (stopped,
 * failed, compacted). `at`: the server's time. A text longer than `TALK_TEXT` is cut, with `clipped`.
 */
export type TalkItem =
    | { id: number; kind: "user"; text: string; at?: number; from?: string; clipped?: true }
    | { id: number; kind: "assistant"; text: string; at?: number; clipped?: true }
    | { id: number; kind: "steps"; count: number; at?: number }
    | { id: number; kind: "event"; text: string; error?: true; at?: number };

/** What Pi writes now, as it writes it: its words so far, and the steps of this message. */
export type TalkLive = { busy: boolean; text?: string; steps: number };

/**
 * How much of a conversation a card gets: the newest items, each text cut at `TALK_TEXT`, all of them within
 * `TALK_BYTES`, read from at most `TALK_ENTRIES` entries from the end. A card is glanced at; the session opens for more.
 */
export const TALK_ITEMS = 30;
export const TALK_TEXT = 2000;
export const TALK_BYTES = 24_000;
export const TALK_ENTRIES = 400;

const cut = (text: string): { text: string; clipped?: true } => (text.length > TALK_TEXT ? { text: `${text.slice(0, TALK_TEXT - 1)}…`, clipped: true } : { text });

/**
 * A session's newest items as a card shows them. `entries`: its newest projected entries, oldest first; `whole`: they
 * reach its first entry, so the card can say where it starts. Answers the items, whether they start the conversation, and
 * what Pi writes now.
 */
export function talkOf(entries: readonly ClientEntry[], live: ClientLive, whole: boolean): { items: TalkItem[]; start: boolean; live: TalkLive } {
    const items: TalkItem[] = [];
    const steps = (id: number, count: number, at?: number) => {
        const last = items.at(-1);

        if (last?.kind === "steps") {
            last.count += count;
        } else {
            items.push({ id, kind: "steps", count, ...(at === undefined ? {} : { at }) });
        }
    };

    for (const entry of entries) {
        switch (entry.kind) {
            case "user": {
                const text = entryText(entry).trim();

                if (text !== "" || entry.images > 0) {
                    items.push({
                        id: entry.id,
                        kind: "user",
                        ...cut(text === "" ? "(attachments)" : text),
                        ...(entry.at === undefined ? {} : { at: entry.at }),
                        ...(entry.from === undefined ? {} : { from: entry.from }),
                    });
                }

                break;
            }
            case "assistant": {
                const text = entry.blocks
                    .flatMap((block) => (block.type === "text" && block.text.trim() !== "" ? [block.text.trim()] : []))
                    .join("\n\n");
                const calls = entry.blocks.filter((block) => block.type === "toolCall").length;

                if (text !== "") {
                    items.push({ id: entry.id, kind: "assistant", ...cut(text), ...(entry.at === undefined ? {} : { at: entry.at }) });
                }

                if (calls > 0) {
                    steps(entry.id, calls, entry.at);
                }

                if (entry.stopReason === "aborted") {
                    items.push({ id: entry.id, kind: "event", text: "Stopped" });
                } else if (entry.error !== undefined) {
                    items.push({ id: entry.id, kind: "event", text: snippet(entry.error, PEEK_TEXT), error: true });
                }

                break;
            }
            case "compaction":
                items.push({ id: entry.id, kind: "event", text: "Context compacted" });
                break;
            case "reset":
                items.push({ id: entry.id, kind: "event", text: "Context cleared" });
                break;
            default:
                break;
        }
    }

    let kept = items.slice(-TALK_ITEMS);
    let bytes = 0;

    for (let index = kept.length - 1; index >= 0; index--) {
        bytes += JSON.stringify(kept[index]).length;

        if (bytes > TALK_BYTES && index < kept.length - 1) {
            kept = kept.slice(index + 1);
            break;
        }
    }

    const message = live.generation?.message?.blocks ?? [];
    const writing = message.flatMap((block) => (block.type === "text" && block.text.trim() !== "" ? [block.text.trim()] : [])).join("\n\n");

    return {
        items: kept,
        start: whole && kept.length === items.length,
        live: {
            busy: live.busy,
            ...(writing === "" ? {} : { text: cut(writing).text }),
            steps: message.filter((block) => block.type === "toolCall").length,
        },
    };
}

/** A wait for a limit as a tab gets it: no gate key, and no provider's own text, which names the sign-in. */
export function projectLimit(wait: WaitView, providerName: string): ClientLimit {
    return {
        provider: wait.provider,
        providerName,
        ...(wait.modelId === undefined ? {} : { modelId: wait.modelId }),
        scope: wait.scope,
        kind: wait.kind,
        ...(wait.window === undefined ? {} : { window: wait.window }),
        ...(/ is overloaded$/.test(wait.reason) ? { overloaded: true as const } : {}),
        until: wait.until,
        ...(wait.resetAt === undefined ? {} : { resetAt: wait.resetAt }),
        tries: wait.tries,
        probing: wait.probing,
    };
}
