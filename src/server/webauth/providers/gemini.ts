/**
 * Gemini through the owner's signed-in Google account in its own browser (PP-632). Its work tab shows
 * gemini.google.com/app; each request reads the page's `SNlM0e` (`at`) and `cfb2h` (`bl`) from its scripts' text (the
 * DOM, not the page's globals), then posts the chat as one prompt to
 * `/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate?bl=…&_hl=en&_reqid=…&rt=c` with
 * `f.req=<JSON>&at=<token>`, from a world of the tab's own (`profiles.ts`). The answer streams as length-prefixed JSON
 * frames (`rt=c`), each holding the whole text so far: `GeminiStream` reads them as they come, and the text that is new
 * goes out at once. Aborting the request aborts the tab's fetch (its `AbortController`).
 *
 * The page's token is read again on each request: a page loaded more than `PAGE_MAX_AGE_MS` ago, or one Gemini refused
 * with 400 (an old token), is loaded again first.
 */
import { geminiAuth } from "../auth-check.ts";
import type { SiteTab } from "../profiles.ts";
import { promptOf, ToolCallReader } from "../prompt.ts";
import { type AuthState, type ChatEvent, type ChatMessage, type ChatOptions, type SiteModel, WebAuthError, type WebSite } from "../types.ts";

export const GEMINI_ORIGIN = "https://gemini.google.com";
export const GEMINI_APP = `${GEMINI_ORIGIN}/app?hl=en`;
export const STREAM_PATH = "/_/BardChatUi/data/assistant.lamda.BardFrontendService/StreamGenerate";
/** A page older than this is loaded again before a request (its token may be old). */
const PAGE_MAX_AGE_MS = 20 * 60_000;
/** How often the tab's stream is read. */
const POLL_MS = 120;

/** The account's default model: the one gemini.google.com picks for it. */
export const GEMINI_MODELS: SiteModel[] = [{ id: "gemini", name: "Gemini (web account)", contextWindow: 200_000, maxTokens: 32_768 }];

/** Gemini's error codes (in a `wrb.fr` frame without a payload) that mean a limit. */
const LIMIT_CODES = new Set([1037, 1060]);

/** The tokens a Gemini page holds in its scripts' text: `at` (SNlM0e) and `bl` (cfb2h). */
export function tokensOf(scripts: string): { at: string | undefined; bl: string | undefined } {
    const at = /"SNlM0e"\s*:\s*"([^"]+)"/.exec(scripts)?.[1];
    const bl = /"cfb2h"\s*:\s*"([^"]+)"/.exec(scripts)?.[1];

    return { at, bl };
}

/** The request's body: the prompt as Gemini's web app sends a new chat, and the page's token. */
export function requestBody(prompt: string, at: string): string {
    const inner = [[prompt], null, ["", "", "", null, null, null, null, null, null, ""]];

    return `f.req=${encodeURIComponent(JSON.stringify([null, JSON.stringify(inner)]))}&at=${encodeURIComponent(at)}&`;
}

/** The request's address, for the account the page is on (`/u/1/` for a second account). */
export function streamUrl(pageUrl: string, bl: string, reqid: number, origin = GEMINI_ORIGIN): string {
    const account = /\/u\/(\d+)\//.exec(pageUrl)?.[1];

    return `${origin}${account === undefined ? "" : `/u/${account}`}${STREAM_PATH}?bl=${encodeURIComponent(bl)}&_hl=en&_reqid=${reqid}&rt=c`;
}

/**
 * Reads StreamGenerate's answer as it comes (`rt=c`: `)]}'`, then frames, each a length line and a JSON line). Each
 * `wrb.fr` frame with a payload holds the first candidate's whole text so far; one without, an error code. Lines that
 * are not JSON arrays (the lengths, the prefix) are skipped; a line cut by the chunk's end waits for the next.
 */
export class GeminiStream {
    #buffer = "";
    #text = "";
    #error: number | undefined;

    /** The text so far, after `chunk`. */
    push(chunk: string): string {
        this.#buffer += chunk;

        const lines = this.#buffer.split("\n");

        this.#buffer = lines.pop() ?? "";

        for (const line of lines) {
            this.#line(line);
        }

        return this.#text;
    }

