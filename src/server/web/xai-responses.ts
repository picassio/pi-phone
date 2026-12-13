/**
 * xAI's Responses endpoint (`POST https://api.x.ai/v1/responses`) with its server-side tools, as `web_search` (the xai
 * web provider) and `x_search` (`x-search.ts`) call it: the newest Grok the xAI sign-in lists, and the answer read as
 * the web providers give theirs. Grok writes the answer; the sources are the links its `url_citation` annotations cite,
 * then the tool calls' sources, then the response's `citations`, each link once with the real title and excerpt any of
 * them gave. xAI gives few: an annotation's title is only the citation's number, and a server-side tool's output is not
 * returned (docs, tool-usage-details), so a link without a title is named from itself and one without an excerpt has
 * none, never Grok's answer repeated. Errors are xAI's own words: a status outside 2xx (`request`), and a response that
 * came back failed or incomplete.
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

/**
 * A title xAI gave, or "" when it gave none worth showing. A text citation's `title` is only its number (`"1"`, docs:
 * "the visible citation number"), and says nothing of the page.
 */
function realTitle(title: unknown): string {
    const given = clip(title, 200);

    return /^\[?\d+\]?$/.test(given) ? "" : given;
}

/** An excerpt of the page itself, when xAI gave one with a source; never Grok's own answer. */
function excerptOf(item: Item): string {
    for (const field of ["snippet", "excerpt", "description", "summary", "text", "content"]) {
        const text = clip(item[field], 300);

        if (text !== "") {
            return text;
        }
    }

    return "";
}

/**
 * What a link is, when xAI gave no title: a post on X as its author's (`x.com/<handle>/status/…`), a post or profile
 * by number as one, any other page as its site and the last part of its path (`decrypt.co › xai-launches-grok-4-7`).
 */
export function nameOf(url: string): string {
    const post = /^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status\/\d+/.exec(url);

    if (post !== null && post[1] !== "i") {
        return `@${post[1]} on X`;
    }

    if (/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/i\/status\/\d+/.test(url)) {
        return "Post on X";
    }

    if (/^https?:\/\/(?:www\.)?(?:x|twitter)\.com\/i\/user\/\d+/.test(url)) {
        return "Profile on X";
    }

    try {
        const parsed = new URL(url);
        const host = parsed.hostname.replace(/^www\./, "");
        const last = parsed.pathname.split("/").filter((part) => part !== "").at(-1);
        let part = last ?? "";

        try {
            part = decodeURIComponent(part);
        } catch {}

        part = part.replace(/\.(html?|php|aspx?)$/i, "");

        return part === "" ? host : `${host} › ${clip(part, 120)}`;
    } catch {
        return url;
    }
}

/** One source as xAI gave it: its link, and the title, excerpt and date it came with, if any. */
type Source = { url: string; title: string; snippet: string; date?: string };

/** A source as xAI lists it: a link, or `{ url | source_website_url, title | caption, snippet | description … }`. */
function source(value: unknown): Source | undefined {
    if (typeof value === "string") {
        return value.trim() === "" ? undefined : { url: value, title: "", snippet: "" };
    }

    if (!isItem(value)) {
        return undefined;
    }

    const url = value.url ?? value.source_website_url ?? value.link;
    const date = value.published_date ?? value.published_at ?? value.date;

    return typeof url === "string" && url.trim() !== ""
        ? { url, title: realTitle(value.title ?? value.caption ?? value.name), snippet: excerptOf(value), ...(typeof date === "string" && date !== "" ? { date } : {}) }
        : undefined;
}

/**
 * Sources by link, in the order they first came: each takes the first real title, excerpt and date any mention of its
 * link carried (an annotation's title is only a number, a tool call's source may have the page's own). A link with no
 * title is named from itself (`nameOf`); one with no excerpt has none, rather than Grok's answer again.
 */
function merged(sources: readonly Source[]): SearchResult[] {
    const byUrl = new Map<string, Source>();

    for (const each of sources) {
        const known = byUrl.get(each.url);

        if (known === undefined) {
            byUrl.set(each.url, { ...each });
            continue;
        }

        known.title ||= each.title;
        known.snippet ||= each.snippet;
        known.date ??= each.date;
    }

    return [...byUrl.values()].map(({ url, title, snippet, date }) => ({ title: title || nameOf(url), url, snippet, ...(date === undefined ? {} : { date }) }));
}

/** A tool call's `output`, when xAI returns one: a list of sources, or an object holding one (as JSON text or not). */
function listedIn(output: unknown): unknown[] {
    let value = output;

    if (typeof value === "string") {
        try {
            value = JSON.parse(value);
        } catch {
            return [];
        }
    }

    if (Array.isArray(value)) {
        return [value];
    }

    return isItem(value) ? [value.results, value.sources, value.posts, value.users] : [];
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
    // The links Grok cites, in its order: they come first. Their titles are only numbers, and they carry no excerpt.
    const cited = parts.flatMap((part) =>
        (Array.isArray(part.annotations) ? part.annotations.filter(isItem) : [])
            .filter((annotation) => annotation.type === "url_citation" && typeof annotation.url === "string" && annotation.url.trim() !== "")
            .map((annotation): Source => ({ url: String(annotation.url), title: realTitle(annotation.title), snippet: "" })),
    );
    // The tool calls' own sources (`web_search_call` items, X Search's `custom_tool_call` ones), with the page's title
    // and excerpt when xAI gives them: the docs say a server-side tool's output is not returned, so often there are none.
    const searched = output
        .filter((item) => item.type !== "message")
        .flatMap((item) => [isItem(item.action) ? item.action.sources : undefined, item.sources, item.results, ...listedIn(item.output)])
        .flatMap((group) => (Array.isArray(group) ? group : []));
    const listed = Array.isArray(answer.citations) ? answer.citations : [];
    const results = tidy(merged([...cited, ...[...searched, ...listed].map(source).filter((each): each is Source => each !== undefined)]), options.count);

    if (written === "" && results.length === 0) {
        throw new ProviderError("xAI", "answered with neither text nor sources");
    }

    const details = isItem(answer.usage) && isItem(answer.usage.server_side_tool_usage_details) ? answer.usage.server_side_tool_usage_details : undefined;
    const usage = details === undefined ? undefined : Object.fromEntries(Object.entries(details).filter((entry): entry is [string, number] => typeof entry[1] === "number" && entry[1] > 0));

    return { answer: written, results, model: options.model, ...(usage === undefined || Object.keys(usage).length === 0 ? {} : { usage }) };
}
