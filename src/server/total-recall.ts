/**
 * Total Recall (PP-651, from pi-pocket 0.34.0's `transcript-recall.ts`: #547, #550, #551, #570, #573 by Tanner
 * Middleton): a session's own history, searched and read by Pi after a compaction summed part of it up. Compaction is no
 * amnesia: every entry stays in the storage, and `transcript_search` finds a requirement, a decision or an exact value
 * the summary left out, `transcript_read` opens an entry by its id (`e#42`, as the summary cites its sources, or as a
 * search found it) with the entries around it, a long one a page at a time.
 *
 * What it reads: this session's entries, and what it inherited as a fork (its parent's up to the fork point, and so on
 * up the line), from its last New context on (a reset is the owner's fresh start: what came before stays out). The
 * results of earlier recall calls are never history. Text comes between `<session-transcript>` tags, defanged, with the
 * owner's secrets and hidden values replaced; it is history, not the current state (the section says so once).
 *
 * Its limits are upstream's: 12 hits a search, 8,000 characters a read, 6 calls and 28,000 characters in one run, so a
 * model cannot loop on it. An entry recorded while the session ran on another provider is withheld while cross-provider
 * recall is off (Menu › Compact context; on by default): its text would go to this provider.
 *
 * pi-phone's differences from upstream:
 * - Words are searched in pi-phone's full-text index (`session-index.ts`, PP-588), newest first, in this session's range;
 *   upstream scans the entries. `mode: "substring"` scans the entries' whole text as upstream does (2,000 entries or
 *   4,000,000 characters a call), so a phrase deep in a long tool output, past what the index keeps, is found too.
 * - Forks and resets come from Pi Durable's own lineage and head markers; upstream's recall index of controls (edits,
 *   provider spans, redactions, reset copies) is not taken: pi-phone edits no entries, hides secrets as it reads, and
 *   finds an entry's provider from the answer it went to.
 * - Subagents recall their own history too (upstream: parent sessions only); PiP is not pi-phone's.
 * - The tools wait for tool_search until the session's first compaction offers them (`compacted`), so a session that
 *   never compacts pays nothing in its prompt.
 */
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { AgentDoc, type ConversationId, type Cursor, type EntryId, type EntryRecord, UsageDoc } from "@earendil-works/pi-durable";
import type { PocketApp } from "./app.ts";
import { isSource, RECALL_TOOLS } from "./compaction-citations.ts";
import type { User } from "./config.ts";
import { AuthorsDoc } from "./docs.ts";
import { FROM_PREFIX, SHELL_ENTRY, type ShellData, VOICE_ENTRY, type VoiceData } from "./entry-format.ts";
import { defang, quoted } from "./fence.ts";
import { READ_CLOSE, READ_OPEN } from "./session-control.ts";
import { fold, ftsQuery, type RowRole, termsOf } from "./session-index.ts";
import { stamp } from "./session-search.ts";

const background = BACKGROUND_CONTEXT;

/** The module: its on/off is Total Recall's (Menu › Compact context, Menu › Extensions). */
export const TOTAL_RECALL_FILE = "total-recall.ts";
export const TOTAL_RECALL_EXTENSION = "pocket-total-recall";
export const RECALL_TOOL_NAMES = ["transcript_search", "transcript_read"] as const;

/** Upstream's bounds. */
export const RECALL = {
    maxQuery: 200,
    maxKeywords: 8,
    defaultHits: 8,
    maxHits: 12,
    snippet: 200,
    /** A hit further into its entry says where to read from: this much before the match. */
    lead: 200,
    searchChars: 4_000,
    defaultRead: 4_000,
    minRead: 200,
    maxRead: 8_000,
    /** A page that does not reach the entry's end shows at least this much of it (#573). */
    minPage: 80,
    window: 5,
    callsPerTurn: 6,
    charsPerTurn: 28_000,
    /** What one substring search scans at most. */
    scanEntries: 2_000,
    scanChars: 4_000_000,
    /** Entries a search catches the index up by, for this session's newest ones. */
    catchUp: 5_000,
    /** Head markers walked back to find the last reset. */
    markerSteps: 512,
    /** Entries read after one for the answer it went to (its provider). */
    providerLook: 200,
};

export type RecallMode = "keywords" | "substring";
export type RecallRole = "all" | "user" | "assistant" | "toolResult";