    /** The text at the end (the last line, if it had no newline). */
    end(): string {
        if (this.#buffer.trim() !== "") {
            this.#line(this.#buffer);
        }

        this.#buffer = "";

        return this.#text;
    }

    get text(): string {
        return this.#text;
    }

    /** Gemini's error code, when a frame held one and no text came. */
    get error(): number | undefined {
        return this.#error;
    }

    #line(line: string): void {
        const trimmed = line.trim();

        if (!trimmed.startsWith("[")) {
            return;
        }

        let frames: unknown;

        try {
            frames = JSON.parse(trimmed);
        } catch {
            return;
        }

        if (!Array.isArray(frames)) {
            return;
        }

        for (const frame of frames) {
            if (!Array.isArray(frame) || frame[0] !== "wrb.fr") {
                continue;
            }

            if (typeof frame[2] !== "string") {
                const code = errorCode(frame);

                if (code !== undefined) {
                    this.#error = code;
                }

                continue;
            }

            let payload: unknown;

            try {
                payload = JSON.parse(frame[2]);
            } catch {
                continue;
            }

            const text = candidateText(payload);

            // Each frame has the whole text so far: a shorter one is an older view of it.
            if (text !== undefined && text.length >= this.#text.length) {
                this.#text = text;
            }
        }
    }
}

/** The first candidate's text: `payload[4][0][1]`, a list of strings (its parts). */
function candidateText(payload: unknown): string | undefined {
    if (!Array.isArray(payload)) {
        return undefined;
    }

    const candidates = payload[4];

    if (!Array.isArray(candidates) || !Array.isArray(candidates[0])) {
        return undefined;
    }

    const parts = candidates[0][1];

    if (typeof parts === "string") {
        return parts;
    }

    if (Array.isArray(parts)) {
        return parts.filter((part): part is string => typeof part === "string").join("");
    }

    return undefined;
}

/**
 * An error frame's code: Gemini's own (`frame[5][2][0][1][0]`, 1037 for its usage limit) where it gives one, else the
 * status under its fifth field (`["wrb.fr", null, null, null, null, [3]]`).
 */
function errorCode(frame: unknown[]): number | undefined {
    const at = (value: unknown, ...path: number[]): unknown => path.reduce<unknown>((each, index) => (Array.isArray(each) ? each[index] : undefined), value);
    const own = at(frame[5], 2, 0, 1, 0);

    if (typeof own === "number" && Number.isInteger(own)) {
        return own;
    }

    const status = at(frame[5], 0);

    return typeof status === "number" && Number.isInteger(status) ? status : undefined;
}

/** The script that starts the request in the tab's world, under `key`; it gives back at once. */
export function startScript(key: string, url: string, body: string): string {
    return `(() => {
  const s = { chunks: [], done: false, status: 0, error: null, body: "", c: new AbortController() };
  globalThis[${JSON.stringify(key)}] = s;
  fetch(${JSON.stringify(url)}, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "X-Same-Domain": "1" },
    credentials: "include",
    body: ${JSON.stringify(body)},
    signal: s.c.signal,
  }).then(async (r) => {
    s.status = r.status;
    if (!r.ok) { s.body = (await r.text().catch(() => "")).slice(0, 2000); s.done = true; return; }
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const read = await reader.read();
      if (read.done) break;
      s.chunks.push(decoder.decode(read.value, { stream: true }));
    }
    s.chunks.push(decoder.decode());
    s.done = true;
  }).catch((e) => { s.error = e && e.name === "AbortError" ? "aborted" : String((e && e.message) || e); s.done = true; });
  return true;
})()`;
}

/** The script that takes what came since the last read. */
export const pollScript = (key: string): string =>
    `(() => { const s = globalThis[${JSON.stringify(key)}]; if (!s) return null; return { chunks: s.chunks.splice(0), done: s.done, status: s.status, error: s.error, body: s.body }; })()`;

