/**
 * A summary's sources (PP-651, from pi-pocket 0.34.0's `compaction-evidence.ts`, #547 and #570 by Tanner Middleton): with
 * Total Recall on, the summarizer reads each message with its entry's id (`[User e#42]`), and cites the points it takes
 * from them as `[src: e#42]` or `[src: e#42, e#43]`. What it answers is checked before Pi Durable stores it: a citation
 * of an id it was not shown (nor carried from the earlier summary it folds in) goes, so each `e#id` left in a summary
 * is an entry `transcript_read` opens, and the app's link jumps to. With Total Recall off, every citation goes, from the
 * summary and from the earlier one the summarizer reads: nothing checks them then, and a model copies them forward.
 *
 * pi-phone's difference from upstream: only the citations are checked and cut. Upstream's per-point anchors, its
 * "History index" footer, its per-point and per-summary caps' bookkeeping and the clipped-source marks in the summary
 * are not taken: pi-phone's summary stays Pi Durable's text, and `transcript_read` says when a source was stored clipped.
 */
import type { EntryRecord } from "@earendil-works/pi-durable";
import { COMMAND_ENTRY, FROM_PI_ENTRY, SHELL_ENTRY } from "./entry-format.ts";

/** The tools whose results are recalled history, not history: never a source (`total-recall.ts`). */
export const RECALL_TOOLS: ReadonlySet<string> = new Set(["transcript_search", "transcript_read"]);

/** As upstream's: at most this many ids on one line, and in one summary. */
export const MAX_PER_POINT = 5;
export const MAX_PER_SUMMARY = 60;

/** Entries that are never a source: the prompt, resets, summaries, extension commands, a session from Pi's terminal. */
const NOT_SOURCES: ReadonlySet<string> = new Set(["pi.system", "pi.reset", "pi.compaction", COMMAND_ENTRY, FROM_PI_ENTRY]);

const CODE_FENCE_LINE = /^[ \t]*(`{3,}|~{3,})/;
const INLINE_CODE_SPAN = /(`+)([^`\n]*?)\1/g;
/** `[src: e#1, e#2]`, `[ref: …]`, and a bare `[e#1]` or `[e#1, e#2]`; not a Markdown link's `[…](…)`. */
const CITATION_BRACKET = /\[\s*(?:(?:src|ref)\s*:[^\]\n]*|e#\d+(?:\s*\([^)\n]*\))?(?:\s*[,;]\s*(?:e#\d+(?:\s*\([^)\n]*\))?|[^\]\n]*))?)\](?![([])/gi;
const ENTRY_ID = /(?:^|[^a-zA-Z0-9_])e#(\d+)\b/gi;

/**
 * Whether an entry may be a summary's source: a person's message, Pi's answer, a tool's result, a `!` command that went
 * into the context; not the prompt, a reset or a summary, not an answer that failed or was stopped, not a recall result.
 */
export function isSource(entry: EntryRecord | undefined): boolean {
    if (entry === undefined || NOT_SOURCES.has(entry.kind)) {
        return false;
    }

    if (entry.kind === SHELL_ENTRY && (entry.data as { context?: unknown } | undefined)?.context === false) {
        return false;
    }

    const message = entry.model?.[0] as { role?: string; stopReason?: string; toolName?: string } | undefined;

    if (message?.role === "assistant" && (message.stopReason === "aborted" || message.stopReason === "error")) {
        return false;
    }

    return !(message?.role === "toolResult" && message.toolName !== undefined && RECALL_TOOLS.has(message.toolName));
}

/** Where a code fence opens and closes: citations inside one are code, not sources. */
function fenceAfter(line: string, open: { char: string; len: number } | null): { char: string; len: number } | null {
    const match = CODE_FENCE_LINE.exec(line);

    if (match === null) {
        return open;
    }

    const fence = match[1]!;

    if (open === null) {
        return { char: fence[0]!, len: fence.length };
    }

    return fence[0] === open.char && fence.length >= open.len && line.slice(match[0].length).trim() === "" ? null : open;
}

/** `transform` on a line's text outside inline code. */
function outsideCode(line: string, transform: (segment: string) => string): string {
    if (!line.includes("`")) {
        return transform(line);
    }

    let out = "";
    let cursor = 0;

    for (const match of line.matchAll(INLINE_CODE_SPAN)) {
        const start = match.index ?? 0;

        out += transform(line.slice(cursor, start)) + match[0];
        cursor = start + match[0].length;
    }

    return out + transform(line.slice(cursor));
}

/** Each line of `text` outside code fences through `transform`; fenced lines as they are. */
function eachLine(text: string, transform: (line: string) => string): string {
    let open: { char: string; len: number } | null = null;

    return text
        .split("\n")
        .map((line) => {
            const next = fenceAfter(line, open);

            if (next !== open || open !== null) {
                open = next;

                return line;
            }

            return transform(line);
        })
        .join("\n");
}

/** The ids a text cites, in order, once each: those in citation brackets outside code. */
export function citedIds(text: string): number[] {
    const ids = new Set<number>();

    eachLine(text, (line) =>
        outsideCode(line, (segment) => {
            for (const bracket of segment.matchAll(CITATION_BRACKET)) {
                for (const token of bracket[0].matchAll(ENTRY_ID)) {
                    const id = Number(token[1]);

                    if (Number.isSafeInteger(id) && id > 0) {
                        ids.add(id);
                    }
                }
            }

            return segment;
        }),
    );

    return [...ids];
}

/**
 * `summary` with only the citations of `allowed` left, written `[src: e#1, e#2]`: at most `MAX_PER_POINT` a line and
 * `MAX_PER_SUMMARY` in all, each id once a line. A bracket left with none goes, and the space it leaves. An empty
 * `allowed` takes every citation out. Code stays as it is.
 */
export function keepCitations(summary: string, allowed: ReadonlySet<number>): { summary: string; kept: number; dropped: number } {
    let kept = 0;
    let dropped = 0;
    const out = eachLine(summary, (line) => {
        const seen = new Set<number>();
        let removed = false;
        let changed = outsideCode(line, (segment) =>
            segment.replace(CITATION_BRACKET, (bracket) => {
                const ids: number[] = [];

                for (const token of bracket.matchAll(ENTRY_ID)) {
                    const id = Number(token[1]);

                    if (seen.has(id)) {
                        continue;
                    }

                    if (!allowed.has(id) || ids.length + seen.size >= MAX_PER_POINT || kept >= MAX_PER_SUMMARY) {
                        dropped++;
                        continue;
                    }

                    ids.push(id);
                    kept++;
                }

                for (const id of ids) {
                    seen.add(id);
                }

                if (ids.length === 0) {
                    removed = true;

                    return "";
                }

                return `[src: ${ids.map((id) => `e#${id}`).join(", ")}]`;
            }),
        );

        if (removed) {
            const indent = /^[ \t]*/.exec(changed)?.[0] ?? "";
            const body = changed
                .slice(indent.length)
                .replace(/[ \t]{2,}/g, " ")
                .replace(/ ([.,;:!?)\]])/g, "$1")
                .trimEnd();

            changed = body === "" ? "" : `${indent}${body}`;
        }

        return changed;
    });

    return { summary: out, kept, dropped };
}

/** `summary` citing nothing: with Total Recall off, nothing checks its citations. */
export function withoutCitations(summary: string): string {
    return keepCitations(summary, new Set()).summary;
}
