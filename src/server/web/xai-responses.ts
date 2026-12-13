/**
 * xAI's Responses endpoint (`POST https://api.x.ai/v1/responses`) with its server-side tools, as `web_search` (the xai
 * web provider) and `x_search` (`x-search.ts`) call it: the newest Grok the xAI sign-in lists, and the answer read as
 * the web providers give theirs. Grok writes the answer; the sources are its `url_citation` annotations (with the text
 * around them as the snippet), then the tool calls' sources, then the response's `citations`. Errors are xAI's own
 * words: a status outside 2xx (`request`), and a response that came back failed or incomplete.
 */
import { clip, ProviderError, request, tidy } from "./http.ts";
import type { SearchResponse, SearchResult } from "./types.ts";

export const XAI_RESPONSES = "https://api.x.ai/v1/responses";

type Item = Record<string, unknown>;

const isItem = (value: unknown): value is Item => typeof value === "object" && value !== null && !Array.isArray(value);

/** A Grok chat model's version: `grok-4.7` → [4, 7]; `grok-4.7-fast` too, as a variant of it. */
function version(id: string): { numbers: number[]; variant: boolean } | undefined {
    const match = /^grok-(\d+(?:\.\d+)*)(-.+)?$/.exec(id);

    return match === null ? undefined : { numbers: match[1]!.split(".").map(Number), variant: match[2] !== undefined };
}

/**
 * The newest Grok among the models the xAI sign-in lists (Pi's `xai` models): the highest version, the plain model
 * before its variants. None listed fails, naming the setting: there is no fixed model to fall back on.
 */
export function newestGrok(ids: readonly string[]): string {
    const grok = ids.flatMap((id) => {
        const parsed = version(id);

        return parsed === undefined ? [] : [{ id, ...parsed }];
    });

    grok.sort((a, b) => {
        for (let at = 0; at < Math.max(a.numbers.length, b.numbers.length); at++) {
            const diff = (b.numbers[at] ?? 0) - (a.numbers[at] ?? 0);

            if (diff !== 0) {
                return diff;
            }
        }

        return Number(a.variant) - Number(b.variant) || a.id.localeCompare(b.id);
    });

    const newest = grok[0]?.id;

    if (newest === undefined) {
        throw new ProviderError("xAI", "the xAI sign-in lists no Grok model: sign in to xAI again in Settings › Providers");
    }

    return newest;
}

/** The text around a citation, `start`–`end` with 100 characters each side, links reduced to their text (`[[1]](url)` to `[1]`). */
function around(text: string, start: unknown, end: unknown): string {
    if (typeof start !== "number" || typeof end !== "number" || text === "") {
        return "";
    }

    return clip(text.slice(Math.max(0, start - 100), Math.min(text.length, end + 100)).replace(/\[(\[[^\]]*\]|[^\]]*)\]\([^)]*\)/g, "$1"), 300);
}

/**
 * A citation's title: xAI's, unless it is only the citation's number (`"1"`), which says nothing. Then a post on X
 * reads as its author's (`x.com/<handle>/status/…`), a profile by its number as one, and any other link as itself.
 */
function titleOf(title: unknown, url: string): string {
    const given = clip(title, 200);

    if (given !== "" && !/^\d+$/.test(given)) {
        return given;
    }

    const post = /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/\d+/.exec(url);

    if (post !== null && post[1] !== "i") {
        return `@${post[1]} on X`;
    }

    if (/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/i\/status\/\d+/.test(url)) {
        return "Post on X";
    }

    return /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/i\/user\/\d+/.test(url) ? "Profile on X" : url;
}

/** A source as xAI lists it: a link, or `{ url | source_website_url, title | caption }`. */
function source(value: unknown): SearchResult | undefined {
    if (typeof value === "string") {
        return value.trim() === "" ? undefined : { title: titleOf("", value), url: value, snippet: "" };
    }

    if (!isItem(value)) {
        return undefined;
    }

    const url = value.url ?? value.source_website_url;

    return typeof url === "string" && url.trim() !== "" ? { title: titleOf(value.title ?? value.caption, url), url, snippet: "" } : undefined;
}

/** What the request ran with, besides the answer: the model, and X Search's counts when it ran. */
export type XaiAnswer = SearchResponse & { model: string; usage?: Record<string, number> };

/**
 * One Responses request with `tools`, on `model`, answered as a search: the written answer and at most `count`
 * sources. A failed or incomplete response, or one with neither text nor sources, throws with what xAI said.
 */
export async function xaiResponses(
    options: { key: string; model: string; input: string; tools: readonly Item[]; count: number; signal: AbortSignal },
): Promise<XaiAnswer> {
    const answer = (await request("xAI", XAI_RESPONSES, {
        body: { model: options.model, input: options.input, tools: options.tools },
        headers: { authorization: `Bearer ${options.key}` },
        signal: options.signal,
        key: options.key,
    })) as { output?: unknown; citations?: unknown; status?: unknown; error?: unknown; incomplete_details?: unknown; usage?: unknown };

    if (isItem(answer.error) || (typeof answer.error === "string" && answer.error !== "")) {
        const said = isItem(answer.error) ? String(answer.error.message ?? JSON.stringify(answer.error)) : answer.error;

        throw new ProviderError("xAI", `the response failed: ${said}`);
    }

    if (answer.status === "failed" || answer.status === "incomplete") {
        const why = isItem(answer.incomplete_details) ? String(answer.incomplete_details.reason ?? JSON.stringify(answer.incomplete_details)) : "no reason given";

        throw new ProviderError("xAI", `the response is ${answer.status}: ${why}`);
    }

    const output = (Array.isArray(answer.output) ? answer.output : []).filter(isItem);
    const parts = output.filter((item) => item.type === "message").flatMap((item) => (Array.isArray(item.content) ? item.content.filter(isItem) : []));
    const written = parts
        .map((part) => (typeof part.text === "string" ? part.text : ""))
        .filter((text) => text.trim() !== "")
        .join("\n")
        .trim();
    // Annotations first: they carry the text they back, and win when a link comes twice.
    const cited = parts.flatMap((part) => {
        const text = typeof part.text === "string" ? part.text : "";

        return (Array.isArray(part.annotations) ? part.annotations.filter(isItem) : [])
            .filter((annotation) => annotation.type === "url_citation" && typeof annotation.url === "string" && annotation.url.trim() !== "")
            .map((annotation) => ({
                title: titleOf(annotation.title, String(annotation.url)),
                url: String(annotation.url),
                snippet: around(text, annotation.start_index, annotation.end_index),
            }));
    });
    // The tool calls' own sources: `web_search_call` items, and X Search's `custom_tool_call` ones.
    const searched = output
        .filter((item) => item.type !== "message")
        .flatMap((item) => [isItem(item.action) ? item.action.sources : undefined, item.sources, item.results])
        .flatMap((group) => (Array.isArray(group) ? group : []));
    const listed = Array.isArray(answer.citations) ? answer.citations : [];
    const results = tidy([...cited, ...[...searched, ...listed].map(source).filter((result): result is SearchResult => result !== undefined)], options.count);

    if (written === "" && results.length === 0) {
        throw new ProviderError("xAI", "answered with neither text nor sources");
    }

    const details = isItem(answer.usage) && isItem(answer.usage.server_side_tool_usage_details) ? answer.usage.server_side_tool_usage_details : undefined;
    const usage = details === undefined ? undefined : Object.fromEntries(Object.entries(details).filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0));

    return { answer: written, results, model: options.model, ...(usage === undefined || Object.keys(usage).length === 0 ? {} : { usage }) };
}