/** The script that aborts the request in the tab, and forgets it. */
export const abortScript = (key: string): string =>
    `(() => { const s = globalThis[${JSON.stringify(key)}]; if (s && !s.done) s.c.abort(); delete globalThis[${JSON.stringify(key)}]; return true; })()`;

/** The page's scripts' text, where its tokens are. */
const SCRIPTS = `Array.from(document.scripts).map((s) => s.textContent || "").filter((t) => t.includes("SNlM0e") || t.includes("cfb2h")).join("\\n")`;

type Poll = { chunks: string[]; done: boolean; status: number; error: string | null; body: string } | null;

export class GeminiSite implements WebSite {
    readonly id = "gemini";
    readonly name = "Gemini";
    readonly loginUrl: string;
    readonly #tab: () => Promise<SiteTab>;
    readonly #now: () => number;
    /** Gemini's origin, and the domain of Google's session cookie: another only in tests (a local server). */
    readonly #origin: string;
    readonly #cookieDomain: string | undefined;
    #loadedAt = 0;

    /** `tab`: the work tab of Gemini's browser (`WebAuthProfiles.workTab`). */
    constructor(tab: () => Promise<SiteTab>, now: () => number = Date.now, { origin = GEMINI_ORIGIN, cookieDomain }: { origin?: string; cookieDomain?: string } = {}) {
        this.#tab = tab;
        this.#now = now;
        this.#origin = origin;
        this.#cookieDomain = cookieDomain;
        this.loginUrl = `${origin}/app?hl=en`;
    }

    models(): SiteModel[] {
        return GEMINI_MODELS;
    }

