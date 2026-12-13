/**
 * X search (PP-659): posts, users and threads on X through xAI's server-side `x_search` tool on the Responses endpoint
 * (https://docs.x.ai/developers/tools/x-search), with the key of the owner's xAI sign-in (Settings › Providers), on the
 * newest Grok it lists. Any session, on any model, calls it as the tool `x_search` (`extensions/web.ts`): it is offered
 * only while xAI is signed in, and a call without the sign-in is refused, naming the setting. Its filters are xAI's
 * own: handles to keep to or leave out (20 at most, not both), a date range (`YYYY-MM-DD`, `to` not included), and
 * looking at the posts' images and videos. A date in another form is refused here: xAI ignores it without a word.
 */
import { ProviderError } from "./http.ts";
import { newestGrok, type XaiAnswer, xaiResponses } from "./xai-responses.ts";

/** The provider whose sign-in X search uses, as Settings › Providers lists it. */
export const XAI_PROVIDER = "xai";
export const X_SEARCH_TOOL = "x_search";
/** What a call without the sign-in answers. */
export const X_SEARCH_SIGN_IN = "x_search needs an xAI sign-in: the person signs in to xAI in Settings › Providers.";
export const MAX_HANDLES = 20;

export interface XSearchRequest {
    query: string;
    /** Only posts from these handles (with or without `@`). */
    handles?: readonly string[];
    /** No posts from these handles. */
    excludeHandles?: readonly string[];
    /** `YYYY-MM-DD`, from 00:00 UTC. */
    fromDate?: string;
    /** `YYYY-MM-DD`, not included. */
    toDate?: string;
    images?: boolean;
    videos?: boolean;
    /** Sources listed, 1 to 20. */
    numResults: number;
    signal: AbortSignal;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Handles as xAI wants them: without `@`, each once. A malformed one is refused. */
function handlesOf(given: readonly string[] | undefined, what: string): string[] {
    const handles = [...new Set((given ?? []).map((handle) => handle.trim().replace(/^@/, "")).filter((handle) => handle !== ""))];

    if (handles.length > MAX_HANDLES) {
        throw new Error(`${what}: at most ${MAX_HANDLES} handles.`);
    }

    for (const handle of handles) {
        if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) {
            throw new Error(`${what}: ${handle} is not an X handle (letters, digits and _, at most 15).`);
        }
    }

    return handles;
}

function dateOf(given: string | undefined, what: string): string | undefined {
    const date = given?.trim();

    if (date === undefined || date === "") {
        return undefined;
    }

    if (!DATE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)) || new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) !== date) {
        throw new Error(`${what} is a date as YYYY-MM-DD, not ${date}.`);
    }

    return date;
}

/** The `x_search` tool as the Responses API takes it, from a request; what xAI would not take is refused here. */
export function xSearchTool(request: Omit<XSearchRequest, "query" | "numResults" | "signal">): Record<string, unknown> {
    const allowed = handlesOf(request.handles, "handles");
    const excluded = handlesOf(request.excludeHandles, "excludeHandles");
    const from = dateOf(request.fromDate, "fromDate");
    const to = dateOf(request.toDate, "toDate");

    if (allowed.length > 0 && excluded.length > 0) {
        throw new Error("Give handles or excludeHandles, not both: xAI takes one of them.");
    }

    if (from !== undefined && to !== undefined && to <= from) {
        throw new Error(`toDate (${to}) must be after fromDate (${from}): the range runs from fromDate up to, not including, toDate.`);
    }

    return {
        type: "x_search",
        ...(allowed.length === 0 ? {} : { allowed_x_handles: allowed }),
        ...(excluded.length === 0 ? {} : { excluded_x_handles: excluded }),
        ...(from === undefined ? {} : { from_date: from }),
        ...(to === undefined ? {} : { to_date: to }),
        ...(request.images === true ? { enable_image_understanding: true } : {}),
        ...(request.videos === true ? { enable_video_understanding: true } : {}),
    };
}

export class XSearch {
    readonly #signedIn: () => boolean;
    readonly #key: () => Promise<string | undefined>;
    readonly #models: () => readonly string[];
    /** Whether the tool was offered when the web module last asked (`offer`): a change reloads it (`changed`). */
    #offered: boolean | undefined;

    constructor(options: { signedIn: () => boolean; key: () => Promise<string | undefined>; models: () => readonly string[] }) {
        this.#signedIn = options.signedIn;
        this.#key = options.key;
        this.#models = options.models;
    }

    /** Whether xAI is signed in now. */
    get available(): boolean {
        return this.#signedIn();
    }

    /** Whether to offer the tool, as the web module builds its tools: remembered, so a change can be told. */
    offer(): boolean {
        this.#offered = this.available;

        return this.#offered;
    }

    /** The sign-in came or went since the web module was built: it must be built again to offer the tool or not. */
    get changed(): boolean {
        return this.#offered !== undefined && this.#offered !== this.available;
    }

    /** One X search: Grok's answer from the posts it found, and the posts and profiles it cites. */
    async search(request: XSearchRequest): Promise<XaiAnswer> {
        const query = request.query.trim();

        if (query === "") {
            throw new Error("Give query: what to look for on X.");
        }

        const tool = xSearchTool(request);
        const key = await this.#key();

        if (key === undefined || key === "") {
            throw new Error(X_SEARCH_SIGN_IN);
        }

        const model = newestGrok(this.#models());

        try {
            return await xaiResponses({
                key,
                model,
                input: `Search X (posts, users, threads) and answer from what you find there. Cite the posts inline.\n\n${query}`,
                tools: [tool],
                count: Math.max(1, Math.min(20, Math.round(request.numResults))),
                signal: request.signal,
            });
        } catch (error) {
            // xAI's words as they are, under the tool's name.
            throw error instanceof ProviderError ? new ProviderError("xAI X search", error.message.replace(/^xAI: /, ""), error.status) : error;
        }
    }
}
