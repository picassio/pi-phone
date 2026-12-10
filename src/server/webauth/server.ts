/**
 * The loopback server Pi reaches web account sites through (PP-632): OpenAI's chat completions on 127.0.0.1 only, on a
 * port and with a token chosen at each start. Pi has it as a custom provider per site (`webauth-<site>`, base URL
 * `http://127.0.0.1:<port>/v1`), its key the token, given in memory (`custom-providers.ts`), never in `process.env`.
 *
 * - `GET /v1/models`: the sites' models.
 * - `POST /v1/chat/completions`: streams only (`stream: true`), as `chat.completion.chunk` events, then `[DONE]`. A
 *   failure before the first event answers with its own status (401 sign in again, 429 limit, 502 the model's error,
 *   504 time up, 400 the request); after it, an `error` event ends the stream.
 *
 * Each request has `TIMEOUT_MS`; the client going away, or the time running out, aborts it in the site's tab.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { type ChatEvent, type ChatMessage, type ChatTool, STATUS, WebAuthError } from "./types.ts";

/** How long one request may take, start to end (queued, then answered). */
export const TIMEOUT_MS = 300_000;
/** The largest request body: a long chat with tool results. */
const MAX_BODY = 32 * 1024 * 1024;

/** What the server serves: the coordinator (`webauth.ts`), or a fake in tests. */
export interface Backend {
    models(): { id: string; owner: string }[];
    /** A model's chat: throws a `WebAuthError` (or gives one later) when it cannot answer. */
    chat(model: string, messages: readonly ChatMessage[], options: { tools: readonly ChatTool[]; signal: AbortSignal }): AsyncGenerator<ChatEvent>;
}

export class LoopbackServer {
    readonly #backend: Backend;
    readonly #timeoutMs: number;
    readonly #log: (line: string) => void;
    #server: http.Server | undefined;
    #port = 0;
    /** The token of this start: Pi sends it as its key. */
    readonly token = randomBytes(32).toString("base64url");

    constructor(backend: Backend, { timeoutMs = TIMEOUT_MS, log = () => {} }: { timeoutMs?: number; log?: (line: string) => void } = {}) {
        this.#backend = backend;
        this.#timeoutMs = timeoutMs;
        this.#log = log;
    }

    get port(): number {
        return this.#port;
    }

    get baseUrl(): string {
        return `http://127.0.0.1:${this.#port}/v1`;
    }