    /** The page on Gemini's app, loaded within `PAGE_MAX_AGE_MS` (or now, `fresh`): its tokens. */
    async #page(tab: SiteTab, fresh: boolean): Promise<{ url: string; at: string | undefined; bl: string | undefined }> {
        const url = await tab.url().catch(() => "");
        const onApp = url.startsWith(`${this.#origin}/app`) || (url.startsWith(`${this.#origin}/u/`) && /^\/u\/\d+\/app/.test(url.slice(this.#origin.length)));

        if (fresh || !onApp || this.#now() - this.#loadedAt > PAGE_MAX_AGE_MS) {
            // The account the page was on stays (`/u/1/`).
            const account = /\/u\/(\d+)\//.exec(url)?.[1];

            await tab.navigate(account === undefined ? this.loginUrl : `${this.#origin}/u/${account}/app?hl=en`);
            this.#loadedAt = this.#now();
        }

        const now = await tab.url();

        return { url: now, ...tokensOf(await tab.evaluate<string>(SCRIPTS)) };
    }

    /** The sign-in as the page shows it now: loaded again, so a sign-in made in another tab of the profile counts. */
    async check(): Promise<AuthState> {
        const tab = await this.#tab();
        const page = await this.#page(tab, true);
        const cookies = await tab.cookies([this.#origin]);

        return geminiAuth({ cookies, at: page.at, now: this.#now(), ...(this.#cookieDomain === undefined ? {} : { domain: this.#cookieDomain }) });
    }

    async *chat(messages: readonly ChatMessage[], options: ChatOptions): AsyncGenerator<ChatEvent> {
        const prompt = promptOf(messages, options.tools);

        if (prompt.trim() === "") {
            throw new WebAuthError("request", "The request has no text to send.");
        }

        const tab = await this.#tab();
        const reader = new ToolCallReader(options.tools);
        let stream: GeminiStream | undefined;

        for (let attempt = 0; attempt < 2; attempt++) {
            stream = new GeminiStream();

            const outcome = yield* this.#request(tab, prompt, attempt === 1, stream, reader, options.signal);

            if (outcome === "done") {
                break;
            }

            // 400: the page's token was old. The page is loaded again, once.
            if (attempt === 1) {
                throw new WebAuthError("model", "Gemini refused the request twice (HTTP 400), with a page loaded just now.");
            }
        }

        const end = reader.end();

        if (end.text !== "") {
            yield { type: "text", text: end.text };
        }

        if (end.calls.length > 0) {
            yield { type: "tools", calls: end.calls };
        }
    }

    /** One request: `done`, or `stale` (400: the page's token was old, and nothing was given yet). */
    async *#request(tab: SiteTab, prompt: string, fresh: boolean, stream: GeminiStream, reader: ToolCallReader, signal: AbortSignal): AsyncGenerator<ChatEvent, "done" | "stale"> {
        const page = await this.#page(tab, fresh);
        const cookies = await tab.cookies([this.#origin]);
        const auth = geminiAuth({ cookies, at: page.at, now: this.#now(), ...(this.#cookieDomain === undefined ? {} : { domain: this.#cookieDomain }) });

        if (!auth.signedIn) {
            throw new WebAuthError("signin", `Gemini is not signed in: ${auth.why} Sign in again (app_action webauth.signIn, site gemini).`);
        }

        if (page.bl === undefined) {
            throw new WebAuthError("model", "Gemini's page has no build label (cfb2h): its page changed, so this provider cannot send requests to it.");
        }

        const key = `__piWebAuth${crypto.randomUUID().replace(/-/g, "")}`;
        const url = streamUrl(page.url, page.bl, 10_000 + Math.floor(Math.random() * 90_000), this.#origin);
        const abort = () => void tab.evaluate(abortScript(key)).catch(() => {});

        signal.throwIfAborted();
        await tab.evaluate(startScript(key, url, requestBody(prompt, page.at!)));
        signal.addEventListener("abort", abort, { once: true });

        try {
            for (;;) {
                await sleep(POLL_MS, signal);

                const poll = await tab.evaluate<Poll>(pollScript(key));

                if (poll === null) {
                    throw new WebAuthError("model", "Gemini's request was lost in the tab (its page was loaded again meanwhile).");
                }

                for (const chunk of poll.chunks) {
                    signal.throwIfAborted();

                    const out = reader.push(stream.push(chunk));

                    if (out !== "") {
                        yield { type: "text", text: out };
                    }
                }

                if (!poll.done) {
                    continue;
                }

                if (poll.error !== null) {
                    signal.throwIfAborted();
                    throw new WebAuthError("model", `Gemini's request failed in the tab: ${poll.error}`);
                }

                if (poll.status === 400 && stream.text === "") {
                    return "stale";
                }

                if (poll.status === 401 || poll.status === 403) {
                    throw new WebAuthError("signin", `Gemini answered ${poll.status}: Google no longer takes this profile's sign-in. Sign in again (app_action webauth.signIn, site gemini).`);
                }

                if (poll.status === 429) {
                    throw new WebAuthError("limit", "Gemini answered 429 (too many requests).");
                }

                if (poll.status !== 200) {
                    throw new WebAuthError("model", `Gemini answered ${poll.status}${poll.body.trim() === "" ? "" : `: ${poll.body.replace(/\s+/g, " ").slice(0, 200)}`}`);
                }

                const out = reader.push(stream.end());

                if (out !== "") {
                    yield { type: "text", text: out };
                }

                if (stream.text === "") {
                    const code = stream.error;

                    if (code !== undefined && LIMIT_CODES.has(code)) {
                        throw new WebAuthError("limit", `Gemini refused the request with its limit code ${code} (usage limit, or this address is blocked for now).`);
                    }

                    throw new WebAuthError("model", code === undefined ? "Gemini answered with no text." : `Gemini answered with its error code ${code} and no text.`);
                }

                return "done";
            }
        } finally {
            signal.removeEventListener("abort", abort);
            // Aborted (the client went, or the time is up): the tab's fetch is aborted now, not left running.
            if (signal.aborted) {
                await tab.evaluate(abortScript(key)).catch(() => {});
            } else {
                await tab.evaluate(`delete globalThis[${JSON.stringify(key)}]`).catch(() => {});
            }
        }
    }
}

/** Wait `ms`, or until `signal` aborts (then throw its reason). */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) {
            reject(signal.reason);

            return;
        }

        const timer = setTimeout(() => {
            signal.removeEventListener("abort", stop);
            resolve();
        }, ms);
        const stop = () => {
            clearTimeout(timer);
            reject(signal.reason);
        };

        signal.addEventListener("abort", stop, { once: true });
    });
}