export type RecallSearchArgs = {
    query: string;
    mode?: RecallMode;
    role?: RecallRole;
    beforeEntryId?: number;
    afterEntryId?: number;
    limit?: number;
};

export type RecallReadArgs = { entryId: number; before?: number; after?: number; offset?: number; maxChars?: number };

/** What the call is part of: its run (the turn budget's key), and its abort. */
export type RecallCall = { turn: string; signal?: AbortSignal };

/** An entry as recall shows it: who, when, its whole text. */
type Readable = {
    id: number;
    role: Exclude<RecallRole, "all">;
    speaker: string;
    at: number;
    text: string;
    /** Stored shortened already (a long output cut before it was kept): its full text is gone. */
    clipped: boolean;
    summary: boolean;
};

/** This session's range: each conversation of its line with the newest entry it sees of it, and the last reset. */
type Scope = { spans: { conversation: number; through: number }[]; floor: number };

/** Signs that a tool's output was shortened before it was stored. */
const CLIPPED = /Full output:|Showing lines |\bmore lines\b|characters omitted|characters truncated|\(the rest of the file is left out\)/;

/** JSON a model copies out of the fence: `defang` changes `<`, and `\u003c` is the same string (upstream's `jsonArgs`). */
const jsonArgs = (value: unknown) => JSON.stringify(value).replaceAll("<", "\\u003c");

/** The text parts of a message's content. */
function textOf(content: unknown): string {
    if (typeof content === "string") {
        return content;
    }

    return Array.isArray(content)
        ? (content as { type?: string; text?: unknown }[])
              .flatMap((part) => (part.type === "text" && typeof part.text === "string" ? [part.text] : []))
              .join("\n")
        : "";
}

/**
 * Where a search's words first are in `text`, or -1. `fold` keeps one character for each, so a place in the folded text
 * is the same place in the text: a character that lowercases longer (`İ`) does not shift it (upstream's #551 fix).
 */