    /** Listen on 127.0.0.1, on a free port. */
    async start(): Promise<void> {
        const server = http.createServer((request, response) => {
            this.#handle(request, response).catch((error: unknown) => {
                this.#log(`webauth: ${error instanceof Error ? error.message : String(error)}`);

                if (!response.headersSent) {
                    send(response, 500, { error: { message: "The web account server failed.", type: "server_error" } });
                } else {
                    response.end();
                }
            });
        });

        await new Promise<void>((resolve, reject) => {
            server.once("error", reject);
            server.listen(0, "127.0.0.1", () => {
                server.off("error", reject);
                resolve();
            });
        });
        this.#server = server;
        this.#port = (server.address() as AddressInfo).port;
    }

    async stop(): Promise<void> {
        const server = this.#server;

        this.#server = undefined;

        if (server !== undefined) {
            server.closeAllConnections();
            await new Promise<void>((resolve) => server.close(() => resolve()));
        }
    }

    #authorized(request: http.IncomingMessage): boolean {
        const given = Buffer.from(/^Bearer (.+)$/.exec(request.headers.authorization ?? "")?.[1] ?? "");
        const token = Buffer.from(this.token);

        return given.length === token.length && timingSafeEqual(given, token);
    }

    async #handle(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
        // A page in a browser that found the port: refused by its Host (DNS rebinding) and by the token.
        const host = request.headers.host ?? "";

        if (host !== `127.0.0.1:${this.#port}` && host !== `localhost:${this.#port}`) {
            return send(response, 403, { error: { message: "Only 127.0.0.1.", type: "invalid_request_error" } });
        }

        if (!this.#authorized(request)) {
            return send(response, 401, { error: { message: "No or wrong token for the web account server.", type: "invalid_request_error", code: "invalid_api_key" } });
        }

        const path = (request.url ?? "/").split("?")[0];

        if (path === "/v1/models" && request.method === "GET") {
            const created = Math.floor(Date.now() / 1000);

            return send(response, 200, { object: "list", data: this.#backend.models().map((model) => ({ id: model.id, object: "model", created, owned_by: model.owner })) });
        }

        if (path === "/v1/chat/completions" && request.method === "POST") {
            return this.#chat(request, response);
        }

        return send(response, 404, { error: { message: `No ${request.method} ${path} here.`, type: "invalid_request_error" } });
    }

    async #chat(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
        let body: { model?: unknown; messages?: unknown; stream?: unknown; tools?: unknown };

        try {
            body = JSON.parse(await readBody(request)) as typeof body;
        } catch (error) {
            return send(response, 400, { error: { message: error instanceof WebAuthError ? error.message : "The request is not JSON.", type: "invalid_request_error" } });
        }

        if (typeof body.model !== "string" || !Array.isArray(body.messages)) {
            return send(response, 400, { error: { message: "A request needs a model and messages.", type: "invalid_request_error" } });
        }

        if (body.stream !== true) {
            return send(response, 400, { error: { message: "This server answers streaming requests only (stream: true).", type: "invalid_request_error" } });
        }

        const tools = (Array.isArray(body.tools) ? body.tools : []).filter(
            (tool): tool is ChatTool => tool !== null && typeof tool === "object" && typeof (tool as ChatTool).function?.name === "string",
        );
        const model = body.model;
        const client = new AbortController();
        const timeout = AbortSignal.timeout(this.#timeoutMs);
        const signal = AbortSignal.any([client.signal, timeout]);

        // The client went before the answer ended: its request is aborted in the tab.
        response.on("close", () => {
            if (!response.writableFinished) {
                client.abort(new Error("The client went away."));
            }
        });

        const id = `chatcmpl-${randomBytes(12).toString("hex")}`;
        const created = Math.floor(Date.now() / 1000);
        const chunk = (delta: Record<string, unknown>, finish: string | null) => ({ id, object: "chat.completion.chunk", created, model, choices: [{ index: 0, delta, finish_reason: finish }] });
        const failure = (error: unknown): WebAuthError =>
            error instanceof WebAuthError
                ? error
                : timeout.aborted
                  ? new WebAuthError("timeout", `The web account did not answer within ${Math.round(this.#timeoutMs / 1000)} seconds; its request was stopped.`)
                  : new WebAuthError("model", error instanceof Error ? error.message : String(error));
        let started = false;
        let calls = false;

        const begin = () => {
            if (!started) {
                started = true;
                response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
                write(response, chunk({ role: "assistant", content: "" }, null));
            }
        };

        try {
            for await (const event of this.#backend.chat(model, body.messages as ChatMessage[], { tools, signal })) {
                if (client.signal.aborted) {
                    return;
                }

                begin();

                if (event.type === "text") {
                    write(response, chunk({ content: event.text }, null));
                } else {
                    calls = true;
                    write(
                        response,
                        chunk(
                            {
                                tool_calls: event.calls.map((call, index) => ({
                                    index,
                                    id: `call_${randomBytes(8).toString("hex")}`,
                                    type: "function",
                                    function: { name: call.name, arguments: JSON.stringify(call.arguments) },
                                })),
                            },
                            null,
                        ),
                    );
                }
            }

            if (client.signal.aborted) {
                return;
            }

            begin();
            write(response, chunk({}, calls ? "tool_calls" : "stop"));
            response.end("data: [DONE]\n\n");
        } catch (error) {
            if (client.signal.aborted) {
                response.end();

                return;
            }

            const failed = failure(error);
            const answer = { error: { message: failed.message, type: `webauth_${failed.kind}`, code: failed.kind } };

            if (!started) {
                return send(response, STATUS[failed.kind], answer, failed.retryAfter === undefined ? {} : { "retry-after": String(Math.ceil(failed.retryAfter)) });
            }

            write(response, answer);
            response.end();
        }
    }
}

function write(response: http.ServerResponse, data: unknown): void {
    response.write(`data: ${JSON.stringify(data)}\n\n`);
}

function send(response: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}): void {
    response.writeHead(status, { "content-type": "application/json", ...headers });
    response.end(JSON.stringify(body));
}

function readBody(request: http.IncomingMessage): Promise<string> {
    return new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        let size = 0;

        request.on("data", (chunk: Buffer) => {
            size += chunk.length;

            if (size > MAX_BODY) {
                reject(new WebAuthError("request", "The request is too large."));
                request.destroy();

                return;
            }

            chunks.push(chunk);
        });
        request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        request.on("error", reject);
    });
}
