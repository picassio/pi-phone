/**
 * Web account providers (PP-631, PP-632): what the loopback server (`server.ts`), the sites (`providers/*`) and the
 * coordinator (`webauth.ts`) share. A site answers in OpenAI's chat shapes, so Pi talks to it as to any
 * OpenAI-compatible provider (`api: "openai-completions"`).
 */

/** A message as OpenAI's chat completions take it (the fields Pi's `openai-completions` sends). */
export type ChatMessage = {
    role: "system" | "developer" | "user" | "assistant" | "tool";
    content?: string | ChatPart[] | null;
    name?: string;
    tool_calls?: ToolCall[];
    tool_call_id?: string;
};

export type ChatPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } } | { type: string; [key: string]: unknown };

/** A tool the request offers: its name, description and JSON schema. */
export type ChatTool = { type: "function"; function: { name: string; description?: string; parameters?: unknown } };

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

/** What a site's chat gives, as it comes: text, then (at the end) the tool calls its text held. */
export type ChatEvent = { type: "text"; text: string } | { type: "tools"; calls: { name: string; arguments: Record<string, unknown> }[] };

export type ChatOptions = {
    /** The request's tools (described to the model in its prompt; its calls are read back from its text). */
    tools: readonly ChatTool[];
    /** Aborted when the client goes or the request's time is up: the site cancels its request in the tab. */
    signal: AbortSignal;
};

export type SiteModel = { id: string; name: string; contextWindow: number; maxTokens: number };

/** A web account site: Gemini now; ChatGPT and Claude later (PP-633, PP-634). */
export interface WebSite {
    /** Its id: the provider is `webauth-<id>`, its profile `~/.pi/mobile/webauth/<id>` on the machine. */
    readonly id: string;
    readonly name: string;
    /** The page the owner signs in on. */
    readonly loginUrl: string;
    models(): SiteModel[];
    /** Whether the profile is signed in now (`auth-check.ts`): read in the site's work tab. */
    check(): Promise<AuthState>;
    chat(messages: readonly ChatMessage[], options: ChatOptions): AsyncGenerator<ChatEvent>;
}

/** Whether a site's profile is signed in: signed in, or why not (no session, or it expired). */
export type AuthState = { signedIn: true } | { signedIn: false; why: string };

/**
 * Why a request failed, as the loopback server answers it: `signin` (sign in to the site again, Settings: webauth.signIn),
 * `model` (the site answered with an error), `limit` (429 from the site, the backoff after it, or the daily limit),
 * `format` (the model wrote a tool call that cannot be read), `request` (the request itself is wrong), `timeout`.
 */
export type WebAuthErrorKind = "signin" | "model" | "limit" | "format" | "request" | "timeout";

export class WebAuthError extends Error {
    readonly kind: WebAuthErrorKind;
    /** For `limit`: how long to wait, in seconds. */
    readonly retryAfter: number | undefined;

    constructor(kind: WebAuthErrorKind, message: string, retryAfter?: number) {
        super(message);
        this.name = "WebAuthError";
        this.kind = kind;
        this.retryAfter = retryAfter;
    }
}

/** The HTTP status each kind answers with, before the stream starts. */
export const STATUS: Record<WebAuthErrorKind, number> = { signin: 401, model: 502, limit: 429, format: 502, request: 400, timeout: 504 };