function firstPlace(text: string, mode: RecallMode, needle: string, keywords: readonly string[]): number {
    const folded = fold(text);

    if (mode === "substring") {
        return folded.indexOf(needle);
    }

    // A word the index split (`needle_after` is "needle after"): its parts with anything but letters and digits between.
    const places = keywords
        .map((word) => new RegExp(word.split(" ").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^\\p{L}\\p{N}]+"), "u").exec(folded)?.index ?? -1)
        .filter((place) => place >= 0);

    return places.length === 0 ? -1 : Math.min(...places);
}

/** A line of `text` around `at`, at most `max` characters. */
function snippetAt(text: string, at: number, max: number): string {
    const start = Math.max(0, Math.min(at - Math.floor(max / 3), text.length - max));
    const piece = text.slice(start, start + max).replace(/\s+/g, " ").trim();

    return `${start > 0 ? "…" : ""}${piece}${start + max < text.length ? "…" : ""}`;
}

export class TotalRecall {
    readonly #app: PocketApp;
    /** Calls and characters each run has had, by `conversation:run`; the oldest go past 500. */
    readonly #budgets = new Map<string, { calls: number; chars: number }>();

    constructor(app: PocketApp) {
        this.#app = app;
    }

    /** Whether Total Recall is on: its module (Menu › Compact context, or Extensions). On by default. */
    enabled(): boolean {
        return this.#app.loader.enabled(TOTAL_RECALL_FILE);
    }

    /** Whether an entry recorded under another provider may be recalled and sent to this one. On by default. */
    crossProvider(): boolean {
        return this.#app.config.crossProviderRecall;
    }

    /**
     * A compaction placed a summary in `id`: its tools are offered from the next request (as tool_search would load
     * them), and the section that says when to use them shows with them. Already offered: nothing changes.
     */
    async compacted(id: ConversationId): Promise<void> {
        if (!this.enabled()) {
            return;
        }

        await this.#app.harness.commit(async (tx) => {
            const state = await tx.doc(AgentDoc, id);
            const names = [...RECALL_TOOL_NAMES];

            // An explicit list (a spawn's tools) gets them as subagents.ts's `offerTool` adds one.
            const tools = state.tools;

            if (Array.isArray(tools) && !names.every((name) => tools.includes(name))) {
                state.tools = [...new Set([...tools, ...names])];
            }

            if (Array.isArray(state.modelTools)) {
                if (!names.every((name) => (state.modelTools as string[]).includes(name))) {
                    state.modelTools = [...new Set([...state.modelTools, ...names])];
                }

                return;
            }

            const add = state.modelTools?.add ?? [];

            if (!names.every((name) => add.includes(name))) {
                state.modelTools = { ...state.modelTools, add: [...new Set([...add, ...names])] };
            }
        }, background);
    }

    /**
     * Of `ids` a summary cites, those it may: entries this session sees, after its last New context, that are sources
     * (`isSource`: a message, an answer, a result; not a summary, a reset or a recall result).
     */
    async sources(id: ConversationId, ids: readonly number[]): Promise<Set<number>> {
        const kept = new Set<number>();

        if (ids.length === 0) {
            return kept;
        }

        const { floor } = await this.#scope(id);

        for (const each of ids) {
            if (each > floor && isSource(await this.#entry(id, each))) {
                kept.add(each);
            }
        }

        return kept;
    }

    // ─── Rights, scope, budget ───

    /** The person Pi works for here, who must see this session: recall reads it as they would. */
    #check(id: ConversationId, signal: AbortSignal | undefined): User {
        signal?.throwIfAborted();

        if (!this.enabled()) {
            throw new Error("Total Recall is off (Menu › Compact context).");
        }

        const userId = this.#app.attribution.requesterOf(id);
        const user = userId === undefined ? undefined : this.#app.config.userById(userId);

        if (user === undefined || !this.#app.canSee(user, id)) {
            throw new Error("Total Recall reads a session's history for a person who may see it: nobody here may.");
        }

        return user;
    }

    /** The run's budget, one call taken; it refuses past 6 calls or 28,000 characters. */
    #take(id: ConversationId, turn: string): { calls: number; chars: number } {
        const key = `${String(id)}:${turn}`;
        const budget = this.#budgets.get(key) ?? { calls: 0, chars: 0 };

        this.#budgets.delete(key);
        this.#budgets.set(key, budget);

        while (this.#budgets.size > 500) {
            this.#budgets.delete(this.#budgets.keys().next().value!);
        }

        if (budget.calls >= RECALL.callsPerTurn) {
            throw new Error(`This run has had its ${RECALL.callsPerTurn} Total Recall calls: go on with what you recalled, or check the current state directly.`);
        }

        if (RECALL.charsPerTurn - budget.chars < RECALL.minRead) {
            throw new Error(`This run has had its ${RECALL.charsPerTurn} characters of Total Recall: go on with what you recalled, or check the current state directly.`);
        }

        budget.calls++;

        return budget;
    }

    /**
     * This session's line (itself, then each parent it was forked from, up to the fork point) and its last reset: recall
     * reads the entries after it. Pi Durable's head markers, newest first: a compaction's leads to the one before it.
     */
    async #scope(id: ConversationId): Promise<Scope> {
        const spans = await this.#app.harness.commit(async (tx) => {
            const line: { conversation: number; through: number }[] = [];
            let conversation = id;
            let through = Number.POSITIVE_INFINITY;

            for (;;) {
                line.push({ conversation: Number(conversation), through });

                const parent = (await tx.conversation(conversation))?.parent;

                if (parent === undefined) {
                    return line;
                }

                through = Math.min(through, Number(parent.at));
                conversation = parent.conversationId;
            }
        }, background);
        const storage = this.#app.storage();
        let cutoff: number | undefined;

        for (let step = 0; step < RECALL.markerSteps; step++) {
            const marker = await storage.findLatestHeadMarker(id, cutoff as EntryId | undefined, background);

            if (marker === undefined) {
                return { spans, floor: 0 };
            }

            if (marker.kind === "pi.reset") {
                return { spans, floor: Number(marker.id) };
            }

            if (Number(marker.id) <= 1) {
                return { spans, floor: 0 };
            }

            cutoff = Number(marker.id) - 1;
        }

        throw new Error(`Total Recall could not find this session's last New context within ${RECALL.markerSteps} compactions.`);
    }

    /** An entry this session sees (its own, or inherited as a fork), or undefined. */
    async #entry(id: ConversationId, entryId: number): Promise<EntryRecord | undefined> {
        return (await this.#app.storage().entry(id, entryId as EntryId, background))?.entry;
    }

    async #authors(id: number): Promise<Readonly<Record<string, string>>> {
        return (await this.#app.harness.snapshot(AuthorsDoc, id as unknown as ConversationId, background))?.entries ?? {};
    }

    #name(who: string | undefined): string {
        return who === undefined || who === "" ? "person" : quoted(this.#app.config.userById(who)?.name ?? "person", 40);
    }

    /** An entry as recall shows it, or undefined for one it does not (the prompt, a reset, a hidden `!!` command, notes). */
    #readable(entry: EntryRecord, authors: Readonly<Record<string, string>>): Readable | undefined {
        const message = entry.model?.[0] as { role?: string; content?: unknown; timestamp?: number; toolName?: string; isError?: boolean } | undefined;
        const at = typeof message?.timestamp === "number" ? message.timestamp : 0;
        const base = { id: Number(entry.id), at, clipped: false, summary: false };

        switch (entry.kind) {
            case "pi.user": {
                const text = textOf(message?.content);
                const from = FROM_PREFIX.exec(text)?.[1];
                const who = authors[String(entry.id)];

                return { ...base, role: "user", speaker: who !== undefined ? this.#name(who) : from !== undefined ? quoted(from, 40) : "person", text: text.replace(FROM_PREFIX, "") };
            }
            case "pi.assistant": {
                const content = Array.isArray(message?.content) ? (message.content as { type?: string; text?: string; name?: string; arguments?: unknown }[]) : [];
                const lines = content.flatMap((part) =>
                    part.type === "text" && typeof part.text === "string" && part.text !== ""
                        ? [part.text]
                        : part.type === "toolCall" && typeof part.name === "string"
                          ? [`→ ${part.name} ${JSON.stringify(part.arguments ?? {})}`]
                          : [],
                );

                return { ...base, role: "assistant", speaker: "pi", text: typeof message?.content === "string" ? message.content : lines.join("\n") };
            }
            case "pi.tool-result": {
                const tool = message?.toolName ?? "tool";

                if (RECALL_TOOLS.has(tool)) {
                    return undefined;
                }

                const text = textOf(message?.content);

                return { ...base, role: "toolResult", speaker: `${tool} ${message?.isError === true ? "error" : "output"}`, text, clipped: CLIPPED.test(text) };
            }
            case "pi.compaction":
                return { ...base, role: "assistant", speaker: "summary", text: textOf(message?.content), summary: true };
            case SHELL_ENTRY: {
                const data = entry.data as ShellData | undefined;

                // A `!!` command: the person kept it from Pi.
                if (data === undefined || data.context === false) {
                    return undefined;
                }

                return { ...base, role: "user", speaker: `${this.#name(data.by)} ran`, text: `$ ${data.command}\n${data.output}`, clipped: data.clipped === true };
            }
            case VOICE_ENTRY: {
                const data = entry.data as VoiceData | undefined;
                const text = (data?.turns ?? []).map((turn) => `${turn.speaker === "you" ? "you" : "voice"}: ${turn.text}`).join("\n");

                return text === "" ? undefined : { ...base, role: "user", speaker: `${this.#name(data?.by)} (voice call)`, text };
            }
            default:
                return undefined;
        }
    }

    /** Text for Pi: the owner's secrets and the values extensions hide, replaced. */
    #safe(text: string, id: ConversationId): string {
        return this.#app.secrets.redact(text, id);
    }

    // ─── Providers ───

    /**
     * Why an entry is withheld, or undefined when it may be read: with cross-provider recall off, one recorded while
     * the session ran on another provider (an answer it wrote, or what went to it: the message or result it answered).
     */
    async #withheld(id: ConversationId, entry: EntryRecord, current: string | undefined, several: boolean): Promise<string | undefined> {
        if (!several || this.crossProvider()) {
            return undefined;
        }

        const provider = await this.#providerOf(id, entry, current);

        return provider === undefined || provider === current
            ? undefined
            : `withheld: recorded while this session ran on ${provider}, and cross-provider recall is off (the owner allows it in Menu › Compact context)`;
    }

    /** The provider an entry was written by or sent to: its own answer's, or the first answer after it; none yet: this one's. */
    async #providerOf(id: ConversationId, entry: EntryRecord, current: string | undefined): Promise<string | undefined> {
        const own = entry.kind === "pi.assistant" ? (entry.model?.[0] as { provider?: string } | undefined)?.provider : undefined;

        if (own !== undefined) {
            return own;
        }

        const conversation = await this.#app.conversation(id);
        const page = await conversation.entries({ minEntryId: (Number(entry.id) + 1) as EntryId, order: "ascending" }, RECALL.providerLook, undefined, background);
        const answer = page.items.find((each) => each.kind === "pi.assistant");

        return (answer?.model?.[0] as { provider?: string } | undefined)?.provider ?? current;
    }

    /** Whether the session ran on more than one provider: only then is anything withheld. */
    async #severalProviders(id: ConversationId): Promise<boolean> {
        const usage = await this.#app.harness.snapshot(UsageDoc, id, background);

        return new Set(Object.keys(usage?.models ?? {}).map((model) => model.split("/")[0])).size > 1;
    }

    // ─── transcript_search ───

    async search(id: ConversationId, args: RecallSearchArgs, call: RecallCall): Promise<string> {
        this.#check(id, call.signal);

        const query = typeof args.query === "string" ? args.query.trim() : "";

        if (query === "") {
            throw new Error("Give words to search for.");
        }

        if (query.length > RECALL.maxQuery) {
            throw new Error(`A query is at most ${RECALL.maxQuery} characters.`);
        }

        const mode: RecallMode = args.mode ?? "keywords";
        const role: RecallRole = args.role ?? "all";

        if (mode !== "keywords" && mode !== "substring") {
            throw new Error('mode is "keywords" or "substring".');
        }

        if (!["all", "user", "assistant", "toolResult"].includes(role)) {
            throw new Error('role is "all", "user", "assistant" or "toolResult".');
        }

        const limit = Math.max(1, Math.min(RECALL.maxHits, Math.round(args.limit ?? RECALL.defaultHits)));
        const budget = this.#take(id, call.turn);
        const scope = await this.#scope(id);
        const min = Math.max(scope.floor + 1, (args.afterEntryId ?? 0) + 1);
        const max = args.beforeEntryId === undefined ? Number.POSITIVE_INFINITY : args.beforeEntryId - 1;
        // Words as the index takes them (letters and digits), all of them to match, at most 8.
        const keywords = [...new Set(termsOf(query.replace(/"/g, " ")).terms.map((term) => term.text))].slice(0, RECALL.maxKeywords);
        const needle = fold(query);

        if (mode === "keywords" && keywords.length === 0) {
            throw new Error("Give words to search for: letters or digits.");
        }
        const found = mode === "substring" ? await this.#scan(id, scope, needle, role, min, max, limit, call.signal) : await this.#indexed(id, scope, keywords, role, min, max, limit);

        this.#check(id, call.signal);

        const current = (await this.#app.agentState(id))?.model?.provider;
        const several = await this.#severalProviders(id);
        const lines: string[] = [];
        let withheld = 0;

        for (const hit of found.hits) {
            const why = await this.#withheld(id, hit.entry, current, several);

            if (why !== undefined) {
                withheld++;
                lines.push(`e#${hit.readable.id} · ${why}`);
                continue;
            }

            const text = this.#safe(hit.readable.text, id);
            const at = firstPlace(text, mode, needle, keywords);
            // A match far into its entry: where transcript_read should start, 200 characters before it (f5cc51d6d).
            const offset = at > RECALL.lead ? at - RECALL.lead : undefined;

            lines.push(
                `e#${hit.readable.id} · ${stamp(hit.readable.at)} · ${hit.readable.speaker}${hit.readable.clipped ? " (stored clipped)" : ""}: ${snippetAt(text, Math.max(0, at), RECALL.snippet)}${offset === undefined ? "" : ` (read offset=${offset})`}`,
            );
        }

        const range = `e#${min} to ${Number.isFinite(max) ? `e#${max}` : "the newest"}`;
        const next = (before: number) =>
            `transcript_search ${jsonArgs({ query, ...(mode === "keywords" ? {} : { mode }), ...(role === "all" ? {} : { role }), ...(args.afterEntryId === undefined ? {} : { afterEntryId: args.afterEntryId }), ...(args.limit === undefined ? {} : { limit }), beforeEntryId: before })}`;
        let head: string;
        let tail = "";

        if (lines.length === 0) {
            head =
                found.stoppedAt !== undefined
                    ? `No matches in e#${found.stoppedAt} to ${Number.isFinite(max) ? `e#${max}` : "the newest"}. Entries before e#${found.stoppedAt} were not searched yet, so this is no sign they do not match: go on with ${next(found.stoppedAt)}.`
                    : found.incomplete
                      ? `Nothing found in what the index has read of this session (${range}), but it has not read all of this long session yet: search again in a moment, or with mode "substring".`
                      : `Nothing found in this session's history (${range}).`;
        } else {
            head = `${lines.length} found in this session's history, newest first (${range})${withheld > 0 ? `, ${withheld} withheld` : ""}${found.incomplete ? "; the index has not read all of this long session yet, so search again later for more" : ""}. Open one with transcript_read (entryId).`;
            tail = found.more !== undefined ? `\nOlder matches: ${next(found.more)}` : found.stoppedAt !== undefined ? `\nEntries before e#${found.stoppedAt} were not searched yet: ${next(found.stoppedAt)}` : "";
        }

        const body = lines.length === 0 ? "" : `\n${READ_OPEN}\n${defang(lines.join("\n"))}\n${READ_CLOSE}`;
        let text = `${head}${body}${tail}`;

        if (text.length > RECALL.searchChars) {
            text = `${text.slice(0, RECALL.searchChars - READ_CLOSE.length - tail.length - 2)}…\n${READ_CLOSE}${tail}`;
        }

        budget.chars += text.length;

        return text;
    }

    /** Words, from the index: this session's range of each conversation in its line, newest first. */
    async #indexed(
        id: ConversationId,
        scope: Scope,
        keywords: readonly string[],
        role: RecallRole,
        min: number,
        max: number,
        limit: number,
    ): Promise<{ hits: { entry: EntryRecord; readable: Readable }[]; more?: number; incomplete: boolean; stoppedAt?: number }> {
        const search = this.#app.sessionSearch;
        const fts = ftsQuery({ terms: keywords.map((text) => ({ text, prefix: false })), any: false })!;

        const complete = await search.indexer.catchUp(
            scope.spans.map((span) => span.conversation),
            RECALL.catchUp,
        );
        const rowRole: RowRole | undefined = role === "user" ? "person" : role === "assistant" ? "pi" : role === "toolResult" ? "tool" : undefined;
        const rows = scope.spans
            .flatMap((span) =>
                span.through < min
                    ? []
                    : search.indexer.index.search({
                          fts,
                          conversations: [span.conversation],
                          minEntry: min,
                          ...(Number.isFinite(Math.min(max, span.through)) ? { maxEntry: Math.min(max, span.through) } : {}),
                          ...(rowRole === undefined ? {} : { role: rowRole }),
                          notKind: "summary",
                          notTools: [...RECALL_TOOLS],
                          newest: true,
                          limit: (limit + 1) * 3,
                      }),
            )
            .sort((a, b) => b.entry - a.entry);
        const entries = [...new Set(rows.map((row) => row.entry))];
        const hits: { entry: EntryRecord; readable: Readable }[] = [];
        let more: number | undefined;

        for (const entryId of entries) {
            if (hits.length >= limit) {
                more = hits.at(-1)!.readable.id;
                break;
            }

            const entry = await this.#entry(id, entryId);
            const readable = entry === undefined ? undefined : this.#readable(entry, await this.#authors(Number(entry.conversationId)));

            if (entry !== undefined && readable !== undefined && !readable.summary) {
                hits.push({ entry, readable });
            }
        }

        return { hits, ...(more === undefined ? {} : { more }), incomplete: !complete };
    }

    /** An exact phrase, in the entries' whole text, newest first: at most 2,000 entries or 4,000,000 characters a call. */
    async #scan(
        id: ConversationId,
        scope: Scope,
        needle: string,
        role: RecallRole,
        min: number,
        max: number,
        limit: number,
        signal: AbortSignal | undefined,
    ): Promise<{ hits: { entry: EntryRecord; readable: Readable }[]; more?: number; incomplete: boolean; stoppedAt?: number }> {
        const conversation = await this.#app.conversation(id);
        const callContext = signal === undefined ? background : withAbortSignal(signal, background);
        const hits: { entry: EntryRecord; readable: Readable }[] = [];
        const authors = new Map<number, Readonly<Record<string, string>>>();
        let entries = 0;
        let chars = 0;
        let cursor: Cursor | undefined;
        let more: number | undefined;
        let stoppedAt: number | undefined;
        let last: number | undefined;

        do {
            const page = await conversation.entries(
                { minEntryId: min as EntryId, ...(Number.isFinite(max) ? { maxEntryId: max as EntryId } : {}), order: "descending" },
                64,
                cursor,
                callContext,
            );

            for (const entry of page.items) {
                const from = Number(entry.conversationId);

                if (!authors.has(from)) {
                    authors.set(from, await this.#authors(from));
                }

                const readable = this.#readable(entry, authors.get(from)!);

                if (readable === undefined || readable.summary) {
                    continue;
                }

                if (entries >= RECALL.scanEntries || (entries > 0 && chars + readable.text.length > RECALL.scanChars)) {
                    stoppedAt = last;
                    break;
                }

                entries++;
                chars += readable.text.length;
                last = readable.id;

                if ((role === "all" || readable.role === role) && fold(readable.text).includes(needle)) {
                    if (hits.length >= limit) {
                        more = hits.at(-1)!.readable.id;
                        break;
                    }

                    hits.push({ entry, readable });
                }
            }

            cursor = more === undefined && stoppedAt === undefined ? page.next : undefined;

            if (cursor !== undefined) {
                await new Promise<void>((resolve) => setImmediate(resolve));
            }
        } while (cursor !== undefined);

        return { hits, ...(more === undefined ? {} : { more }), ...(stoppedAt === undefined ? {} : { stoppedAt }), incomplete: false };
    }

    // ─── transcript_read ───

    async read(id: ConversationId, args: RecallReadArgs, call: RecallCall): Promise<string> {
        this.#check(id, call.signal);

        const entryId = Math.round(Number(args.entryId));
        const before = Math.max(0, Math.min(RECALL.window, Math.round(args.before ?? 1)));
        const after = Math.max(0, Math.min(RECALL.window, Math.round(args.after ?? 1)));
        const offset = Math.max(0, Math.round(args.offset ?? 0));
        const maxChars = Math.max(RECALL.minRead, Math.min(RECALL.maxRead, Math.round(args.maxChars ?? RECALL.defaultRead)));

        if (!Number.isSafeInteger(entryId) || entryId < 1) {
            throw new Error("entryId is an entry's number, such as 42 for e#42.");
        }

        const budget = this.#take(id, call.turn);
        const scope = await this.#scope(id);
        const entry = await this.#entry(id, entryId);

        if (entry === undefined) {
            throw new Error(`There is no e#${entryId} in this session's history: take an id from a summary's [src: …] or from transcript_search.`);
        }

        if (entryId <= scope.floor) {
            throw new Error(`e#${entryId} is before this session's last New context (e#${scope.floor}): Total Recall reads only what came after it.`);
        }

        const target = this.#readable(entry, await this.#authors(Number(entry.conversationId)));

        if (target === undefined) {
            const message = entry.model?.[0] as { toolName?: string } | undefined;

            throw new Error(
                message?.toolName !== undefined && RECALL_TOOLS.has(message.toolName)
                    ? `e#${entryId} is an earlier ${message.toolName} result, not history: read the entry it came from.`
                    : `e#${entryId} holds no message to read (the prompt, a reset, or the app's bookkeeping).`,
            );
        }

        const current = (await this.#app.agentState(id))?.model?.provider;
        const several = await this.#severalProviders(id);
        const withheld = await this.#withheld(id, entry, current, several);

        if (withheld !== undefined) {
            const text = `e#${entryId}: ${withheld}.`;

            budget.chars += text.length;

            return text;
        }

        const room = Math.min(maxChars, RECALL.charsPerTurn - budget.chars);
        const neighbors = await this.#neighbors(id, scope, entryId, before, after, current, several);
        const text = this.#safe(target.text, id);
        const label = (readable: Readable) => `[e#${readable.id} · ${stamp(readable.at)} · ${readable.speaker}${readable.clipped ? " (stored clipped: its full text was not kept)" : ""}${readable.summary ? " (a summary, not an original message)" : ""}]`;
        const footer = (next: number) => `\nMore of e#${entryId} (${text.length} characters): transcript_read ${jsonArgs({ entryId, offset: next, ...(args.maxChars === undefined ? {} : { maxChars }) })}`;
        const envelope = `${READ_OPEN}\n\n${READ_CLOSE}`.length;

        /** The read with these neighbors: undefined when the page would be too small for some text and its footer. */
        const render = (shown: { before: Readable[]; after: Readable[] }): { text: string; next?: number } | undefined => {
            const share = shown.before.length + shown.after.length === 0 ? 0 : Math.floor((room * 0.4) / (shown.before.length + shown.after.length));
            const line = (readable: Readable) => {
                const safe = this.#safe(readable.text, id).replace(/\s+/g, " ").trim();
                const cut = Math.max(0, share - label(readable).length - 2);

                return `${label(readable)} ${safe.length > cut ? `${safe.slice(0, Math.max(0, cut - 1))}…` : safe}`;
            };
            const above = shown.before.map(line);
            const below = shown.after.map(line);
            const head = label(target);
            const fixed = envelope + head.length + 1 + [...above, ...below].reduce((sum, each) => sum + each.length + 1, 0);

            if (offset >= text.length && text.length > 0) {
                return { text: `${READ_OPEN}\n${defang([...above, head, `(nothing from offset ${offset}: e#${entryId} has ${text.length} characters)`, ...below].join("\n"))}\n${READ_CLOSE}` };
            }

            const rest = text.slice(offset);
            let page = rest;
            let next: number | undefined;

            if (fixed + rest.length > room) {
                const fits = room - fixed - footer(text.length).length;

                if (fits < Math.min(RECALL.minPage, rest.length)) {
                    return undefined;
                }

                page = rest.slice(0, fits);
                next = offset + page.length;
            }

            const body = `${READ_OPEN}\n${defang([...above, head, page, ...below].join("\n"))}\n${READ_CLOSE}`;

            return { text: next === undefined ? body : `${body}${footer(next)}`, ...(next === undefined ? {} : { next }) };
        };

        const withNeighbors = render(neighbors);
        const alone = neighbors.before.length + neighbors.after.length === 0 ? withNeighbors : render({ before: [], after: [] });
        // The neighbors give way when the target then fits whole, or has too little room beside them (f5cc51d6d, #573).
        const chosen =
            withNeighbors === undefined || (withNeighbors.next !== undefined && (alone?.next === undefined || withNeighbors.next - offset < RECALL.minPage))
                ? alone
                : withNeighbors;

        if (chosen === undefined) {
            if (room < maxChars) {
                throw new Error(`This run has had most of its ${RECALL.charsPerTurn} characters of Total Recall: go on with what you recalled, or check the current state directly.`);
            }

            throw new Error(`maxChars ${maxChars} cannot hold e#${entryId}'s header, ${RECALL.minPage} characters of it and the page's footer: call again with maxChars ${envelope + label(target).length + 1 + footer(text.length).length + RECALL.minPage} or more.`);
        }

        budget.chars += chosen.text.length;

        return chosen.text;
    }

    /** Up to `before` and `after` entries around one that recall shows, in this session's range, oldest first. */
    async #neighbors(
        id: ConversationId,
        scope: Scope,
        entryId: number,
        before: number,
        after: number,
        current: string | undefined,
        several: boolean,
    ): Promise<{ before: Readable[]; after: Readable[] }> {
        const conversation = await this.#app.conversation(id);
        const authors = new Map<number, Readonly<Record<string, string>>>();
        const collect = async (order: "ascending" | "descending", count: number): Promise<Readable[]> => {
            const out: Readable[] = [];

            if (count === 0) {
                return out;
            }

            const page = await conversation.entries(
                order === "ascending" ? { minEntryId: (entryId + 1) as EntryId, order } : { minEntryId: (scope.floor + 1) as EntryId, maxEntryId: (entryId - 1) as EntryId, order },
                64,
                undefined,
                background,
            );

            for (const entry of page.items) {
                if (out.length >= count) {
                    break;
                }

                const from = Number(entry.conversationId);

                if (!authors.has(from)) {
                    authors.set(from, await this.#authors(from));
                }

                const readable = this.#readable(entry, authors.get(from)!);

                if (readable !== undefined && !readable.summary && readable.text.trim() !== "" && (await this.#withheld(id, entry, current, several)) === undefined) {
                    out.push(readable);
                }
            }

            return out;
        };

        return { before: (await collect("descending", before)).reverse(), after: await collect("ascending", after) };
    }
}
